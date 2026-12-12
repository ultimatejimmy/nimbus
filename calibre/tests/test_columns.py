import sys
import unittest
from pathlib import Path

CALIBRE_DIR = Path(__file__).resolve().parents[1]
if str(CALIBRE_DIR) not in sys.path:
    sys.path.insert(0, str(CALIBRE_DIR))

from nimbus_calibre.config import clean_column, write_columns


class CleanColumnTests(unittest.TestCase):
    def test_single_hash_is_kept(self):
        self.assertEqual(clean_column("#okundu"), "#okundu")

    def test_double_hash_from_older_versions_is_fixed(self):
        self.assertEqual(clean_column("##okundu"), "#okundu")

    def test_missing_hash_is_added(self):
        self.assertEqual(clean_column("okundu"), "#okundu")

    def test_empty_means_not_mapped(self):
        for value in ("", None, "  ", "#", "##"):
            self.assertEqual(clean_column(value), "")


class FakeDb:
    """Raises KeyError for a column it doesn't have, as Calibre's set_field does."""

    def __init__(self, columns, bad=()):
        self.columns = set(columns)
        self.bad = set(bad)
        self.written = {}
        outer = self

        class Meta:
            def all_field_keys(self):
                return set(outer.columns)

        self.field_metadata = Meta()

    def set_field(self, name, changes):
        if name not in self.columns:
            raise KeyError(name)
        if name in self.bad:
            raise ValueError("wrong type")
        self.written[name] = changes


class WriteColumnsTests(unittest.TestCase):
    def test_double_hash_mapping_from_older_versions_is_written(self):
        db = FakeDb({"#okundu"})
        skipped = write_columns(db, {"col_percent": "##okundu"}, {"col_percent": {1: 50.0}})
        self.assertEqual(skipped, [])
        self.assertEqual(db.written, {"#okundu": {1: 50.0}})

    def test_missing_column_is_skipped_and_others_still_written(self):
        db = FakeDb({"#status"})
        mapping = {"col_percent": "#gone", "col_status": "#status"}
        skipped = write_columns(db, mapping, {"col_percent": {1: 5.0}, "col_status": {1: "reading"}})
        self.assertEqual(skipped, ["#gone"])
        self.assertEqual(db.written, {"#status": {1: "reading"}})

    def test_column_that_refuses_values_is_skipped(self):
        db = FakeDb({"#a", "#b"}, bad={"#a"})
        mapping = {"col_percent": "#a", "col_status": "#b"}
        skipped = write_columns(db, mapping, {"col_percent": {1: 5.0}, "col_status": {1: "x"}})
        self.assertEqual(skipped, ["#a"])
        self.assertEqual(db.written, {"#b": {1: "x"}})

    def test_unmapped_or_unchanged_columns_are_left_alone(self):
        db = FakeDb({"#a"})
        skipped = write_columns(db, {"col_percent": "", "col_status": "#a"}, {"col_percent": {1: 5.0}, "col_status": {}})
        self.assertEqual(skipped, [])
        self.assertEqual(db.written, {})


if __name__ == "__main__":
    unittest.main()
