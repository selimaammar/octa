"""SQLite storage and password/session primitives for Octa."""

from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import hmac
from pathlib import Path
import secrets
import sqlite3
import time

SESSION_SECONDS = 60 * 60 * 24 * 14


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


@contextmanager
def connect(path):
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    try:
        db.execute("PRAGMA foreign_keys = ON")
        with db:
            yield db
    finally:
        db.close()


def initialize(path):
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.touch(mode=0o600, exist_ok=True)
    with connect(path) as db:
        db.execute("PRAGMA journal_mode = WAL")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE UNIQUE,
                name TEXT NOT NULL, password TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id, expires);
            CREATE TABLE IF NOT EXISTS provider_calls (
                user_id TEXT REFERENCES users(id) ON DELETE SET NULL, requested INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS provider_calls_window ON provider_calls(requested, user_id);
            CREATE TABLE IF NOT EXISTS courses (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL, created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS courses_owner ON courses(owner);
            CREATE TABLE IF NOT EXISTS notes (
                id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
                title TEXT NOT NULL, document TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS notes_course ON notes(course_id, updated_at);
        """)
        # Keep anonymous request counts in the shared budget when an account is deleted.
        db.execute("BEGIN IMMEDIATE")
        if db.execute("PRAGMA table_info(provider_calls)").fetchone()["notnull"]:
            db.execute("ALTER TABLE provider_calls RENAME TO old_calls")
            db.execute("""CREATE TABLE provider_calls (
                user_id TEXT REFERENCES users(id) ON DELETE SET NULL, requested INTEGER NOT NULL
            )""")
            db.execute("INSERT INTO provider_calls SELECT user_id, requested FROM old_calls")
            db.execute("DROP TABLE old_calls")
            db.execute("CREATE INDEX provider_calls_window ON provider_calls(requested, user_id)")


def password_hash(password, salt=None):
    salt = secrets.token_bytes(16) if salt is None else salt
    digest = hashlib.scrypt(
        password.encode(), salt=salt, n=32768, r=8, p=1, maxmem=64 * 1024 * 1024, dklen=32
    )
    return "scrypt-v1$" + salt.hex() + "$" + digest.hex()


def password_matches(password, encoded):
    _, salt, _ = encoded.split("$")
    return hmac.compare_digest(password_hash(password, bytes.fromhex(salt)), encoded)


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def new_session(db, user_id):
    now = int(time.time())
    db.execute("DELETE FROM sessions WHERE expires <= ?", (now,))
    # Keep the most recent ten signed-in devices, including this one.
    db.execute(
        """DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN
                  (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY expires DESC, rowid DESC LIMIT 9)""",
        (user_id, user_id),
    )
    token = secrets.token_urlsafe(32)
    db.execute(
        "INSERT INTO sessions VALUES (?, ?, ?)", (token_hash(token), user_id, now + SESSION_SECONDS)
    )
    return token
