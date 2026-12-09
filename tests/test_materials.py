"""Real document parsers and conversion, deterministic HTTP provider boundary."""

import ctypes
import io
import json
import os
import shutil
import subprocess
import tempfile
import unittest
import wave
import zipfile
from pathlib import Path
from unittest.mock import patch

import httpx
import pypdfium2 as pdfium
import pypdfium2.raw as pdfraw
from docx import Document
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.enum.shapes import MSO_CONNECTOR
from pptx.util import Inches

import materials


def picture():
    output = io.BytesIO()
    pic = Image.new("RGB", (240, 140), "white")
    draw = ImageDraw.Draw(pic)
    draw.text((4, 45), "Stimulus", fill="black")
    draw.line((60, 50, 125, 50), fill="black", width=3)
    draw.polygon([(119, 45), (130, 50), (119, 55)], fill="black")
    draw.text((136, 45), "Response", fill="black")
    pic.save(output, "PNG")
    return output.getvalue()


def native_pdf(*, diagram=False):
    output = io.BytesIO()
    with pdfium.PdfDocument.new() as pdf:
        for number, text in enumerate(
            ("Feedback follows the action.", "", "Practice strengthens recall.")
        ):
            page = pdf.new_page(540, 720)
            if text:
                obj = pdfium.PdfObject(
                    pdfraw.FPDFPageObj_NewTextObj(pdf, b"Helvetica", 16), pdf=pdf
                )
                encoded = (ctypes.c_ushort * (len(text) + 1))(*map(ord, text))
                pdfraw.FPDFText_SetText(obj, encoded)
                obj.set_matrix(pdfium.PdfMatrix().translate(50, 560))
                page.insert_obj(obj)
            if diagram and number == 0:
                box = pdfium.PdfObject(pdfraw.FPDFPageObj_CreateNewRect(50, 100, 300, 200), pdf=pdf)
                pdfraw.FPDFPath_SetDrawMode(box, pdfraw.FPDF_FILLMODE_WINDING, 0)
                page.insert_obj(box)
            page.gen_content()
            page.close()
        pdf.save(output)
    return output.getvalue()


def deck_bytes(with_photos=True):
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    box = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(6), Inches(1))
    box.text_frame.text = "Feedback follows the action."
    if with_photos:
        for _ in range(2):
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            slide.shapes.add_picture(io.BytesIO(picture()), Inches(1), Inches(1), width=Inches(6))
    result = io.BytesIO()
    deck.save(result)
    return result.getvalue()


def audio_bytes():
    out = io.BytesIO()
    with wave.open(out, "wb") as recording:
        recording.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        recording.writeframes(b"\0\0" * 8000)
    return out.getvalue()


class MaterialsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.requests = []
        self.text = "Stimulus leads to response. The arrow points right."

        def fake(request):
            self.requests.append(request)
            if request.url.path.endswith("/responses"):
                return httpx.Response(
                    200,
                    json={
                        "status": "completed",
                        "output": [{"content": [{"type": "output_text", "text": self.text}]}],
                    },
                )
            return httpx.Response(
                200,
                json={
                    "text": "Feedback loop.",
                    "segments": [{"start": 0.25, "end": 1.0, "text": "Feedback loop."}],
                },
            )

        self.client = httpx.AsyncClient(transport=httpx.MockTransport(fake))
        self.addAsyncCleanup(self.client.aclose)

    async def read(self, name, data, **options):
        return await materials.extract_material(
            name, data, api_key="test-only", client=self.client, **options
        )

    async def test_relative_names_and_genuine_page_numbers(self):
        items = await self.read("Lectures/Week 4/Feedback.pdf", native_pdf())
        self.assertEqual([i["locator"] for i in items], ["Page 1", "Page 3"])
        self.assertEqual(items[1]["name"], "Lectures/Week 4/Feedback.pdf")
        self.assertIn("recall", items[1]["text"])
        self.assertEqual(len(self.requests), 0)

    async def test_vector_graphic_preserves_text_and_requests_one_visual_reading(self):
        items = await self.read("diagram.pdf", native_pdf(diagram=True))
        self.assertIn("Feedback follows", items[0]["text"])
        self.assertIn("arrow", items[0]["text"])
        self.assertEqual(len(self.requests), 1)

    async def test_picture_only_scan_and_photo_slide(self):
        scan = io.BytesIO()
        with Image.open(io.BytesIO(picture())) as image:
            image.save(scan, "PDF")
        items = await self.read("scan.pdf", scan.getvalue())
        self.assertIn("arrow", items[0]["text"])
        self.assertEqual(items[0]["locator"], "Page 1")
        items = await self.read("deck.pptx", deck_bytes())
        self.assertEqual([i["locator"] for i in items], ["Slide 1", "Slide 2", "Slide 3"])
        self.assertEqual(items[1]["text"], items[2]["text"])
        self.assertIn("arrow", items[1]["text"])
        self.assertEqual(len(self.requests), 2, "shared images should be read once per file")
        for req in self.requests:
            self.assertEqual(req.url.path, "/v1/responses")
            body = json.loads(req.content)
            self.assertFalse(body["store"])
            self.assertTrue(
                body["input"][0]["content"][1]["image_url"].startswith("data:image/jpeg;base64,")
            )

    async def test_docx_native_paragraph_table_and_embedded_photo(self):
        doc = Document()
        doc.add_paragraph("An example relates concepts.")
        t = doc.add_table(1, 2)
        t.cell(0, 0).text = "Term"
        t.cell(0, 1).text = "Meaning"
        doc.add_picture(io.BytesIO(picture()))
        out = io.BytesIO()
        doc.save(out)
        records = await self.read("Unit/handout.docx", out.getvalue())
        self.assertEqual([p["locator"] for p in records], ["Block 1", "Block 2", "Block 3"])
        self.assertIn("Term | Meaning", records[1]["text"])
        self.assertIn("arrow", records[2]["text"])

    async def test_image_file_and_missing_key(self):
        self.assertEqual(
            (await self.read("Photos/diagram.png", picture()))[0]["locator"], "Image 1"
        )
        with patch.dict(os.environ, {"OPENAI_API_KEY": ""}):
            with self.assertRaisesRegex(materials.MaterialError, "OpenAI API key"):
                await materials.extract_material("p.png", picture())
        self.text = materials._NO_VISUAL_CONTENT
        with self.assertRaisesRegex(materials.MaterialError, "No readable"):
            await self.read("logo.png", picture())

    async def test_audio_segments_and_service_fields(self):
        records = await self.read(
            "Week 1/lecture.wav", audio_bytes(), transcription_model="whisper-1"
        )
        self.assertEqual(
            records[0],
            {
                "name": "Week 1/lecture.wav",
                "locator": "00:00.250–00:01.000",
                "text": "Feedback loop.",
            },
        )
        (req,) = self.requests
        self.assertEqual(req.url.path, "/v1/audio/transcriptions")
        self.assertIn(b"verbose_json", req.content)
        self.assertIn(b'filename="lecture.wav"', req.content)

    async def test_transcript_without_timestamps_has_honest_locator(self):
        def fake(req):
            self.assertNotIn(b"verbose_json", req.content)
            return httpx.Response(200, json={"text": "Initial hypothesis stated."})

        async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
            result = await materials.extract_material(
                "audio.mp3",
                b"fixture",
                api_key="test",
                client=client,
                transcription_model="gpt-4o-mini-transcribe",
            )
        self.assertEqual(result[0]["locator"], "Transcript passage 1")

    async def test_plain_text_paste_and_bom(self):
        value = "Concepts\nDéfinition"
        for ext in ("txt", "md", "markdown"):
            records = await self.read("Notes/file." + ext, value.encode("utf-16"))
            self.assertEqual(records[0]["text"], value)
            self.assertEqual(records[0]["locator"], "Lines 1–2")
        self.assertEqual(materials.extract_paste(value)[0]["name"], "Pasted notes")

    async def test_path_format_and_resource_bounds(self):
        for bad in ("../../x.md", "/x.md", "C:\\private\\x.md", "a/../x.md"):
            with self.subTest(bad=bad), self.assertRaises(materials.MaterialError):
                await self.read(bad, b"x")
        for name, data in (
            ("x.foo", b"x"),
            ("x.txt", b""),
            ("x.pdf", b"not a PDF"),
            ("x.md", b"a" * 120001),
            ("x.txt", b"a" * (materials.MAX_BYTES + 1)),
        ):
            with self.subTest(name=name), self.assertRaises(materials.MaterialError):
                await self.read(name, data)
        big = io.BytesIO()
        with zipfile.ZipFile(big, "w", zipfile.ZIP_DEFLATED) as package:
            package.writestr("ppt/media/deceptive.bin", b"a" * (31 * 1024**2))
        with self.assertRaisesRegex(materials.MaterialError, "expands"):
            await self.read("x.pptx", big.getvalue())

    async def test_provider_error_does_not_leak_provider_body(self):
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda _: httpx.Response(401, json={"error": "private diagnostics"})
            )
        ) as client:
            with self.assertRaisesRegex(materials.MaterialError, "authenticate") as ctx:
                await materials.extract_material(
                    "photo.png", picture(), client=client, api_key="fake"
                )
        self.assertNotIn("private diagnostics", str(ctx.exception))

    @unittest.skipUnless(
        shutil.which("soffice") or shutil.which("libreoffice"), "requires LibreOffice"
    )
    async def test_real_legacy_powerpoint_roundtrip(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path / "native.pptx").write_bytes(deck_bytes(False))
            subprocess.run(
                [
                    shutil.which("soffice") or shutil.which("libreoffice"),
                    "-env:UserInstallation=" + (path / "sourceprofile").as_uri(),
                    "--headless",
                    "--convert-to",
                    "ppt:MS PowerPoint 97",
                    "--outdir",
                    temp,
                    str(path / "native.pptx"),
                ],
                timeout=35,
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            binary = (path / "native.ppt").read_bytes()
            self.assertEqual(binary[:8], bytes.fromhex("D0CF11E0A1B11AE1"))
            records = await self.read("Old/deck.ppt", binary)
            self.assertEqual(records[0]["locator"], "Slide 1")
            self.assertIn("Feedback follows", records[0]["text"])

    @unittest.skipUnless(
        shutil.which("soffice") or shutil.which("libreoffice"), "requires LibreOffice"
    )
    async def test_native_diagram_slide_keeps_layout_for_vision(self):
        deck = Presentation(io.BytesIO(deck_bytes(False)))
        shapes = deck.slides[0].shapes
        shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(1), Inches(2), Inches(4), Inches(3))
        buf = io.BytesIO()
        deck.save(buf)
        records = await self.read("Diagrams/flow.pptx", buf.getvalue())
        self.assertIn("Feedback follows", records[0]["text"])
        self.assertIn("arrow", records[0]["text"])
        self.assertEqual(len(self.requests), 1)
