import hashlib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

CALIBRE_DIR = Path(__file__).resolve().parents[1]
for p in (str(CALIBRE_DIR), str(CALIBRE_DIR / "tests")):
    if p not in sys.path:
        sys.path.insert(0, p)

from nimbus_calibre.cloud import RootPrefixedFS
from nimbus_calibre.sync_engine import (
    find_replaced_edits,
    load_or_init_catalog,
    pull_book_info,
    push_book,
    update_metadata_and_covers,
)
from test_jobs import _import_ui_with_qt_stub
from test_sync_engine import InMemoryDriver

DEV = "Calibre-Test_0001"
META = {"title": "Dune", "authors": ["Frank Herbert"], "series": None, "tags": ["SF"], "language": "eng", "format": "epub"}
COVER = b"calibre cover"
FAR = 4070908800


class TestEdits(unittest.TestCase):
    def setUp(self):
        self.drv = InMemoryDriver()
        self.fs = RootPrefixedFS(self.drv, "Nimbus")
        with tempfile.NamedTemporaryFile(suffix=".epub", delete=False) as tf:
            tf.write(b"PKedits" * 100)
            self.epub = tf.name
        self.addCleanup(os.unlink, self.epub)
        self.bid, _, _ = push_book(self.fs, DEV, META, self.epub, COVER)

    def item(self, meta=META, cover=COVER):
        return {"cid": 7, "meta": meta, "cover_bytes": cover, "identifiers": {"nimbus": self.bid}}

    def entry(self):
        return load_or_init_catalog(self.fs, DEV)["books"][self.bid]

    def edit_catalog(self, **fields):
        cat = load_or_init_catalog(self.fs, DEV)
        cat["books"][self.bid].update(fields)
        self.fs.upload_json("_sync/catalog.json", cat)

    def device_record(self, **fields):
        self.fs.upload_json("_sync/devices/Kobo_1/bookinfo.json", {"device_id": "Kobo_1", "books": {self.bid: fields}})

    def replaced(self, **kw):
        return find_replaced_edits(load_or_init_catalog(self.fs, DEV), pull_book_info(self.fs), [self.item(**kw)])

    def update(self, **kw):
        update_metadata_and_covers(self.fs, DEV, [self.item(**kw)], book_info=pull_book_info(self.fs))

    def test_no_warning_without_edits_even_when_calibre_changed(self):
        self.assertEqual(self.replaced(meta={**META, "title": "Dune 2"}, cover=b"new"), [])

    def test_warns_about_web_edits_that_differ(self):
        self.edit_catalog(title="Dune (Fixed)", details_original={"title": "Dune"}, details_sig="x")
        self.assertEqual(self.replaced(), [(7, "Dune (Fixed)")])
        self.assertEqual(self.replaced(meta={**META, "title": "Dune (Fixed)"}), [])

    def test_warns_about_web_covers(self):
        self.edit_catalog(cover_etag="v2_web_5", cover_original=True, cover_sig="v2_web_5")
        self.assertEqual(self.replaced(), [(7, "Dune")])
        self.assertEqual(self.replaced(cover=None), [])

    def test_warns_about_newer_koreader_changes_only(self):
        self.device_record(details={"updated_at": FAR, "value": {"title": "Mine"}})
        self.assertEqual(self.replaced(), [(7, "Mine")])
        self.device_record(details={"updated_at": 5, "value": {"title": "Mine"}})
        self.assertEqual(self.replaced(), [])
        self.device_record(cover={"updated_at": FAR, "value": {"ext": "png", "sha256": "ab"}})
        self.assertEqual(self.replaced(), [(7, "Dune")])
        self.device_record(cover={"updated_at": FAR, "value": {"ext": "jpg", "sha256": hashlib.sha256(COVER).hexdigest()}})
        self.assertEqual(self.replaced(), [])

    def test_replacing_reaches_koreader_and_ends_the_warning(self):
        self.device_record(
            details={"updated_at": FAR, "value": {"title": "Mine", "description": "Sand."}},
            cover={"updated_at": FAR, "value": {"ext": "png", "sha256": "ab"}},
            rating={"updated_at": 9, "value": 4},
        )
        self.edit_catalog(details_original={"title": "Dune"}, details_sig="x", cover_original=True, cover_sig="y")
        self.update()
        entry = self.entry()
        self.assertEqual((entry["title"], entry["details_updated_at"]), ("Dune", FAR + 1))
        for gone in ("details_original", "details_sig", "cover_original", "cover_sig"):
            self.assertNotIn(gone, entry)
        merged = pull_book_info(self.fs)[self.bid]
        self.assertEqual(
            merged["details"]["value"],
            {"title": "Dune", "authors": "Frank Herbert", "language": "eng", "keywords": "SF", "description": "Sand."},
        )
        self.assertEqual(merged["details"]["device_id"], DEV)
        self.assertEqual(merged["cover"]["value"]["sha256"], hashlib.sha256(COVER).hexdigest())
        self.assertEqual(self.drv.files[f"Nimbus/_sync/devices/{DEV}/covers/{self.bid}.jpg"], COVER)
        self.assertEqual(merged["rating"]["value"], 4)
        self.assertEqual(self.replaced(), [])

    def test_books_never_edited_get_no_records(self):
        self.update()
        self.assertNotIn(f"Nimbus/_sync/devices/{DEV}/bookinfo.json", self.drv.files)
        self.assertGreater(self.entry()["details_updated_at"], 0)

    def test_a_book_without_a_calibre_cover_keeps_the_one_from_nimbus(self):
        self.edit_catalog(cover_etag="v2_web_5", has_cover=True, cover_original=False, cover_sig="v2_web_5")
        self.update(cover=None)
        self.assertEqual((self.entry()["has_cover"], self.entry()["cover_etag"]), (True, "v2_web_5"))


