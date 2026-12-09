import copy
import os
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

import app
import database


DOC = {
    "title": "Water cycle",
    "sections": [
        {"heading": "Evaporation", "text": "Water becomes vapour.", "source_ids": ["s1"]},
        {"heading": "Condensation", "text": "Vapour becomes liquid.", "source_ids": ["s2"]},
    ],
    "sources": [
        {
            "id": "s1",
            "name": "week/material.txt",
            "locator": "Line 1",
            "excerpt": "Water becomes vapour.",
        },
        {
            "id": "s2",
            "name": "week/material.txt",
            "locator": "Line 2",
            "excerpt": "Vapour becomes liquid.",
        },
    ],
    "practice": [
        {"question": "What evaporates?", "answer": "Liquid water.", "source_ids": ["s1"]},
        {"question": "What condenses?", "answer": "Vapour.", "source_ids": ["s2"]},
    ],
    "visual": {"kind": "diagram", "source_ids": ["s1", "s2"]},
    "uncertainties": [],
}


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.app = app.create_app(self.dir.name)
        self.client = self.enterContext(TestClient(self.app))
        self.password = "an eight word password"

    def register(self, email="study@example.org"):
        response = self.client.post(
            "/api/register", json={"email": email, "name": "Student", "password": self.password}
        )
        self.assertEqual(response.status_code, 201, response.text)
        return response

    def create_course(self):
        self.register()
        return self.client.post("/api/courses", json={"name": "Science"}).json()["course"]["id"]

    def generate(self, course_id):
        with patch.object(
            app.study, "create_note", new_callable=AsyncMock, return_value=copy.deepcopy(DOC)
        ) as analyze:
            response = self.client.post(
                f"/api/courses/{course_id}/notes",
                data={"title": "Water cycle"},
                files={"files": ("week/material.txt", b"water becomes vapour")},
            )
            self.assertEqual(response.status_code, 201, response.text)
            analyze.assert_awaited_once()
            sources = analyze.await_args.args[0]
            self.assertEqual(sources[0]["name"], "week/material.txt")
            self.assertEqual(sources[0]["text"], "water becomes vapour")
            return response.json()["note"]

    def test_public_terms_and_privacy(self):
        with patch.dict(
            os.environ, OCTA_CONTACT_EMAIL="help@example.org", OCTA_OPERATOR_NAME="A & B"
        ):
            page = self.client.get("/legal")
        self.assertEqual(page.status_code, 200)
        self.assertIn('id="privacy"', page.text)
        self.assertIn('id="terms"', page.text)
        self.assertIn("mailto:help@example.org", page.text)
        self.assertIn("A &amp; B", page.text)
        with patch.dict(os.environ, OCTA_CONTACT_EMAIL='"><script>alert(1)</script>'):
            self.assertNotIn("alert(1)", self.client.get("/legal").text)

    def test_delete_own_account_with_password(self):
        other = self.register("other@example.org").json()["user"]["id"]
        other_cookie = self.client.cookies.get(app.COOKIE)
        self.client.cookies.clear()
        self.assertEqual(self.client.request("DELETE", "/api/account").status_code, 401)
        course = self.create_course()
        note = self.generate(course)
        account = self.client.get("/api/me").json()["user"]["id"]
        previous_session = self.client.cookies.get(app.COOKIE)
        credentials = {"email": "study@example.org", "password": self.password}
        self.client.post("/api/login", json=credentials)
        payload = {"account_id": account, "password": self.password}

        def delete(data, **options):
            return self.client.request("DELETE", "/api/account", json=data, **options)

        self.assertEqual(delete(payload, headers={"Origin": "https://other.test"}).status_code, 403)
        self.assertEqual(delete(dict(payload, password="wrong")).status_code, 403)
        self.assertEqual(delete(dict(payload, account_id=other)).status_code, 403)
        self.assertEqual(self.client.get("/api/notes/" + note["id"]).status_code, 200)
        self.assertEqual(delete(payload).status_code, 200)
        self.assertNotIn(app.COOKIE, self.client.cookies)
        self.client.cookies.set(app.COOKIE, previous_session)
        self.assertIsNone(self.client.get("/api/me").json()["user"])
        self.assertEqual(self.client.post("/api/login", json=credentials).status_code, 401)
        with database.connect(self.app.state.db) as db:
            for table in ("notes", "courses"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT id FROM users").fetchone()[0], other)
            self.assertEqual(db.execute("SELECT count(*) FROM sessions").fetchone()[0], 1)
        self.client.cookies.set(app.COOKIE, other_cookie)
        self.assertEqual(self.client.get("/api/me").json()["user"]["id"], other)

    def test_shared_ai_limit_survives_account_deletion_and_expires(self):
        account = self.register().json()["user"]["id"]
        path = self.app.state.db
        app.reserve_provider_call(path, account, 1)
        with database.connect(path) as db:
            db.execute("DELETE FROM users WHERE id=?", (account,))
            self.assertIsNone(db.execute("SELECT user_id FROM provider_calls").fetchone()[0])
        other = self.register("new@example.org").json()["user"]["id"]
        with self.assertRaises(app.HTTPException) as error:
            app.reserve_provider_call(path, other, 1)
        self.assertEqual(error.exception.status_code, 429)
        with database.connect(path) as db:
            db.execute("UPDATE provider_calls SET requested=requested-3600")
        app.reserve_provider_call(path, other, 1)
        with (
            patch.object(app, "MAX_PROVIDER_CALLS", 1),
            self.assertRaises(app.HTTPException) as error,
        ):
            app.reserve_provider_call(path, other, 10)
        self.assertEqual(error.exception.status_code, 429)

    def test_account_sessions_and_credentials(self):
        self.assertIsNone(self.client.get("/api/me").json()["user"])
        self.assertEqual(self.client.get("/api/courses").status_code, 401)
        registration = self.register("STUDY@example.org")
        self.assertIn("HttpOnly", registration.headers["set-cookie"])
        self.assertIn("SameSite=lax", registration.headers["set-cookie"])
        self.assertEqual(self.client.get("/api/courses").json(), {"courses": []})
        self.assertEqual(self.client.get("/api/me").json()["user"]["email"], "study@example.org")
        token = self.client.cookies.get(app.COOKIE)
        with database.connect(self.app.state.db) as db:
            self.assertNotIn(self.password, db.execute("SELECT password FROM users").fetchone()[0])
            self.assertEqual(
                db.execute("SELECT token_hash FROM sessions").fetchone()[0],
                database.token_hash(token),
            )
        self.assertEqual(self.client.post("/api/logout").status_code, 200)
        self.client.cookies.set(app.COOKIE, token)
        self.assertIsNone(self.client.get("/api/me").json()["user"])
        self.client.cookies.clear()
        self.assertEqual(
            self.client.post(
                "/api/login", json={"email": "study@example.org", "password": "bad"}
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.post(
                "/api/login", json={"email": "STUDY@example.org", "password": self.password}
            ).status_code,
            200,
        )
        with database.connect(self.app.state.db) as db:
            db.execute("UPDATE sessions SET expires=0")
        self.assertIsNone(self.client.get("/api/me").json()["user"])

    def test_upload_and_persistence(self):
        course = self.create_course()
        note = self.generate(course)
        listing = self.client.get(f"/api/courses/{course}").json()
        self.assertEqual(listing["notes"][0]["id"], note["id"])
        with TestClient(app.create_app(self.dir.name)) as other:
            other.cookies.update(self.client.cookies)
            self.assertEqual(other.get(f"/api/notes/{note['id']}").json()["note"], note)

    def test_foreign_course_and_note_hidden_for_read_write_and_generation(self):
        course = self.create_course()
        note = self.generate(course)
        self.client.post("/api/logout")
        self.register("other@example.org")
        self.assertEqual(self.client.get("/api/courses").json()["courses"], [])
        self.assertEqual(self.client.get(f"/api/courses/{course}").status_code, 404)
        self.assertEqual(self.client.get(f"/api/notes/{note['id']}").status_code, 404)
        self.assertEqual(
            self.client.patch(f"/api/notes/{note['id']}", json={"title": "changed"}).status_code,
            404,
        )
        with patch.object(app.study, "create_note", new_callable=AsyncMock) as analyze:
            self.assertEqual(
                self.client.post(f"/api/courses/{course}/notes", data={"text": "new"}).status_code,
                404,
            )
            analyze.assert_not_called()

    def test_edit_preserves_evidence_and_invalidates_changed_derived_items(self):
        note = self.generate(self.create_course())
        path = f"/api/notes/{note['id']}"
        renamed = self.client.patch(path, json={"title": "Reviewed", "revision": 1}).json()["note"]
        self.assertEqual(renamed["practice"], note["practice"])
        self.assertEqual(renamed["visual"], note["visual"])
        self.assertEqual(
            self.client.patch(path, json={"title": "stale", "revision": 1}).status_code, 409
        )
        sections = copy.deepcopy(note["sections"])
        sections[0]["text"] += " Heat can speed this up."
        changes = self.client.patch(path, json={"sections": sections, "revision": 2})
        self.assertEqual(changes.status_code, 200, changes.text)
        doc = changes.json()["note"]
        self.assertEqual(doc["sources"], note["sources"])
        self.assertEqual(doc["practice"], [DOC["practice"][1]])
        self.assertIsNone(doc["visual"])
        sections[0]["source_ids"] = ["other-note-source"]
        self.assertEqual(self.client.patch(path, json={"sections": sections}).status_code, 422)

    def test_source_and_request_limits(self):
        course = self.create_course()
        path = f"/api/courses/{course}/notes"
        with patch.object(app.study, "create_note", new_callable=AsyncMock) as analyze:
            self.assertEqual(self.client.post(path, data={"text": " "}).status_code, 422)
            self.assertEqual(self.client.post(path, data={"text": "a" * 120_001}).status_code, 413)
            self.assertEqual(
                self.client.post(path, files={"files": ("../escape.txt", b"x")}).status_code, 422
            )
            self.assertEqual(
                self.client.post(
                    path, files={"files": ("large.txt", b"x" * (12 * app.MIB + 1))}
                ).status_code,
                413,
            )
            analyze.assert_not_called()
        self.assertEqual(self.client.get(f"/api/courses/{course}").json()["notes"], [])
        self.assertEqual(self.client.post("/api/login", content="x" * 20_000).status_code, 413)

    def test_import_failure_is_atomic_and_plain_is_intentional(self):
        course = self.create_course()
        path = f"/api/courses/{course}/notes"
        with patch.object(app.study, "create_note", new_callable=AsyncMock) as analyze:
            malformed = self.client.post(
                path,
                files=[
                    ("files", ("one.txt", b"source")),
                    ("files", ("bad.bad-extension", b"oops")),
                ],
            )
            self.assertEqual(malformed.status_code, 422, malformed.text)
            analyze.assert_not_awaited()
            self.assertEqual(self.client.get(f"/api/courses/{course}").json()["notes"], [])
            plain = self.client.post(
                path, data={"text": "Source text for biology.", "analyze": "false"}
            )
            self.assertEqual(plain.status_code, 201, plain.text)
            self.assertTrue(plain.json()["note"]["sections"])
            analyze.assert_not_awaited()

    def test_cross_origin_writes_and_secure_cookie(self):
        response = self.client.post(
            "/api/register",
            headers={"origin": "https://other.example"},
            json={"name": "Someone", "email": "r@example.org", "password": self.password},
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(
            self.client.post("/api/logout", headers={"sec-fetch-site": "cross-site"}).status_code,
            403,
        )
        with TestClient(self.app, base_url="https://octa.example") as secure:
            response = secure.post(
                "/api/register",
                headers={"origin": "https://octa.example"},
                json={"name": "Me", "email": "me@example.org", "password": self.password},
            )
            self.assertEqual(response.status_code, 201)
            self.assertIn("Secure", response.headers["set-cookie"])
            self.assertEqual(secure.get("/api/me").headers["cache-control"], "no-store")

    def test_processing_budget_is_per_account_and_applies_to_media_and_notes(self):
        course = self.create_course()
        path = f"/api/courses/{course}/notes"
        uid = self.client.get("/api/me").json()["user"]["id"]
        self.app.state.importers.add(uid)
        self.assertEqual(self.client.post(path, data={"text": "Already running."}).status_code, 429)
        self.app.state.importers.clear()

        async def media(name, data, *, client):
            await client.event_hooks["request"][0](None)
            return [{"name": name, "locator": "Image", "text": "Observed source text."}]

        async def analyze(parts, *, title, client):
            await client.event_hooks["request"][0](None)
            return DOC

        with (
            patch.object(app, "MAX_PROVIDER_CALLS", 1),
            patch.object(app.materials, "extract_material", media),
            patch.object(app.study, "create_note", analyze),
        ):
            failed = self.client.post(path, files={"files": ("notes.png", b"mock image")})
            self.assertEqual(failed.status_code, 429, failed.text)
            self.assertEqual(self.client.get(f"/api/courses/{course}").json()["notes"], [])
            plain = self.client.post(path, data={"text": "Text-only source.", "analyze": "false"})
            self.assertEqual(plain.status_code, 201)
            self.client.post("/api/logout")
            self.register("new@example.org")
            course = self.client.post("/api/courses", json={"name": "Geology"}).json()["course"][
                "id"
            ]
            other = self.client.post(f"/api/courses/{course}/notes", data={"text": "A new source."})
            self.assertEqual(other.status_code, 201, other.text)


if __name__ == "__main__":
    unittest.main()
