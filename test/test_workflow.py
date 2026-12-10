import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))

from tandem_bundle import WorkflowError, json_bytes, make_bundle, pack, validate_zip
from tandem_export import export_html
from tandem_pdf import crop, extract
from tandem_zotero import LocalAPI, ZoteroAPIError, upload_translation, verify_translation

try:
    import pymupdf
except ImportError:
    pymupdf = None


KEY = "ABCD2345"
PARENT = "BCDE2345"
TRANSLATION = "CDEF2345"


def draft():
    first = {"sourceText": "Try x = 1 [2].", "input": "Try ⟦PT1⟧ ⟦PT2⟧.",
             "locations": [{"pageIndex": 0, "rects": [[70, 690, 173, 701]]}],
             "tokens": {"⟦PT1⟧": {"type": "formula", "text": "x = 1"}, "⟦PT2⟧": "[2]"}}
    second = {"sourceText": "Then hold.", "input": "Then hold.", "locations": [{"pageIndex": 1}]}
    return {"sourceKey": KEY, "sourceSHA256": "a" * 64, "pageCount": 2,
            "blocks": [{"id": "p1", "type": "paragraph", "groups": ["s1", "s2"]}],
            "segments": {"s1": first, "s2": second}}


class BundleWorkflow(unittest.TestCase):
    def test_split_or_merge_groups_with_protected_tokens(self):
        source = draft()
        translated = {"title": "测试", "groups": [{"source": ["s1", "s2"], "text": "尝试 ⟦PT1⟧ ⟦PT2⟧ 后保持。"}]}
        _, document, alignment = make_bundle(source, translated, "zh-CN")
        content = document["blocks"][0]["groups"][0]["content"]
        self.assertIn({"type": "formula", "text": "x = 1"}, content)
        self.assertIn("[2]", content)
        self.assertEqual([loc["pageIndex"] for loc in alignment["groups"][0]["locations"]], [0, 1])
        self.assertEqual(alignment["groups"][0]["targets"], ["s1"])
        source["segments"]["s2"]["granularity"] = "paragraph"
        _, _, alignment = make_bundle(source, translated, "zh-CN")
        self.assertEqual(alignment["groups"][0]["targets"], ["p1"])

    def test_removed_duplicate_and_misordered_protections_rejected(self):
        for text, message in [("尝试 ⟦PT1⟧", "missing"), ("⟦PT1⟧ ⟦PT1⟧ ⟦PT2⟧", "repeated"), ("⟦PT1⟧ ⟦PT2⟧ ⟦PT42⟧", "unexpected")]:
            with self.subTest(message=message), self.assertRaisesRegex(WorkflowError, message):
                make_bundle(draft(), {"groups": [{"source": ["s1", "s2"], "text": text}]}, "zh-CN")
        source = draft()
        expected = {"groups": [{"source": ["s1", "s2"], "text": "⟦PT2⟧ 尝试 ⟦PT1⟧"}]}
        source["segments"]["s1"]["tokens"] = {"⟦PT1⟧": {"open": "strong"}, "⟦PT2⟧": {"close": "⟦PT1⟧"}}
        with self.assertRaisesRegex(WorkflowError, "formatting"):
            make_bundle(source, expected, "zh-CN")

    def test_missing_repeated_and_nonconsecutive_ids_rejected(self):
        for entries, message in [
            ([{"source": ["s1"], "text": "⟦PT1⟧ ⟦PT2⟧"}], "Missing translation for s2"),
            ([{"source": ["s1"], "text": "⟦PT1⟧ ⟦PT2⟧"}, {"source": ["s1"], "text": "重复"}], "multiple translations"),
            ([{"source": ["s2", "s1"], "text": "⟦PT1⟧ ⟦PT2⟧"}], "must be consecutive"),
        ]:
            with self.subTest(message=message), self.assertRaisesRegex(WorkflowError, message):
                make_bundle(draft(), {"groups": entries}, "zh-CN")

    @unittest.skipUnless(shutil.which("node"), "requires Node.js")
    def test_pack_and_validate_shared_schema_and_export_html(self):
        with tempfile.TemporaryDirectory() as temp:
            workspace = Path(temp)
            source = draft()
            source["footnotes"] = [{"id": "note-1", "label": "1", "groups": ["n1"], "location": {"pageIndex": 1}}]
            source["segments"]["n1"] = {"sourceText": "An optional detail.", "input": "An optional detail.", "locations": [{"pageIndex": 1}]}
            source["segments"]["s1"]["tokens"]["⟦PT3⟧"] = {"type": "footnote", "id": "note-1", "label": "1"}
            translations = {"title": "含脚注的译文", "groups": [
                {"source": ["s1", "s2"], "text": "尝试 ⟦PT1⟧ ⟦PT2⟧ 后保持。⟦PT3⟧"},
                {"source": ["n1"], "text": "一条补充说明。"},
            ]}
            (workspace / "source.json").write_bytes(json_bytes(source))
            translated_path = workspace / "translations.json"
            translated_path.write_bytes(json_bytes(translations))
            bundle = workspace / "translation.zip"
            info = pack(workspace, translated_path, bundle, "zh-CN")
            self.assertEqual(info["alignmentGroups"], 2)
            original = bundle.read_bytes()
            pack(workspace, translated_path, bundle, "zh-CN")
            self.assertEqual(bundle.read_bytes(), original)
            self.assertEqual(validate_zip(bundle)["manifest"]["sourceKey"], KEY)
            output = workspace / "paper.html"
            export_html(bundle, output)
            html = output.read_text()
            self.assertIn('href="#note-note-1"', html)
            self.assertIn("尝试", html)
            self.assertNotIn("⟦PT", html)


