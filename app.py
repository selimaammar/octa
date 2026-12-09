"""Octa's same-origin web app. Run with uvicorn app:app."""

import asyncio
from collections import deque
from contextlib import asynccontextmanager
from html import escape
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import threading
import time
from typing import Annotated
from urllib.parse import urlsplit

import httpx
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from starlette.datastructures import Headers, UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.concurrency import run_in_threadpool

import database
import materials
import study


ROOT = Path(__file__).resolve().parent
COOKIE = "octa_session"
MIB = 1024 * 1024
MAX_FILE_BYTES = 12 * MIB
MAX_TOTAL_BYTES = 32 * MIB
MAX_FILES = 20
MAX_PASTED_CHARS = 120_000
MAX_MATERIAL_CHARS = study.MAX_INPUT_CHARS
MAX_PROVIDER_CALLS = 60
MAX_NOTES = 500
MAX_COURSES = 100
DUMMY_HASH = "scrypt-v1$" + "00" * 16 + "$" + "00" * 32


def problem(status, text):
    return HTTPException(status_code=status, detail=text)


class ApiBoundary:
    """Limit both streamed and declared request bodies before application parsing."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)
        headers = Headers(scope=scope)
        method = scope["method"]
        mutates = method not in ("GET", "HEAD", "OPTIONS")
        origin = headers.get("origin")
        if mutates and (
            headers.get("sec-fetch-site") == "cross-site"
            or origin is not None
            and not allowed_origin(scope, origin)
        ):
            return await JSONResponse({"detail": "Open Octa to make this change."}, 403)(
                scope, receive, send
            )
        uploads = method == "POST" and scope["path"].endswith("/notes")
        limit = MAX_TOTAL_BYTES + MIB if uploads else (MIB if method == "PATCH" else 16_384)
        length = headers.get("content-length", "0")
        if not length.isascii() or not length.isdigit() or len(length) > 16 or int(length) > limit:
            return await JSONResponse({"detail": "This request exceeds the size limit."}, 413)(
                scope, receive, send
            )
        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise problem(413, "This request exceeds the size limit.")
            return message

        async def private_response(message):
            if message["type"] == "http.response.start":
                message["headers"].extend(
                    [(b"cache-control", b"no-store"), (b"x-content-type-options", b"nosniff")]
                )
            await send(message)

        return await self.app(scope, limited_receive, private_response)


def allowed_origin(scope, value):
    configured = os.getenv("OCTA_PUBLIC_ORIGIN", "").rstrip("/")
    request = Request(scope)
    try:
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or parsed.path
            or parsed.query
            or parsed.fragment
            or parsed.username
        ):
            return False
        return value == f"{request.url.scheme}://{request.url.netloc}" or (
            configured and value == configured
        )
    except ValueError:
        return False


class Form(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Credentials(Form):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)


class Registration(Credentials):
    name: str = Field(min_length=1, max_length=120)


class DeleteAccount(Form):
    account_id: str = Field(min_length=32, max_length=32)
    password: str = Field(min_length=1, max_length=256)


class CourseInput(Form):
    name: str = Field(min_length=1, max_length=120)


class Passage(Form):
    heading: str = Field(default="", max_length=510)
    text: str = Field(min_length=1, max_length=120_000)
    source_ids: list[str] = Field(default_factory=list, max_length=study.MAX_MATERIALS)


class NoteEdit(Form):
    revision: int | None = Field(default=None, ge=1)
    title: str | None = Field(default=None, min_length=1, max_length=250)
    sections: list[Passage] | None = Field(default=None, min_length=1, max_length=200)


def nonempty(text, label):
    text = text.strip()
    if not text:
        raise problem(422, f"Enter {label}.")
    return text


def public_user(row):
    return {k: row[k] for k in ("id", "name", "email")}


def get_user(request: Request):
    token = request.cookies.get(COOKIE, "")
    if not token or len(token) != 43 or not token.isascii():
        return None
    with database.connect(request.app.state.db) as db:
        row = db.execute(
            """SELECT users.id, name, email FROM users JOIN sessions ON users.id = sessions.user_id
                          WHERE token_hash = ? AND expires > ?""",
            (database.token_hash(token), int(time.time())),
        ).fetchone()
    return public_user(row) if row else None


def signed_in(user=Depends(get_user)):
    if user is None:
        raise problem(401, "Sign in to open your workspace.")
    return user


User = Annotated[dict, Depends(signed_in)]


def set_cookie(request, response, token):
    secure = request.url.scheme == "https" or os.getenv("OCTA_PUBLIC_ORIGIN", "").startswith(
        "https://"
    )
    response.set_cookie(
        COOKIE,
        token,
        max_age=database.SESSION_SECONDS,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )


def course_for(db, course_id, user):
    row = db.execute(
        "SELECT id, name, created_at FROM courses WHERE id=? AND owner=?", (course_id, user["id"])
    ).fetchone()
    if not row:
        raise problem(404, "Course not found.")
    return dict(row)


def note_for(db, note_id, user):
    row = db.execute(
        """SELECT n.* FROM notes n JOIN courses c ON c.id=n.course_id
                      WHERE n.id=? AND c.owner=?""",
        (note_id, user["id"]),
    ).fetchone()
    if not row:
        raise problem(404, "Note not found.")
    note = json.loads(row["document"])
    note.update(
        {k: row[k] for k in ("id", "course_id", "title", "created_at", "updated_at", "revision")}
    )
    return note


def check_note_quota(db, course_id):
    if (
        db.execute("SELECT count(*) FROM notes WHERE course_id=?", (course_id,)).fetchone()[0]
        >= MAX_NOTES
    ):
        raise problem(409, f"This course already has {MAX_NOTES} notes.")


class AuthenticationLimits:
    def __init__(self):
        self.ips = {}
        self.lock = threading.Lock()

    def check(self, request):
        host = request.client.host if request.client else "local"
        now = time.monotonic()
        with self.lock:
            for key in list(self.ips):
                if self.ips[key][-1] <= now - 600:
                    del self.ips[key]
            attempts = self.ips.setdefault(host, deque())
            while attempts and attempts[0] <= now - 600:
                attempts.popleft()
            if len(attempts) >= 30:
                raise problem(429, "Too many sign-in attempts. Try again in ten minutes.")
            attempts.append(now)


def source_name(name):
    # Names are display metadata only. No upload path is opened on the filesystem.
    name = (name or "").replace("\\", "/").strip()
    if (
        not name
        or len(name) > 250
        or re.match(r"^[A-Za-z]:", name)
        or any(ord(c) < 32 for c in name)
        or any(part in ("", ".", "..") for part in name.split("/"))
    ):
        raise problem(422, "Choose files with valid relative names.")
    if Path(name).suffix.lower() not in materials.SUPPORTED_EXTENSIONS:
        raise problem(422, f"Unsupported file format for {name}.")
    return name


def reserve_provider_call(path, user_id, shared_limit):
    now = int(time.time())
    with database.connect(path) as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM provider_calls WHERE requested<=?", (now - 3600,))
        if not db.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
            raise problem(401, "Sign in to open your workspace.")
        total, count = db.execute(
            "SELECT count(*), count(*) FILTER (WHERE user_id=?) FROM provider_calls", (user_id,)
        ).fetchone()
        if total >= shared_limit:
            raise problem(429, "Octa has reached its hourly AI request limit. Try again later.")
        if count >= MAX_PROVIDER_CALLS:
            raise problem(429, "This account reached its hourly AI request limit. Try again later.")
        db.execute("INSERT INTO provider_calls VALUES (?,?)", (user_id, now))


@asynccontextmanager
async def import_client(app, user):
    active = app.state.importers
    if user["id"] in active:
        raise problem(429, "An import is already running for this account.")
    if len(active) >= 4:
        raise problem(429, "Octa is processing other material. Try again shortly.")
    active.add(user["id"])

    async def before_provider_request(request):
        await run_in_threadpool(reserve_provider_call, app.state.db, user["id"], app.state.ai_limit)

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(60, connect=10),
            event_hooks={"request": [before_provider_request]},
        ) as client:
            async with asyncio.timeout(300):
                yield client
    except TimeoutError:
        raise problem(
            504, "Import took too long. Split the materials into smaller groups and try again."
        )
    finally:
        active.remove(user["id"])


def edit_passages(note, updates):
    valid_ids = {s["id"] for s in note["sources"]}
    sections = []
    for passage in updates:
        section = passage.model_dump()
        section["text"] = nonempty(section["text"], "text for each section")
        section["heading"] = section["heading"].strip()
        if set(section["source_ids"]) - valid_ids:
            raise problem(422, "A section cites a source outside this note.")
        sections.append(section)
    if sum(len(s["text"]) for s in sections) > MAX_MATERIAL_CHARS:
        raise problem(413, "This note exceeds the text limit.")
    if sections == note["sections"]:
        return

    # Keep generated items only when all the passages underlying their citations
    # are still present, unedited. A source may support more than one passage.
    def passages_for_source(passages):
        result = {}
        for section in passages:
            for sid in section.get("source_ids", []):
                result.setdefault(sid, []).append((section.get("heading", ""), section["text"]))
        return {sid: sorted(values) for sid, values in result.items()}

    before = passages_for_source(note["sections"])
    after = passages_for_source(sections)
    intact = {sid for sid in before if before[sid] == after.get(sid)}

    def supported(item):
        return item and item.get("source_ids") and intact.issuperset(item["source_ids"])

    note["sections"] = sections
    note["practice"] = [q for q in note.get("practice", []) if supported(q)]
    if not supported(note.get("visual")):
        note["visual"] = None


class WebFiles(StaticFiles):
    async def get_response(self, path, scope):
        if path == "api" or path.startswith("api/"):
            return JSONResponse({"detail": "Endpoint not found."}, 404)
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if (
                exc.status_code == 404
                and not Path(path).suffix
                and "text/html" in Headers(scope=scope).get("accept", "")
            ):
                return FileResponse(ROOT / "static/index.html")
            raise


def create_app(data_dir=None):
    @asynccontextmanager
    async def lifespan(app):
        app.state.ai_limit = int(os.getenv("OCTA_AI_REQUESTS_PER_HOUR", "300"))
        if app.state.ai_limit < 0:
            raise ValueError("OCTA_AI_REQUESTS_PER_HOUR must be zero or greater.")
        await run_in_threadpool(database.initialize, app.state.db)
        app.state.importers = set()
        yield

    app = FastAPI(title="Octa", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.db = (
        Path(data_dir or os.environ.get("OCTA_DATA_DIR") or ROOT / "data") / "octa.sqlite3"
    )
    app.add_middleware(ApiBoundary)
    auth_limits = AuthenticationLimits()

    @app.exception_handler(RequestValidationError)
    async def bad_input(request, exception):
        # Pydantic's default response can echo private credentials and large uploads.
        errors = exception.errors()
        label = str(errors[0]["loc"][-1]).replace("_", " ") if errors else "field"
        return JSONResponse({"detail": f"Check the {label} and try again."}, 422)

    @app.exception_handler(study.StudyError)
    async def analysis_problem(request, exc):
        return JSONResponse({"detail": str(exc), "code": exc.code}, exc.status_code)

    @app.get("/legal", response_class=HTMLResponse)
    def legal():
        operator = os.getenv("OCTA_OPERATOR_NAME", "").strip() or "selimaammar"
        email = os.getenv("OCTA_CONTACT_EMAIL", "").strip()
        contact = "Contact the person who gave you access to Octa."
        if re.fullmatch(r"[\w.+-]+@[\w.-]+\.[\w-]+", email):
            contact = f'Email <a href="mailto:{escape(email)}">{escape(email)}</a>.'
        return (
            (ROOT / "legal.html")
            .read_text(encoding="utf-8")
            .replace("{{CONTACT}}", contact)
            .replace("{{OPERATOR}}", escape(operator))
        )

    @app.get("/api/me")
    def me(user=Depends(get_user)):
        return {"user": user}

    @app.post("/api/register", status_code=201)
    def register(data: Registration, request: Request, response: Response):
        auth_limits.check(request)
        email = data.email.strip().casefold()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
            raise problem(422, "Enter a valid email address.")
        if len(data.password) < 8:
            raise problem(422, "Use a password with at least eight characters.")
        name = nonempty(data.name, "your name")
        user = {"id": secrets.token_hex(16), "email": email, "name": name}
        hashed = database.password_hash(data.password)
        try:
            with database.connect(app.state.db) as db:
                db.execute(
                    "INSERT INTO users (id,email,name,password) VALUES (?,?,?,?)",
                    (user["id"], email, name, hashed),
                )
                token = database.new_session(db, user["id"])
        except sqlite3.IntegrityError:
            raise problem(409, "An account already uses this email.")
        set_cookie(request, response, token)
        return {"user": user}

    @app.post("/api/login")
    def login(data: Credentials, request: Request, response: Response):
        auth_limits.check(request)
        with database.connect(app.state.db) as db:
            user = db.execute(
                "SELECT * FROM users WHERE email=?", (data.email.strip().casefold(),)
            ).fetchone()
        valid = database.password_matches(data.password, user["password"] if user else DUMMY_HASH)
        if not user or not valid:
            raise problem(401, "The email or password is incorrect.")
        with database.connect(app.state.db) as db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM users WHERE id=?", (user["id"],)).fetchone():
                raise problem(401, "The email or password is incorrect.")
            token = database.new_session(db, user["id"])
        set_cookie(request, response, token)
        return {"user": public_user(user)}

    @app.post("/api/logout")
    def logout(request: Request, response: Response):
        token = request.cookies.get(COOKIE, "")
        if token and len(token) == 43 and token.isascii():
            with database.connect(app.state.db) as db:
                db.execute("DELETE FROM sessions WHERE token_hash=?", (database.token_hash(token),))
        response.delete_cookie(COOKIE, path="/", httponly=True, samesite="lax")
        return {"user": None}

    @app.delete("/api/account")
    def delete_account(data: DeleteAccount, request: Request, response: Response, user: User):
        auth_limits.check(request)
        if data.account_id != user["id"]:
            raise problem(403, "The signed-in account changed. Reload the page.")
        with database.connect(app.state.db) as db:
            row = db.execute("SELECT password FROM users WHERE id=?", (user["id"],)).fetchone()
            if not row or not database.password_matches(data.password, row["password"]):
                raise problem(403, "The password is incorrect.")
            # Foreign keys remove all sessions, courses and notes in one transaction.
            db.execute("DELETE FROM users WHERE id=? AND password=?", (user["id"], row["password"]))
        response.delete_cookie(COOKIE, path="/", httponly=True, samesite="lax")
        return {"user": None}

    @app.get("/api/courses")
    def courses(user: User):
        with database.connect(app.state.db) as db:
            rows = db.execute(
                "SELECT id,name,created_at FROM courses WHERE owner=? ORDER BY created_at DESC",
                (user["id"],),
            ).fetchall()
        return {"courses": [dict(row) for row in rows]}

    @app.post("/api/courses", status_code=201)
    def new_course(data: CourseInput, user: User):
        course = {
            "id": secrets.token_hex(16),
            "name": nonempty(data.name, "a course name"),
            "created_at": database.timestamp(),
        }
        with database.connect(app.state.db) as db:
            db.execute("BEGIN IMMEDIATE")
            if (
                db.execute("SELECT count(*) FROM courses WHERE owner=?", (user["id"],)).fetchone()[
                    0
                ]
                >= MAX_COURSES
            ):
                raise problem(409, f"This account already has {MAX_COURSES} courses.")
            db.execute(
                "INSERT INTO courses VALUES (?,?,?,?)",
                (course["id"], user["id"], course["name"], course["created_at"]),
            )
        return {"course": course}

    @app.get("/api/courses/{course_id}")
    def course(course_id: str, user: User):
        with database.connect(app.state.db) as db:
            course = course_for(db, course_id, user)
            notes = db.execute(
                """SELECT id, course_id, title, revision, created_at, updated_at
                                FROM notes WHERE course_id=? ORDER BY updated_at DESC""",
                (course_id,),
            ).fetchall()
        return {"course": course, "notes": [dict(row) for row in notes]}

    @app.get("/api/notes/{note_id}")
    def get_note(note_id: str, user: User):
        with database.connect(app.state.db) as db:
            return {"note": note_for(db, note_id, user)}

    @app.patch("/api/notes/{note_id}")
    def update_note(note_id: str, data: NoteEdit, user: User):
        with database.connect(app.state.db) as db:
            db.execute("BEGIN IMMEDIATE")
            note = note_for(db, note_id, user)
            if data.revision is not None and data.revision != note["revision"]:
                raise problem(409, "This note has changed. Reopen it before saving your edits.")
            if data.title is not None:
                note["title"] = nonempty(data.title, "a note title")
            if data.sections is not None:
                edit_passages(note, data.sections)
            note["revision"] += 1
            note["updated_at"] = database.timestamp()
            db.execute(
                "UPDATE notes SET title=?, document=?, revision=?, updated_at=? WHERE id=?",
                (
                    note["title"],
                    json.dumps(note, ensure_ascii=False),
                    note["revision"],
                    note["updated_at"],
                    note_id,
                ),
            )
        return {"note": note}

    @app.post("/api/courses/{course_id}/notes", status_code=201)
    async def new_note(course_id: str, request: Request, user: User):
        with database.connect(app.state.db) as db:
            course_for(db, course_id, user)
            check_note_quota(db, course_id)
        if request.headers.get("content-type", "").split(";", 1)[0].strip() not in (
            "multipart/form-data",
            "application/x-www-form-urlencoded",
        ):
            raise problem(415, "Send source files or pasted notes using the import form.")
        async with request.form(max_files=MAX_FILES, max_fields=4, max_part_size=500_000) as form:
            title = form.get("title", "")
            text = form.get("text", "")
            analyze = form.get("analyze", "true")
            if not all(isinstance(value, str) for value in (title, text, analyze)):
                raise problem(422, "Check the note title and pasted text.")
            if len(title) > 200 or len(text) > MAX_PASTED_CHARS:
                raise problem(
                    413,
                    "Use a title of up to 200 characters and at most 120,000 pasted characters.",
                )
            if analyze not in {"true", "false"}:
                raise problem(422, "Choose whether to analyze these materials.")
            uploads = form.getlist("files")
            if not text.strip() and not uploads:
                raise problem(422, "Paste notes or choose at least one file.")
            if any(not isinstance(f, UploadFile) for f in uploads):
                raise problem(422, "Choose valid source files.")
            names = [source_name(f.filename) for f in uploads]
            sizes = [f.size for f in uploads]
            if any(size == 0 for size in sizes):
                raise problem(422, "Select non-empty source files.")
            if any(size is None or size > MAX_FILE_BYTES for size in sizes):
                raise problem(413, "Each source file must be at most 12 MiB.")
            if sum(sizes) + len(text.encode()) > MAX_TOTAL_BYTES:
                raise problem(413, "Import at most 32 MiB of material at once.")
            async with import_client(app, user) as client:
                try:
                    extracted = materials.extract_paste(text) if text.strip() else []
                    total = sum(len(section["text"]) for section in extracted)
                    for name, upload in zip(names, uploads):
                        parts = await materials.extract_material(
                            name, await upload.read(), client=client
                        )
                        total += sum(len(section["text"]) for section in parts)
                        if (
                            total > MAX_MATERIAL_CHARS
                            or len(extracted) + len(parts) > study.MAX_MATERIALS
                        ):
                            raise problem(413, "Import fewer materials at once.")
                        extracted.extend(parts)
                    if analyze == "true":
                        document = await study.create_note(
                            extracted, title=title.strip() or None, client=client
                        )
                    else:
                        document = study.create_plain_note(extracted, title=title.strip() or None)
                except materials.MaterialError as exc:
                    raise problem(getattr(exc, "status_code", 422), str(exc))
        now = database.timestamp()
        id_ = secrets.token_hex(16)
        with database.connect(app.state.db) as db:
            db.execute("BEGIN IMMEDIATE")
            course_for(db, course_id, user)
            check_note_quota(db, course_id)
            db.execute(
                "INSERT INTO notes VALUES (?,?,?,?,1,?,?)",
                (
                    id_,
                    course_id,
                    document["title"],
                    json.dumps(document, ensure_ascii=False),
                    now,
                    now,
                ),
            )
            return {"note": note_for(db, id_, user)}

    app.mount("/", WebFiles(directory=ROOT / "static", html=True), name="web")
    return app


app = create_app()
