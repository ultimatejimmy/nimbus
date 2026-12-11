import sys
import tempfile
import unittest
from pathlib import Path

CALIBRE_DIR = Path(__file__).resolve().parents[1]
if str(CALIBRE_DIR) not in sys.path:
    sys.path.insert(0, str(CALIBRE_DIR))

from nimbus_calibre.indicator import (
    add_emblem_rule,
    clean_names,
    emblem_style_for,
    emblem_template,
    install_icon,
    is_our_rule,
    only_changed,
    pick_label,
    remove_emblem_rule,
)


class PickLabelTests(unittest.TestCase):
    def test_default_label_when_free(self):
        self.assertEqual(pick_label(["tags", "series"]), "nimbus")

    def test_falls_back_when_nimbus_taken(self):
        self.assertEqual(pick_label(["nimbus"]), "nimbus_cloud")

    def test_numbers_further_clashes(self):
        self.assertEqual(pick_label(["nimbus", "nimbus_cloud"]), "nimbus_cloud_2")


class EmblemRuleTests(unittest.TestCase):
    def test_add_puts_one_rule_for_the_label(self):
        rules = add_emblem_rule((), "nimbus")
        self.assertEqual(rules, [("icon_only", "#nimbus", emblem_template("nimbus"))])

    def test_add_is_idempotent(self):
        once = add_emblem_rule((), "nimbus")
        twice = add_emblem_rule(once, "nimbus")
        self.assertEqual(twice, once)

    def test_add_replaces_rule_for_older_label(self):
        rules = add_emblem_rule((), "nimbus_cloud")
        updated = add_emblem_rule(rules, "nimbus")
        self.assertEqual(updated, [("icon_only", "#nimbus", emblem_template("nimbus"))])

    def test_other_rules_are_kept_in_order(self):
        other = ("icon", "#rating", "stars.png")
        rules = add_emblem_rule((other,), "nimbus")
        self.assertEqual(rules[0], other)
        self.assertEqual(len(rules), 2)

    def test_remove_only_takes_our_rule(self):
        other = ("icon_only", "#series", "{#series:|x.png|}")
        rules = add_emblem_rule((other,), "nimbus")
        self.assertEqual(remove_emblem_rule(rules), [other])

    def test_user_rule_with_same_column_is_not_ours(self):
        mine = ("icon_only", "#nimbus", "{#nimbus:|cloud.png|}")
        self.assertFalse(is_our_rule(mine))
        self.assertEqual(remove_emblem_rule([mine]), [mine])

    def test_bad_rule_shapes_do_not_crash(self):
        self.assertFalse(is_our_rule("cloud"))
        self.assertFalse(is_our_rule(None))


class InstallIconTests(unittest.TestCase):
    def test_writes_icon_into_cc_icons(self):
        with tempfile.TemporaryDirectory() as config_dir:
            install_icon(b"png", config_dir)
            self.assertEqual((Path(config_dir) / "cc_icons" / "cloud.png").read_bytes(), b"png")


class EmblemStyleTests(unittest.TestCase):
    def test_turns_emblems_on_when_off(self):
        self.assertEqual(emblem_style_for("none", True, False), ("emboss", True))

    def test_leaves_users_own_style_alone(self):
        self.assertEqual(emblem_style_for("gutter", True, False), ("gutter", False))
        self.assertEqual(emblem_style_for("gutter", False, False), ("gutter", False))

    def test_does_not_override_user_turning_them_off_in_calibre(self):
        self.assertEqual(emblem_style_for("none", True, True), ("none", True))

    def test_setting_off_undoes_only_our_change(self):
        self.assertEqual(emblem_style_for("emboss", False, True), ("none", False))
        self.assertEqual(emblem_style_for("emboss", False, False), ("emboss", False))


class ValueHelperTests(unittest.TestCase):
    def test_clean_names_drops_blanks_and_duplicates(self):
        self.assertEqual(clean_names([" Fiction ", "", "Work", "Fiction", None]), ["Fiction", "Work"])

    def test_only_changed_skips_equal_values(self):
        current = {1: ["Fiction"], 2: []}
        new = {1: ["Fiction"], 2: ["Work"], 3: []}
        changes = only_changed(new, lambda cid: current.get(cid, []))
        self.assertEqual(changes, {2: ["Work"]})


if __name__ == "__main__":
    unittest.main()