class ZoteroWorkflow(unittest.TestCase):
    def test_existing_attachment_is_reused_and_source_hash_is_checked(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "paper.pdf"
            source.write_bytes(b"%PDF-1.0 test source")
            bundle = root / "translation.zip"
            manifest = {"sourceKey": KEY, "sourceSHA256": hashlib.sha256(source.read_bytes()).hexdigest(), "language": "zh-CN"}
            with ZipFile(bundle, "w") as archive:
                archive.writestr("manifest.json", json_bytes(manifest))
            api = Mock()
            api.source_pdf.return_value = {"parentItem": PARENT}
            api.attachment_path.side_effect = lambda key, **options: {KEY: source, TRANSLATION: bundle}[key]
            saved = {"linkMode": "imported_file", "filename": "saved.zip", "md5": "f" * 32, "mtime": 1784368864328,
                     "tags": [{"tag": "paper-tandem:pdf:" + KEY}, {"tag": "paper-tandem:language:zh-CN"}]}
            api.children.return_value = ([{"key": TRANSLATION, "data": saved}], "5")
            api.upload_file.return_value = "a" * 32
            result = upload_translation(api, bundle, manifest)
            self.assertEqual(result["attachmentKey"], TRANSLATION)
            api.add_attachment.assert_not_called()
            api.upload_file.assert_called_once_with(TRANSLATION, bundle, filename="saved.zip", content_type="application/zip",
                                                    previous_hash="f" * 32, previous_mtime=1784368864328)
            source.write_bytes(b"%PDF-1.0 a revised file")
            with self.assertRaisesRegex(WorkflowError, "changed"):
                upload_translation(api, bundle, manifest)

    def test_validate_readback_rejects_wrong_attachment_bytes_and_stale_pdf(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            pdf = root / "paper.pdf"
            pdf.write_bytes(b"%PDF-1.0 reviewed version")
            expected = root / "reviewed.zip"
            expected.write_bytes(b"reviewed ZIP bytes")
            stored = root / "stored.zip"
            stored.write_bytes(expected.read_bytes())
            manifest = {"sourceKey": KEY, "sourceSHA256": hashlib.sha256(pdf.read_bytes()).hexdigest(),
                        "language": "zh-CN"}
            saved = {"itemType": "attachment", "parentItem": PARENT, "linkMode": "imported_file",
                     "filename": "stored.zip", "tags": [{"tag": "paper-tandem:pdf:" + KEY}]}
            api = Mock()
            api.source_pdf.return_value = {"parentItem": PARENT}
            api.item.return_value = {"data": saved}
            api.attachment_path.side_effect = lambda key, **options: {KEY: pdf, TRANSLATION: stored}[key]

            result = verify_translation(api, expected, manifest, attachment=TRANSLATION)
            self.assertEqual(result, {"parentKey": PARENT, "pdfKey": KEY, "attachmentKey": TRANSLATION})
            saved["tags"].append({"tag": "paper-tandem:language:fr"})
            with self.assertRaisesRegex(WorkflowError, "language tag"):
                verify_translation(api, expected, manifest, attachment=TRANSLATION)
            saved["tags"].pop()
            stored.write_bytes(b"different ZIP bytes")
            with self.assertRaisesRegex(WorkflowError, "stored ZIP.*differs"):
                verify_translation(api, expected, manifest, attachment=TRANSLATION)
            stored.write_bytes(expected.read_bytes())
            pdf.write_bytes(b"%PDF-1.0 newer version")
            with self.assertRaisesRegex(WorkflowError, f"PDF {KEY} changed"):
                verify_translation(api, expected, manifest, attachment=TRANSLATION)

    def test_single_use_api_authentication_is_reissued_and_sync_uses_distinct_token(self):
        api = LocalAPI("http://127.0.0.1:23119")
        api.server_id = "test-instance"
        api.key = "old-key"
        with patch.object(api, "request", side_effect=[ZoteroAPIError(401, "expired"),
                                                        (b'{"key":"new-key"}', {}), (b"", {})]) as req:
            api.write("PATCH", "/api/users/0/items/" + KEY, b"{}", "application/json", status=204)
            self.assertEqual(req.call_args_list[1].args, ("POST", "/api/local/authorize"))
            self.assertEqual(req.call_args.kwargs["headers"]["Zotero-API-Key"], "new-key")
        with patch.dict("os.environ", {"PAPERTANDEM_SYNC_TOKEN": "sync-key"}), patch.object(
            api, "request", return_value=(b'{"id":"task","status":"queued"}', {})
        ) as req:
            self.assertEqual(api.sync(attachment=TRANSLATION)["status"], "queued")
            self.assertEqual(req.call_args.kwargs["headers"], {"Authorization": "Bearer sync-key", "Content-Type": "application/json"})
            self.assertEqual(json.loads(req.call_args.kwargs["body"]), {"attachmentKey": TRANSLATION})
        with self.assertRaisesRegex(WorkflowError, "loopback"):
            LocalAPI("http://example.com")

    def test_remembered_authorization_is_private_and_partitioned_by_server(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict("os.environ", {"XDG_STATE_HOME": temp}):
            api = LocalAPI("http://localhost:23119")
            api.server_id = "profile-a"
            with patch.object(api, "request", return_value=(json_bytes({"key": "K" * 32, "remember": True}), {})):
                api.authorize()
            remembered = api.credential_file()
            self.assertEqual(remembered.stat().st_mode & 0o077, 0)
            self.assertEqual(api.remembered_key(), "K" * 32)
            api.server_id = "profile-b"
            self.assertIsNone(api.remembered_key())

    def test_replacement_registers_with_previous_webdav_baseline(self):
        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp) / "translation.zip"
            bundle.write_bytes(b"test file payload")
            api = LocalAPI("http://localhost:23119")
            token = "A" * 32
            upload_path = "/api/local/uploads/" + token
            payload = {"url": "http://localhost:23119" + upload_path, "uploadKey": token, "contentType": "application/zip"}
            condition = {"If-Match": '"' + "f" * 32 + '"'}
            with patch.object(api, "write", side_effect=[(json_bytes(payload), {}), (b"", {})]) as write, \
                    patch.object(api, "request") as request, patch.object(api, "attachment_path", return_value=bundle):
                api.upload_file(TRANSLATION, bundle, filename=bundle.name, content_type="application/zip",
                                previous_hash="f" * 32, previous_mtime=1784368864328)
                authorization, registration = write.call_args_list
                self.assertEqual(parse_qs(authorization.args[2].decode())["mtime"], ["1784368864328"])
                self.assertEqual(authorization.kwargs["headers"], condition)
                self.assertEqual(registration.kwargs["headers"], condition)
                self.assertEqual(request.call_args.args[:2], ("POST", upload_path))
                self.assertEqual(request.call_args.kwargs["status"], 201)


@unittest.skipUnless(pymupdf, "requires PyMuPDF")
class PDFWorkflow(unittest.TestCase):
    def test_two_column_pdf_sentence_coordinates_and_attached_figure(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path = root / "paper.pdf"
            with pymupdf.open() as document:
                page = document.new_page(width=600, height=800)
                page.insert_text((45, 54), "Two column article", fontsize=22)
                page.insert_text((45, 100), "Offline translation works. Data stay local.", fontsize=10)
                page.insert_text((320, 102), "Offline translation works.", fontsize=10)
                page.insert_text((45, 150), "Keep x = 2 [1] here.", fontname="hebi", fontsize=10)
                pixmap = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 70, 50), False)
                pixmap.clear_with(180)
                page.insert_image(pymupdf.Rect(40, 200, 205, 295), pixmap=pixmap)
                page.insert_text((45, 315), "Figure 1. Retain the original image.", fontsize=10)
                page.set_rotation(90)
                document.save(path)
            summary = extract(path, root / "work", KEY)
            self.assertEqual(summary["pageCount"], 1)
            source = json.loads((root / "work/source.json").read_text())
            duplicate = [group for group in source["segments"].values() if group["sourceText"] == "Offline translation works."]
            self.assertEqual(len(duplicate), 2)
            self.assertEqual([group["locations"][0]["rects"][0][0] for group in duplicate], [45, 320])
            self.assertGreater(duplicate[0]["locations"][0]["rects"][0][1], 690)
            figure = next(block for block in source["blocks"] if block["type"] == "figure")
            self.assertEqual(figure["label"], "图 1")
            caption = source["segments"][figure["caption"][0]]["sourceText"]
            self.assertEqual(caption, "Retain the original image.")
            self.assertTrue((root / "work" / figure["image"]).is_file())
            formula = next(group for group in source["segments"].values() if "Keep" in group["sourceText"])
            self.assertIn({"type": "formula", "text": "x = 2"}, formula["tokens"].values())
            self.assertIn("[1]", formula["tokens"].values())
            self.assertTrue(any(isinstance(token, dict) and "open" in token for token in formula["tokens"].values()))
            crop_result = crop(path, root / "work", 0, [40, 505, 205, 600], "images/review.png")
            self.assertEqual(crop_result["location"]["rects"], [[40, 505, 205, 600]])

    def test_vector_figure_and_table_are_cropped_with_aligned_captions(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path = root / "paper.pdf"
            with pymupdf.open() as document:
                page = document.new_page(width=600, height=800)
                page.insert_text((40, 50), "An example with vector graphics and tables.", fontsize=12)
                page.draw_rect(pymupdf.Rect(50, 90, 210, 160), fill=(.6, .7, .8))
                page.insert_text((40, 183), "Figure 2. Vector artwork.", fontsize=10)
                page.insert_text((40, 230), "Table 1. Summary figures.", fontsize=10)
                for y in (250, 280, 310):
                    page.draw_line((40, y), (240, y))
                for x in (40, 140, 240):
                    page.draw_line((x, 250), (x, 310))
                for x, y, value in ((48, 270, "Unit"), (148, 270, "Value"), (48, 300, "A"), (148, 300, "3.5")):
                    page.insert_text((x, y), value, fontsize=9)
                document.save(path)
            extract(path, root / "work", KEY)
            source = json.loads((root / "work/source.json").read_text())
            figures = [block for block in source["blocks"] if block["type"] in {"figure", "table"}]
            self.assertEqual([block["label"] for block in figures], ["图 2", "表 1"])
            self.assertEqual([source["segments"][block["caption"][0]]["sourceText"] for block in figures],
                             ["Vector artwork.", "Summary figures."])
            self.assertTrue(all((root / "work" / block["image"]).is_file() for block in figures))


if __name__ == "__main__":
    unittest.main()
