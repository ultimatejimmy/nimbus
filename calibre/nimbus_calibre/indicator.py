"""The "In Nimbus" indicator: a tags-style custom column plus a cover grid emblem.

The helpers above the "Calibre side" line have no Calibre imports, so they can be
unit tested without Calibre installed.
"""

import os
import re
from typing import Any, Callable, Dict, Iterable, List, Sequence, Tuple

COLUMN_LABEL = "nimbus"
COLUMN_HEADING = "In Nimbus"
FALLBACK_LABEL = "nimbus_cloud"
ICON_FILE = "cloud.png"
EMBLEM_KIND = "icon_only"

# Calibre's cover grid evaluates this template per book and looks the result up in
# config_dir/cc_icons. It is non-empty only when the book is in at least one account.
_RULE_RE = re.compile(r"^program: test\(field\('#nimbus(_cloud(_\d+)?)?'\), '" + re.escape(ICON_FILE) + r"', ''\)$")


def emblem_template(label: str) -> str:
    return f"program: test(field('#{label}'), '{ICON_FILE}', '')"


def pick_label(existing_labels: Iterable[str]) -> str:
    """Use `nimbus`, or `nimbus_cloud`, `nimbus_cloud_2`… if the library already has that lookup name."""
    used = set(existing_labels)
    if COLUMN_LABEL not in used:
        return COLUMN_LABEL
    candidate, n = FALLBACK_LABEL, 2
    while candidate in used:
        candidate = f"{FALLBACK_LABEL}_{n}"
        n += 1
    return candidate


def add_emblem_rule(rules: Sequence[Tuple[Any, ...]], label: str) -> List[Tuple[Any, ...]]:
    """Return the rules with our emblem present exactly once. Other rules are untouched."""
    kept = [r for r in rules if not is_our_rule(r)]
    kept.append((EMBLEM_KIND, f"#{label}", emblem_template(label)))
    return kept


def remove_emblem_rule(rules: Sequence[Tuple[Any, ...]]) -> List[Tuple[Any, ...]]:
    """Return the rules without our emblem. Other rules are left alone."""
    return [r for r in rules if not is_our_rule(r)]


def is_our_rule(rule: Any) -> bool:
    try:
        return len(rule) == 3 and isinstance(rule[2], str) and bool(_RULE_RE.match(rule[2]))
    except TypeError:
        return False


def emblem_style_for(current: str, enabled: bool, turned_on_by_us: bool) -> Tuple[str, bool]:
    """What Calibre's cover grid `emblem_style` should be, and whether we are the one who turned it on.

    Emblems are off ("none") by default in Calibre. We turn them on once; if the user then
    turns them off in Calibre, that choice is respected. Turning the Nimbus setting off
    only undoes a change we made ourselves.
    """
    if enabled:
        if current == "none" and not turned_on_by_us:
            return "emboss", True
        return current, turned_on_by_us
    if turned_on_by_us and current == "emboss":
        return "none", False
    return current, False


def clean_names(names: Iterable[str]) -> List[str]:
    """Account names in order, without blanks or duplicates."""
    out: List[str] = []
    for n in names:
        n = (n or "").strip()
        if n and n not in out:
            out.append(n)
    return out


def only_changed(new: Dict[int, List[str]], current_for: Callable[[int], Any]) -> Dict[int, List[str]]:
    """Keep only books whose column value differs from what Calibre already holds."""
    out: Dict[int, List[str]] = {}
    for cid, names in new.items():
        if list(current_for(cid) or []) != list(names):
            out[cid] = list(names)
    return out


# ---- Calibre side ----------------------------------------------------------------------
# Everything below needs a running Calibre. Imports are local to keep the helpers above
# importable in tests.


def custom_labels(db: Any) -> set:
    """Lookup labels (without the leading #) of every custom column in this library."""
    meta = db.new_api.field_metadata.custom_field_metadata()
    return {k[1:] for k in meta if isinstance(k, str) and k.startswith("#")}


PREF_KEY = "nimbus_indicator_label"


def indicator_label(db: Any) -> str:
    """The label of the indicator column this library was given, or "" if none yet.

    Stored in the library's own preferences, so a column the user made with the same
    name for something else is never written to.
    """
    return str(db.new_api.pref(PREF_KEY, "") or "")


def ensure_column(db: Any) -> str:
    """Create the indicator column in this library the first time. Returns its label.

    Calibre shows a new column only after a restart, so until then `column_ready` is
    False and writes are skipped. Later calls reuse the stored label.
    """
    label = indicator_label(db)
    if label:
        return label
    label = pick_label(custom_labels(db))
    db.create_custom_column(
        label,
        COLUMN_HEADING,
        "text",
        True,  # tags-style: several accounts per book
        editable=False,
        display={},
    )
    db.new_api.set_pref(PREF_KEY, label)
    return label


def column_ready(db: Any, label: str) -> bool:
    """True once Calibre has loaded the column (after the restart that follows creating it)."""
    return bool(label) and label in custom_labels(db)


def install_icon(data: bytes, config_dir: str) -> None:
    """Write the emblem icon into Calibre's cc_icons folder, where cover emblems read from.

    Takes the file's contents: the plugin runs from inside a zip, so the bundled icon
    has no path on disk to copy from.
    """
    dest_dir = os.path.join(config_dir, "cc_icons")
    os.makedirs(dest_dir, exist_ok=True)
    with open(os.path.join(dest_dir, ICON_FILE), "wb") as f:
        f.write(data)


def set_emblem(db: Any, label: str, enabled: bool, icon_data: bytes = b"") -> None:
    """Add or remove our cover grid emblem rule for the indicator column."""
    rules = tuple(db.new_api.pref("cover_grid_icon_rules", ()) or ())
    if enabled:
        from calibre.constants import config_dir

        install_icon(icon_data, config_dir)
        new_rules = add_emblem_rule(rules, label)
    else:
        new_rules = remove_emblem_rule(rules)
    if tuple(new_rules) != rules:
        db.new_api.set_pref("cover_grid_icon_rules", list(new_rules))