class TestAsking(unittest.TestCase):
    def setUp(self):
        self.ui = _import_ui_with_qt_stub()
        self.action = self.ui.NimbusAction.__new__(self.ui.NimbusAction)
        self.action.gui = MagicMock()
        self.action._persist_refreshed_tokens = MagicMock()
        self.action._show_status = MagicMock()
        self.proceed, self.stop = MagicMock(), MagicMock()

    def answer(self, reply, conflicts, total=2, checked=True):
        state = {"refreshed_tokens": {}, "book_info": {"a": {}}, "conflicts": conflicts, "checked": checked}
        self.action._ask_about_edits = MagicMock(return_value=reply)
        job = MagicMock(failed=not checked, killed=False, exception="boom", log=None)
        with patch.object(self.ui, "error_dialog", MagicMock()) as error:
            self.action._on_edits_checked(job, state, total, self.proceed, self.stop)
        return error

    def test_goes_on_without_asking_when_nothing_would_be_replaced(self):
        self.answer("cancel", [])
        self.action._ask_about_edits.assert_not_called()
        self.proceed.assert_called_once_with({"book_info": {"a": {}}, "skip": set()})

    def test_replace_skip_and_cancel(self):
        self.answer("replace", [("a", 1, "T")])
        self.assertEqual(self.proceed.call_args[0][0]["skip"], set())
        self.answer("skip", [("a", 1, "T")])
        self.assertEqual(self.proceed.call_args[0][0]["skip"], {("a", 1)})
        self.assertEqual(self.proceed.call_count, 2)
        self.stop.assert_not_called()
        self.answer("skip", [("a", 1, "T")], total=1)
        self.answer("cancel", [("a", 1, "T")])
        self.assertEqual((self.proceed.call_count, self.stop.call_count), (2, 2))

    def test_a_failed_check_sends_nothing(self):
        self.answer("replace", [], checked=False).assert_called_once()
        self.proceed.assert_not_called()
        self.stop.assert_called_once()

    def test_workers_check_and_then_leave_out_skipped_books(self):
        drv = InMemoryDriver()
        fs = RootPrefixedFS(drv, "N")
        with tempfile.NamedTemporaryFile(suffix=".epub", delete=False) as tf:
            tf.write(b"PKworker" * 100)
        self.addCleanup(os.unlink, tf.name)
        bid, _, cat = push_book(fs, DEV, META, tf.name, COVER)
        cat["books"][bid].update(title="Edited", details_original={"title": "Dune"})
        fs.upload_json("_sync/catalog.json", cat)
        acc = {"id": "a", "name": "A", "provider": "webdav"}
        state = {"refreshed_tokens": {}, "book_info": {}, "conflicts": []}
        task = (3, {**META, "_calibre_mi": None}, COVER, {"nimbus": bid})
        with patch.object(self.ui, "build_cloud_fs", return_value=fs):
            self.ui._check_edits_worker([task], [acc], state)
            self.assertEqual(state["conflicts"], [("a", 3, "Edited")])
            sent = {"updated": [], "skipped": 0, "refreshed_tokens": {}, "skip": {("a", 3)}}
            self.ui._update_metadata_worker([task], [acc], DEV, sent)
            self.assertEqual(sent["updated"], [])
            self.ui._update_metadata_worker([task], [acc], DEV, {**sent, "skip": set()})
        self.assertEqual(load_or_init_catalog(fs, DEV)["books"][bid]["title"], "Dune")


if __name__ == "__main__":
    unittest.main()
