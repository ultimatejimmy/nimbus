"""Calibre InterfaceAction UI for Nimbus Cloud."""

import copy
import datetime
import os
import shutil
import tempfile
import threading
from typing import Any, Dict, List, Optional

try:
    from qt.core import QIcon, QMenu, QMessageBox, QPixmap, QToolButton
except ImportError:  # pragma: no cover
    from PyQt5.QtGui import QIcon, QPixmap
    from PyQt5.QtWidgets import QMenu, QMessageBox, QToolButton

try:
    from calibre.gui2 import Dispatcher, error_dialog, info_dialog
    from calibre.gui2.actions import InterfaceAction
    from calibre.gui2.threaded_jobs import ThreadedJob
except ImportError:  # pragma: no cover
    Dispatcher = None  # type: ignore
    error_dialog = None  # type: ignore
    info_dialog = None  # type: ignore
    ThreadedJob = None  # type: ignore

    class InterfaceAction:  # type: ignore
        pass

from .cloud import build_cloud_fs
from .config import (
    PROVIDER_LABELS,
    get_account_by_id,
    get_accounts,
    get_default_account,
    get_device_id,
    prefs,
    resolve_account_for_cloud,
    update_account_tokens,
    write_columns,
)
from .dialogs import NimbusConfigDialog, SelectAccountsDialog
from .indicator import (
    ICON_FILE,
    clean_names,
    column_ready,
    emblem_style_for,
    ensure_column,
    indicator_label,
    only_changed,
    set_emblem,
)
from .sync_engine import (
    PREFERRED_FORMATS,
    compute_indicator_values,
    find_replaced_edits,
    find_uuid_matches,
    format_highlights_html,
    load_or_init_catalog,
    pull_book_info,
    pull_merged_state,
    push_book,
    update_metadata_and_covers,
)
from .updater import check_for_update, download_and_install_update


def _check_edits_worker(books, account_configs, state, abort=None, log=None, notifications=None):
    """Background ThreadedJob worker to find books changed in Nimbus or KOReader since Calibre sent them.

    `books` is a list of (cid, meta, cover_bytes, identifiers).
    """
    total = max(1, len(account_configs))
    live_tokens_by_owner: Dict[str, Dict[str, Any]] = {}
    for idx, acc in enumerate(account_configs):
        if abort is not None and abort.is_set():
            return state
        if notifications is not None:
            notifications.put((idx / total, f"Checking for newer changes in {acc.get('name') or acc['id']}…"))
        owner = acc.get("token_owner_id") or acc["id"]
        if owner in live_tokens_by_owner:
            acc["oauth_tokens"] = dict(live_tokens_by_owner[owner])

        def _on_tokens(provider, new_tokens, _owner=owner, _acc=acc):
            live_tokens_by_owner[_owner] = dict(new_tokens)
            state["refreshed_tokens"][_owner] = dict(new_tokens)
            _acc["oauth_tokens"] = dict(new_tokens)

        fs = build_cloud_fs(acc, on_save_tokens=_on_tokens)
        info = pull_book_info(fs)
        state["book_info"][acc["id"]] = info
        items = [
            {
                "cid": cid,
                "meta": meta,
                "cover_bytes": cover_bytes,
                "identifiers": identifiers,
                "id_key": acc.get("identifier_key") or "nimbus",
            }
            for cid, meta, cover_bytes, identifiers in books
        ]
        catalog = load_or_init_catalog(fs, "")
        state["conflicts"].extend((acc["id"], cid, title) for cid, title in find_replaced_edits(catalog, info, items))
    # The job that follows starts from the newest sign-in of each account.
    for acc in account_configs:
        owner = acc.get("token_owner_id") or acc["id"]
        if owner in live_tokens_by_owner:
            acc["oauth_tokens"] = dict(live_tokens_by_owner[owner])
    state["checked"] = True
    return state


def _push_books_worker(tasks, account_configs, device_id, tmpdir, state, abort=None, log=None, notifications=None):
    """Background ThreadedJob worker to upload staged books to one or more Nimbus Cloud accounts."""
    def _log(msg):
        if log is not None:
            log(msg)

    def _notify(frac, msg):
        if notifications is not None:
            notifications.put((frac, msg))

    try:
        total_ops = max(1, len(tasks) * len(account_configs))
        done_ops = 0
        live_tokens_by_owner: Dict[str, Dict[str, Any]] = {}
        for acc in account_configs:
            if abort is not None and abort.is_set():
                _log("Upload aborted by user.")
                break

            acc_id = acc["id"]
            token_owner_id = acc.get("token_owner_id") or acc_id
            acc_name = acc.get("name") or acc_id
            id_key = acc.get("identifier_key") or "nimbus"
            acc_tag = (acc.get("tag") or "").strip()

            if token_owner_id in live_tokens_by_owner:
                acc["oauth_tokens"] = dict(live_tokens_by_owner[token_owner_id])

            def _on_tokens(provider, new_tokens, _owner=token_owner_id, _acc=acc):
                live_tokens_by_owner[_owner] = dict(new_tokens)
                state["refreshed_tokens"][_owner] = dict(new_tokens)
                _acc["oauth_tokens"] = dict(new_tokens)

            fs = build_cloud_fs(acc, on_save_tokens=_on_tokens)
            catalog = None

            for cid, meta, dest, cover_bytes, identifiers in tasks:
                if abort is not None and abort.is_set():
                    _log("Upload aborted by user.")
                    break
                if (acc_id, cid) in state.get("skip", ()):
                    done_ops += 1
                    continue
                title = meta.get("title") or f"Book {cid}"
                _notify(done_ops / total_ops, f"Uploading {title} to {acc_name}…")
                _log(f"Uploading {title} ({meta.get('format')}) to {acc_name}…")

                book_meta = dict(meta)
                calibre_mi = book_meta.pop("_calibre_mi", None)
                book_meta["nimbus_id"] = identifiers.get(id_key)
                folder_template = (acc.get("folder_template") or "").strip()
                bid, _, catalog = push_book(
                    fs,
                    device_id,
                    book_meta,
                    dest,
                    cover_bytes,
                    catalog=catalog,
                    folder_template=folder_template,
                    calibre_mi=calibre_mi,
                    book_info=state.get("book_info", {}).get(acc_id),
                )
                state["pushed"].append((cid, id_key, bid, acc_tag))
                _log(f"Uploaded {title} -> {acc_name} ({id_key}:{bid})")
                done_ops += 1

        _notify(1.0, f"Uploaded {len(state['pushed'])} item(s) to Nimbus Cloud")
        return state
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def _update_metadata_worker(tasks, account_configs, device_id, state, abort=None, log=None, notifications=None):
    """Background ThreadedJob worker to update metadata & covers for already-linked books."""
    def _log(msg):
        if log is not None:
            log(msg)

    def _notify(frac, msg):
        if notifications is not None:
            notifications.put((frac, msg))

    total_accounts = max(1, len(account_configs))
    live_tokens_by_owner: Dict[str, Dict[str, Any]] = {}
    for idx, acc in enumerate(account_configs):
        if abort is not None and abort.is_set():
            _log("Metadata update aborted by user.")
            break

        acc_id = acc["id"]
        token_owner_id = acc.get("token_owner_id") or acc_id
        acc_name = acc.get("name") or acc_id
        id_key = acc.get("identifier_key") or "nimbus"
        acc_tag = (acc.get("tag") or "").strip()
        folder_template = (acc.get("folder_template") or "").strip()

        if token_owner_id in live_tokens_by_owner:
            acc["oauth_tokens"] = dict(live_tokens_by_owner[token_owner_id])

        def _on_tokens(provider, new_tokens, _owner=token_owner_id, _acc=acc):
            live_tokens_by_owner[_owner] = dict(new_tokens)
            state["refreshed_tokens"][_owner] = dict(new_tokens)
            _acc["oauth_tokens"] = dict(new_tokens)

        _notify(idx / total_accounts, f"Updating metadata & covers in {acc_name}…")
        _log(f"Updating metadata & covers for {len(tasks)} selected book(s) in {acc_name}…")
        fs = build_cloud_fs(acc, on_save_tokens=_on_tokens)

        items = []
        for cid, meta, cover_bytes, identifiers in tasks:
            if (acc_id, cid) in state.get("skip", ()):
                continue
            book_meta = dict(meta)
            calibre_mi = book_meta.pop("_calibre_mi", None)
            items.append({
                "cid": cid,
                "meta": book_meta,
                "cover_bytes": cover_bytes,
                "identifiers": identifiers,
                "id_key": id_key,
                "acc_tag": acc_tag,
                "calibre_mi": calibre_mi,
            })

        updated, skipped, _ = update_metadata_and_covers(
            fs,
            device_id,
            items,
            folder_template=folder_template,
            book_info=state.get("book_info", {}).get(acc_id),
        )
        state["updated"].extend(updated)
        state["skipped"] += skipped
        _log(f"{acc_name}: updated {len(updated)} book(s), skipped {skipped} unlinked book(s).")

    _notify(1.0, f"Updated metadata & covers for {len(state['updated'])} item(s)")
    return state


def _fetch_indicator_catalogs(state, device_id, log):
    """Read each account's catalog for the In Nimbus column. An account that fails is left out."""
    catalogs = {}
    for snap in state.get("indicator_accounts") or []:
        cfg = snap["config"]
        owner = cfg.get("token_owner_id") or cfg["id"]

        def _on_tokens(provider, new_tokens, _owner=owner, _cfg=cfg):
            state["refreshed_tokens"][_owner] = dict(new_tokens)
            _cfg["oauth_tokens"] = dict(new_tokens)

        try:
            fs = build_cloud_fs(cfg, on_save_tokens=_on_tokens)
            catalogs[snap["id_key"]] = load_or_init_catalog(fs, device_id)
        except Exception as exc:
            log(f"Could not read the catalog for {snap['name']}: {exc}")
    return catalogs


def _pull_sync_worker(account_config, device_id, state, abort=None, log=None, notifications=None):
    """Background ThreadedJob worker to download merged progress & highlights from the default account."""
    def _log(msg):
        if log is not None:
            log(msg)

    def _notify(frac, msg):
        if notifications is not None:
            notifications.put((frac, msg))

    token_owner_id = account_config.get("token_owner_id") or account_config["id"]

    def _on_tokens(provider, new_tokens):
        state["refreshed_tokens"][token_owner_id] = dict(new_tokens)
        account_config["oauth_tokens"] = dict(new_tokens)

    _notify(0.1, f"Fetching Nimbus Cloud catalog ({account_config.get('name', 'Default')})…")
    _log(f"Fetching catalog and device sync shards from {account_config.get('name', 'Default')}…")
    if abort is not None and abort.is_set():
        return state
    fs = build_cloud_fs(account_config, on_save_tokens=_on_tokens)
    catalog, merged_prog, merged_ann = pull_merged_state(fs, device_id)
    state["catalog"] = catalog
    state["merged_prog"] = merged_prog
    state["merged_ann"] = merged_ann
    state["account_catalogs"] = _fetch_indicator_catalogs(state, device_id, _log)
    _notify(1.0, "Downloaded sync state from Nimbus Cloud")
    _log(f"Merged progress for {len(merged_prog)} book(s), annotations for {len(merged_ann)} book(s).")
    return state


class NimbusAction(InterfaceAction):
    name = "Nimbus Cloud"
    action_spec = (
        "Send to Nimbus Cloud",
        None,
        "Send selected books to Nimbus Cloud (click arrow for accounts, Sync & Settings)",
        None,
    )
    popup_type = QToolButton.ToolButtonPopupMode.MenuButtonPopup if hasattr(QToolButton, "ToolButtonPopupMode") else QToolButton.MenuButtonPopup
    action_type = "current"
    _available_update: Optional[Dict[str, Any]] = None

    def genesis(self):
        self._icon = QIcon()
        resources = self.load_resources(["images/icon.png"])
        if "images/icon.png" in resources:
            pixmap = QPixmap()
            pixmap.loadFromData(resources["images/icon.png"])
            self._icon = QIcon(pixmap)
            self.qaction.setIcon(self._icon)

        self.menu = QMenu(self.gui)
        self.qaction.setMenu(self.menu)
        self.qaction.triggered.connect(self._on_primary_action)
        self._connect_share_actions: List[Any] = []
        self._context_menu_actions: List[Any] = []
        self._rebuild_menus()

    def initialization_complete(self):
        self._rebuild_menus()
        self._start_background_update_check()
        self._apply_indicator_setting()

    def library_changed(self, db):
        self._apply_indicator_setting(db)

    def _indicator_on(self) -> bool:
        return bool(prefs.get("show_in_nimbus", True))

    def _apply_indicator_setting(self, db=None):
        """Create the In Nimbus column and cover emblem when on; remove the emblem when off."""
        ldb = db if db is not None else self.gui.current_db
        try:
            if self._indicator_on():
                icon_path = f"images/{ICON_FILE}"
                icon_data = self.load_resources([icon_path])[icon_path]
                set_emblem(ldb, ensure_column(ldb), True, icon_data)
            else:
                set_emblem(ldb, indicator_label(ldb.new_api), False)
            self._apply_emblem_style()
        except Exception:
            import traceback

            traceback.print_exc()

    def _apply_emblem_style(self):
        """Turn Calibre's cover emblems on for the indicator, or back off if we turned them on."""
        from calibre.gui2 import gprefs

        current = gprefs["emblem_style"]
        style, ours = emblem_style_for(current, self._indicator_on(), bool(prefs.get("turned_on_emblems")))
        prefs["turned_on_emblems"] = ours
        if style != current:
            gprefs["emblem_style"] = style
        grid = getattr(self.gui, "grid_view", None)
        if grid is not None:
            grid.refresh_settings()

    def _add_indicator_names(self, pairs):
        """Right after a send, add the account name to the In Nimbus column for each book."""
        if not self._indicator_on() or not pairs:
            return
        ldb = self.gui.current_db
        label = indicator_label(ldb.new_api)
        if not label or not column_ready(ldb, label):
            return
        name_by_key = {a.get("identifier_key") or "nimbus": a["name"] for a in get_accounts()}
        field = f"#{label}"
        db = ldb.new_api
        updates = {}
        for cid, id_key in pairs:
            name = name_by_key.get(id_key)
            if not name:
                continue
            current = list(db.field_for(field, cid) or [])
            if name not in current:
                updates[cid] = clean_names(current + [name])
        if updates:
            db.set_field(field, updates)

    def _sync_indicator(self, state):
        """During Sync: link books found in the cloud by Calibre UUID, then refresh the In Nimbus column."""
        if not self._indicator_on():
            return
        ldb = self.gui.current_db
        label = indicator_label(ldb.new_api)
        snapshots = state.get("indicator_accounts") or []
        if not label or not snapshots or not column_ready(ldb, label):
            return
        db = ldb.new_api
        catalogs = state.get("account_catalogs") or {}
        book_ids = list(db.all_book_ids())
        identifiers = {cid: dict(db.field_for("identifiers", cid) or {}) for cid in book_ids}

        stamps = {}
        for snap in snapshots:
            key = snap["id_key"]
            catalog = catalogs.get(key)
            if catalog is None:
                continue
            unlinked = [(cid, db.field_for("uuid", cid)) for cid in book_ids if not identifiers[cid].get(key)]
            for cid, bid in find_uuid_matches(catalog, unlinked).items():
                identifiers[cid][key] = bid
                stamps[cid] = identifiers[cid]
        if stamps:
            db.set_field("identifiers", stamps)

        accounts = [(s["id_key"], s["name"], catalogs.get(s["id_key"])) for s in snapshots]
        current = {cid: list(db.field_for(f"#{label}", cid) or []) for cid in book_ids}
        new = compute_indicator_values(accounts, identifiers, current)
        changes = only_changed(new, lambda cid: current[cid])
        if changes:
            db.set_field(f"#{label}", changes)

    def _start_background_update_check(self):
        if not prefs.get("auto_check_updates", True):
            return
        from . import NimbusCalibrePlugin

        # Dispatcher must be created on the GUI thread; calling it from the worker hops back here.
        deliver = Dispatcher(self._on_background_update_check, parent=self.gui)

        def _check():
            try:
                info = check_for_update(NimbusCalibrePlugin.version)
            except Exception:
                return  # Offline or rate limited: stay quiet, the menu item still works.
            deliver(info)

        threading.Thread(target=_check, name="NimbusUpdateCheck", daemon=True).start()

    def _on_background_update_check(self, info):
        if not info.get("has_update"):
            return
        self._available_update = info
        self._rebuild_menus()
        # Prompt once per version; after that the menu entry is the reminder.
        if prefs.get("notified_update_version") == info["latest"]:
            return
        prefs["notified_update_version"] = info["latest"]
        self._offer_update(info)

    def _on_primary_action(self):
        default_acc = get_default_account()
        if not default_acc or default_acc.get("provider") == "none":
            self.open_config()
            return
        self.push_selected_books([default_acc["id"]])

    def _populate_nimbus_menu(self, menu, include_sync: bool = True, include_manage: bool = True):
        accounts = get_accounts()
        default_acc = get_default_account()

        if not accounts or not default_acc:
            menu.addAction(self._icon, "Setup Nimbus Cloud account…", self.open_config)
            return

        menu.addAction(
            self._icon,
            f"Send to {default_acc['name']}",
            lambda checked=False, aid=default_acc["id"]: self.push_selected_books([aid]),
        )

        send_sub = QMenu("Send to account", menu)
        for acc in accounts:
            resolved = resolve_account_for_cloud(acc, accounts)
            pname = PROVIDER_LABELS.get(resolved.get("provider", "none"), resolved.get("provider", ""))
            star = " ★" if acc["id"] == default_acc["id"] else ""
            folder_hint = f" / {acc['remote_root']}" if acc.get("auth_source_id") else ""
            send_sub.addAction(
                f"{acc['name']} ({pname}{folder_hint}){star}",
                lambda checked=False, aid=acc["id"]: self.push_selected_books([aid]),
            )
        if len(accounts) >= 2:
            send_sub.addSeparator()
            send_sub.addAction("Select accounts…", self.push_to_selected_accounts)
        menu.addMenu(send_sub)

        menu.addAction(
            f"Update Metadata && Covers ({default_acc['name']})",
            lambda checked=False, aid=default_acc["id"]: self.update_metadata_selected_books([aid]),
        )
        if len(accounts) >= 2:
            upd_sub = QMenu("Update Metadata && Covers in account", menu)
            for acc in accounts:
                resolved = resolve_account_for_cloud(acc, accounts)
                pname = PROVIDER_LABELS.get(resolved.get("provider", "none"), resolved.get("provider", ""))
                star = " ★" if acc["id"] == default_acc["id"] else ""
                folder_hint = f" / {acc['remote_root']}" if acc.get("auth_source_id") else ""
                upd_sub.addAction(
                    f"{acc['name']} ({pname}{folder_hint}){star}",
                    lambda checked=False, aid=acc["id"]: self.update_metadata_selected_books([aid]),
                )
            upd_sub.addSeparator()
            upd_sub.addAction("Select accounts…", self.update_metadata_to_selected_accounts)
            menu.addMenu(upd_sub)

        if include_sync:
            menu.addAction(
                f"Sync Progress && Highlights ({default_acc['name']})",
                self.pull_from_cloud,
            )

        if include_manage:
            menu.addSeparator()
            menu.addAction("Manage Nimbus Cloud accounts…", self.open_config)
            update = self._available_update
            if update:
                menu.addAction(
                    f"Install Plugin Update {update['latest']}…",
                    lambda checked=False, info=update: self._offer_update(info),
                )
            else:
                menu.addAction("Check for Plugin Updates…", self.check_plugin_updates)

    def _sync_connect_share_menu(self):
        iactions = getattr(self.gui, "iactions", None) or {}
        cs_action = iactions.get("Connect Share")
        cs_menu = cs_action.qaction.menu() if cs_action and getattr(cs_action, "qaction", None) else None
        if cs_menu is None:
            return

        for ac in self._connect_share_actions:
            cs_menu.removeAction(ac)
        self._connect_share_actions = []

        if not prefs.get("integrate_connect_share", True):
            return

        before = set(cs_menu.actions())
        cs_menu.addSeparator()
        self._populate_nimbus_menu(cs_menu, include_sync=True, include_manage=True)
        self._connect_share_actions = [ac for ac in cs_menu.actions() if ac not in before]

    def _sync_context_menu(self):
        lv = getattr(self.gui, "library_view", None)
        ctx_menu = getattr(lv, "context_menu", None) if lv is not None else None
        if ctx_menu is None:
            return

        for ac in self._context_menu_actions:
            ctx_menu.removeAction(ac)
        self._context_menu_actions = []

        if not prefs.get("integrate_context_menu", True):
            return
        if self.qaction in ctx_menu.actions():
            return

        before = set(ctx_menu.actions())
        ctx_menu.addSeparator()
        sub = QMenu("Nimbus Cloud", ctx_menu)
        sub.setIcon(self._icon)
        self._populate_nimbus_menu(sub, include_sync=False, include_manage=False)
        ctx_menu.addMenu(sub)
        self._context_menu_actions = [ac for ac in ctx_menu.actions() if ac not in before]

    def _rebuild_menus(self):
        default_acc = get_default_account()
        if default_acc:
            self.qaction.setText(f"Send to Nimbus ({default_acc['name']})")
            self.qaction.setToolTip(
                f"Send selected books to {default_acc['name']} (click arrow for all accounts, Sync & Settings)"
            )
        else:
            self.qaction.setText("Send to Nimbus Cloud")
            self.qaction.setToolTip("Configure Nimbus Cloud accounts")

        self.menu.clear()
        self._populate_nimbus_menu(self.menu, include_sync=True, include_manage=True)
        self._sync_connect_share_menu()
        self._sync_context_menu()

    def _persist_refreshed_tokens(self, refreshed_tokens: Dict[str, Dict[str, Any]]):
        for account_id, tok in (refreshed_tokens or {}).items():
            update_account_tokens(account_id, tok)

    def _show_status(self, message: str):
        sb = getattr(self.gui, "status_bar", None)
        if sb is not None and hasattr(sb, "show_message"):
            sb.show_message(message, 5000)
        else:
            info_dialog(self.gui, "Nimbus Cloud", message, show=True)

    def _job_error_details(self, job) -> str:
        log = getattr(job, "log", None)
        return log.plain_text if log is not None and hasattr(log, "plain_text") else ""

    def open_config(self):
        db = self.gui.current_db.new_api
        cols = db.field_metadata.custom_field_metadata()
        dlg = NimbusConfigDialog(self.gui, cols)
        if dlg.exec():
            self._rebuild_menus()
            self._apply_indicator_setting()

    def push_to_selected_accounts(self):
        accounts = get_accounts()
        if not accounts:
            self.open_config()
            return
        default_acc = get_default_account()
        dlg = SelectAccountsDialog(self.gui, accounts, default_id=default_acc["id"] if default_acc else "")
        if not dlg.exec():
            return
        selected_ids = dlg.selected_account_ids()
        if not selected_ids:
            info_dialog(self.gui, "Nimbus Cloud", "Select at least one cloud account.", show=True)
            return
        self.push_selected_books(selected_ids)

    def push_selected_books(self, account_ids: Optional[List[str]] = None):
        all_accounts = get_accounts()
        target_accounts: List[Dict[str, Any]] = []
        if account_ids:
            for aid in account_ids:
                acc = get_account_by_id(aid)
                if acc:
                    resolved = resolve_account_for_cloud(acc, all_accounts)
                    if resolved.get("provider") != "none":
                        target_accounts.append(resolved)
        else:
            default_acc = get_default_account()
            if default_acc:
                resolved = resolve_account_for_cloud(default_acc, all_accounts)
                if resolved.get("provider") != "none":
                    target_accounts.append(resolved)

        if not target_accounts:
            self.open_config()
            return

        rows = self.gui.library_view.selectionModel().selectedRows()
        book_ids = [self.gui.library_view.model().id(r) for r in rows]
        if not book_ids:
            info_dialog(self.gui, "Nimbus Cloud", "Select one or more books first.", show=True)
            return

        db = self.gui.current_db.new_api
        tmpdir = tempfile.mkdtemp(prefix="nimbus_push_")
        tasks = []
        try:
            for cid in book_ids:
                mi = db.get_metadata(cid, get_cover=False)
                fmts = [f.lower() for f in (db.formats(cid) or [])]
                chosen_fmt = next((f for f in PREFERRED_FORMATS if f in fmts), fmts[0] if fmts else None)
                if not chosen_fmt:
                    continue
                dest = os.path.join(tmpdir, f"{cid}.{chosen_fmt}")
                db.copy_format_to(cid, chosen_fmt, dest)
                cover_bytes = db.cover(cid)
                identifiers = dict(mi.get_identifiers() or {})
                meta = {
                    "title": mi.title,
                    "authors": mi.authors,
                    "author_sort": getattr(mi, "author_sort", None),
                    "series": mi.series,
                    "series_index": mi.series_index,
                    "tags": mi.tags,
                    "language": mi.language,
                    "isbn": identifiers.get("isbn"),
                    "pubdate": str(getattr(mi, "pubdate", "") or ""),
                    "calibre_uuid": mi.uuid,
                    "format": chosen_fmt,
                    "_calibre_mi": mi,
                }
                tasks.append((cid, meta, dest, cover_bytes, identifiers))
        except Exception as e:
            shutil.rmtree(tmpdir, ignore_errors=True)
            error_dialog(self.gui, "Nimbus Cloud Error", str(e), show=True)
            return

        if not tasks:
            shutil.rmtree(tmpdir, ignore_errors=True)
            info_dialog(self.gui, "Nimbus Cloud", "Selected book(s) have no uploadable format.", show=True)
            return

        device_id = get_device_id()
        target_names = ", ".join(a["name"] for a in target_accounts)
        desc = f"Send {len(tasks)} book(s) to Nimbus ({target_names})"

        def _send(found):
            state = {"pushed": [], "refreshed_tokens": {}, **found}
            job = ThreadedJob(
                "nimbus_push_books",
                desc,
                _push_books_worker,
                (tasks, target_accounts, device_id, tmpdir, state),
                {},
                Dispatcher(lambda j, st=state: self._on_push_job_done(j, st), parent=self.gui),
                max_concurrent_count=1,
                killable=True,
            )
            self.gui.job_manager.run_threaded_job(job)
            self._show_status(f"{desc}…")

        self._check_edits(
            [(cid, meta, cover, ids) for cid, meta, _dest, cover, ids in tasks],
            target_accounts,
            _send,
            lambda: shutil.rmtree(tmpdir, ignore_errors=True),
        )

    def _check_edits(self, books, accounts, proceed, stop=lambda: None):
        """Look for newer changes made elsewhere, ask about them, then call proceed or stop."""
        state = {"refreshed_tokens": {}, "book_info": {}, "conflicts": []}
        job = ThreadedJob(
            "nimbus_check_edits",
            "Check Nimbus for newer changes",
            _check_edits_worker,
            (books, accounts, state),
            {},
            Dispatcher(lambda j: self._on_edits_checked(j, state, len(books) * len(accounts), proceed, stop), parent=self.gui),
            max_concurrent_count=1,
            killable=True,
        )
        self.gui.job_manager.run_threaded_job(job)

    def _on_edits_checked(self, job, state, total, proceed, stop):
        self._persist_refreshed_tokens(state["refreshed_tokens"])
        if not state.get("checked"):
            stop()
            if getattr(job, "failed", False) and not getattr(job, "killed", False):
                error_dialog(
                    self.gui,
                    "Nimbus Cloud Error",
                    str(getattr(job, "exception", None) or "Could not check Nimbus for newer changes"),
                    det_msg=self._job_error_details(job),
                    show=True,
                )
            return
        skip = set()
        if state["conflicts"]:
            answer = self._ask_about_edits(state["conflicts"])
            if answer == "cancel":
                stop()
                return
            if answer == "skip":
                skip = {(acc_id, cid) for acc_id, cid, _title in state["conflicts"]}
                if len(skip) >= total:
                    stop()
                    self._show_status("Nimbus Cloud: nothing was sent.")
                    return
        proceed({"book_info": state["book_info"], "skip": skip})

    def _ask_about_edits(self, conflicts) -> str:
        """Returns "replace", "skip" or "cancel"."""
        titles = sorted({cid: title for _acc, cid, title in conflicts}.values())
        role = getattr(QMessageBox, "ButtonRole", QMessageBox)
        box = QMessageBox(self.gui)
        box.setWindowTitle("Nimbus Cloud")
        if len(titles) == 1:
            box.setText(f"“{titles[0]}” has changes made in Nimbus or KOReader.")
        else:
            box.setText(f"{len(titles)} of these books have changes made in Nimbus or KOReader.")
            box.setDetailedText("\n".join(titles))
        box.setInformativeText("Replace them with Calibre's details and covers?")
        replace = box.addButton("Replace", role.AcceptRole)
        skip = box.addButton("Skip This Book" if len(titles) == 1 else "Skip Those Books", role.DestructiveRole)
        cancel = box.addButton("Cancel", role.RejectRole)
        box.setDefaultButton(cancel)
        box.setEscapeButton(cancel)
        box.exec()
        clicked = box.clickedButton()
        return "replace" if clicked == replace else "skip" if clicked == skip else "cancel"

    def _on_push_job_done(self, job, state):
        self._persist_refreshed_tokens(state.get("refreshed_tokens"))
        pushed = state.get("pushed") or []
        self._add_indicator_names([(cid, id_key) for cid, id_key, _bid, _tag in pushed])
        if pushed:
            db = self.gui.current_db.new_api
            id_updates: Dict[int, Dict[str, str]] = {}
            tag_additions: Dict[int, List[str]] = {}
            for cid, id_key, bid, acc_tag in pushed:
                if cid not in id_updates:
                    id_updates[cid] = dict(db.field_for("identifiers", cid) or {})
                id_updates[cid][id_key] = bid
                if acc_tag:
                    tag_additions.setdefault(cid, []).append(acc_tag)

            if id_updates:
                db.set_field("identifiers", id_updates)

            if tag_additions:
                tag_updates: Dict[int, List[str]] = {}
                for cid, new_tags in tag_additions.items():
                    existing = list(db.field_for("tags", cid) or [])
                    lower_set = {t.lower() for t in existing}
                    changed = False
                    for t in new_tags:
                        if t.lower() not in lower_set:
                            existing.append(t)
                            lower_set.add(t.lower())
                            changed = True
                    if changed:
                        tag_updates[cid] = existing
                if tag_updates:
                    db.set_field("tags", tag_updates)

        if getattr(job, "failed", False):
            error_dialog(
                self.gui,
                "Nimbus Cloud Error",
                str(getattr(job, "exception", "Upload failed")),
                det_msg=self._job_error_details(job),
                show=True,
            )
            return

        self._show_status(f"Nimbus Cloud: uploaded {len(pushed)} item(s).")

    def update_metadata_to_selected_accounts(self):
        accounts = get_accounts()
        if not accounts:
            self.open_config()
            return
        default_acc = get_default_account()
        dlg = SelectAccountsDialog(self.gui, accounts, default_id=default_acc["id"] if default_acc else "")
        if not dlg.exec():
            return
        selected_ids = dlg.selected_account_ids()
        if not selected_ids:
            info_dialog(self.gui, "Nimbus Cloud", "Select at least one cloud account.", show=True)
            return
        self.update_metadata_selected_books(selected_ids)

    def update_metadata_selected_books(self, account_ids: Optional[List[str]] = None):
        all_accounts = get_accounts()
        target_accounts: List[Dict[str, Any]] = []
        if account_ids:
            for aid in account_ids:
                acc = get_account_by_id(aid)
                if acc:
                    resolved = resolve_account_for_cloud(acc, all_accounts)
                    if resolved.get("provider") != "none":
                        target_accounts.append(resolved)
        else:
            default_acc = get_default_account()
            if default_acc:
                resolved = resolve_account_for_cloud(default_acc, all_accounts)
                if resolved.get("provider") != "none":
                    target_accounts.append(resolved)

        if not target_accounts:
            self.open_config()
            return

        rows = self.gui.library_view.selectionModel().selectedRows()
        book_ids = [self.gui.library_view.model().id(r) for r in rows]
        if not book_ids:
            info_dialog(self.gui, "Nimbus Cloud", "Select one or more books first.", show=True)
            return

        db = self.gui.current_db.new_api
        tasks = []
        for cid in book_ids:
            mi = db.get_metadata(cid, get_cover=False)
            cover_bytes = db.cover(cid)
            identifiers = dict(mi.get_identifiers() or {})
            meta = {
                "title": mi.title,
                "authors": mi.authors,
                "author_sort": getattr(mi, "author_sort", None),
                "series": mi.series,
                "series_index": mi.series_index,
                "tags": mi.tags,
                "language": mi.language,
                "isbn": identifiers.get("isbn"),
                "pubdate": str(getattr(mi, "pubdate", "") or ""),
                "calibre_uuid": mi.uuid,
                "_calibre_mi": mi,
            }
            tasks.append((cid, meta, cover_bytes, identifiers))

        device_id = get_device_id()
        target_names = ", ".join(a["name"] for a in target_accounts)
        desc = f"Update metadata & covers for {len(tasks)} book(s) in Nimbus ({target_names})"

        def _update(found):
            state = {"updated": [], "skipped": 0, "refreshed_tokens": {}, **found}
            job = ThreadedJob(
                "nimbus_update_metadata",
                desc,
                _update_metadata_worker,
                (tasks, target_accounts, device_id, state),
                {},
                Dispatcher(lambda j, st=state: self._on_update_metadata_done(j, st), parent=self.gui),
                max_concurrent_count=1,
                killable=True,
            )
            self.gui.job_manager.run_threaded_job(job)
            self._show_status(f"{desc}…")

        self._check_edits(tasks, target_accounts, _update)

    def _on_update_metadata_done(self, job, state):
        self._persist_refreshed_tokens(state.get("refreshed_tokens"))
        updated = state.get("updated") or []
        self._add_indicator_names([(cid, id_key) for cid, id_key, _bid, _tag in updated])
        skipped = int(state.get("skipped") or 0)
        if updated:
            db = self.gui.current_db.new_api
            id_updates: Dict[int, Dict[str, str]] = {}
            tag_additions: Dict[int, List[str]] = {}
            for cid, id_key, bid, acc_tag in updated:
                if cid not in id_updates:
                    id_updates[cid] = dict(db.field_for("identifiers", cid) or {})
                id_updates[cid][id_key] = bid
                if acc_tag:
                    tag_additions.setdefault(cid, []).append(acc_tag)
            if id_updates:
                db.set_field("identifiers", id_updates)
            if tag_additions:
                tag_updates: Dict[int, List[str]] = {}
                for cid, new_tags in tag_additions.items():
                    existing = list(db.field_for("tags", cid) or [])
                    lower_set = {t.lower() for t in existing}
                    changed = False
                    for t in new_tags:
                        if t.lower() not in lower_set:
                            existing.append(t)
                            lower_set.add(t.lower())
                            changed = True
                    if changed:
                        tag_updates[cid] = existing
                if tag_updates:
                    db.set_field("tags", tag_updates)

        if getattr(job, "failed", False):
            error_dialog(
                self.gui,
                "Nimbus Cloud Error",
                str(getattr(job, "exception", "Metadata update failed")),
                det_msg=self._job_error_details(job),
                show=True,
            )
            return

        if skipped > 0:
            self._show_status(
                f"Nimbus Cloud: updated metadata/covers for {len(updated)} item(s) ({skipped} unlinked skipped)."
            )
        else:
            self._show_status(f"Nimbus Cloud: updated metadata/covers for {len(updated)} item(s).")

    def check_plugin_updates(self):
        from . import NimbusCalibrePlugin

        try:
            info = check_for_update(NimbusCalibrePlugin.version)
        except Exception as e:
            error_dialog(self.gui, "Nimbus Cloud Update", f"Failed to check for updates:\n{e}", show=True)
            return

        if not info.get("has_update"):
            info_dialog(
                self.gui,
                "Nimbus Cloud Update",
                f"You are running the latest version ({info.get('current')}).",
                show=True,
            )
            return

        self._offer_update(info)

    def _offer_update(self, info):
        msg = (
            f"A new version of Nimbus Cloud is available!\n\n"
            f"Current: {info['current']}\n"
            f"Latest:  {info['latest']} ({info.get('tag', '')})\n\n"
            f"Download and install now?"
        )
        reply = QMessageBox.question(self.gui, "Nimbus Cloud Update", msg)
        yes_val = QMessageBox.StandardButton.Yes if hasattr(QMessageBox, "StandardButton") else QMessageBox.Yes
        if reply != yes_val:
            return

        try:
            download_and_install_update(info["download_url"])
        except Exception as e:
            error_dialog(self.gui, "Nimbus Cloud Update", f"Failed to install update:\n{e}", show=True)
            return

        self._available_update = None
        self._rebuild_menus()
        info_dialog(
            self.gui,
            "Nimbus Cloud Update",
            f"Installed Nimbus Cloud {info['latest']}. Please restart Calibre to apply the update.",
            show=True,
        )

    def pull_from_cloud(self):
        all_accounts = get_accounts()
        default_acc = get_default_account()
        if not default_acc:
            self.open_config()
            return
        resolved_default = resolve_account_for_cloud(default_acc, all_accounts)
        if resolved_default.get("provider") == "none":
            self.open_config()
            return

        id_key = default_acc.get("identifier_key") or "nimbus"
        db = self.gui.current_db.new_api
        linked_books = []
        for cid in db.all_book_ids():
            identifiers = db.field_for("identifiers", cid) or {}
            bid = identifiers.get(id_key)
            if bid:
                linked_books.append((cid, bid))

        indicator_snapshots = []
        if self._indicator_on():
            for a in all_accounts:
                cfg = resolve_account_for_cloud(a, all_accounts)
                if cfg.get("provider") == "none":
                    continue
                indicator_snapshots.append(
                    {"id_key": a.get("identifier_key") or "nimbus", "name": a["name"], "config": copy.deepcopy(cfg)}
                )

        if not linked_books and not indicator_snapshots:
            info_dialog(
                self.gui,
                "Nimbus Cloud",
                f"No books in this library are linked to {default_acc['name']} ({id_key}) yet. Send books first.",
                show=True,
            )
            return

        state = {
            "refreshed_tokens": {},
            "merged_prog": {},
            "merged_ann": {},
            "linked_books": linked_books,
            "indicator_accounts": indicator_snapshots,
        }
        acc_snapshot = copy.deepcopy(resolved_default)
        device_id = get_device_id()

        job = ThreadedJob(
            "nimbus_pull_sync",
            f"Sync progress & highlights from {default_acc['name']}",
            _pull_sync_worker,
            (acc_snapshot, device_id, state),
            {},
            Dispatcher(lambda j, st=state: self._on_pull_job_done(j, st), parent=self.gui),
            max_concurrent_count=1,
            killable=True,
        )
        self.gui.job_manager.run_threaded_job(job)
        self._show_status(f"Syncing progress & highlights from {default_acc['name']}…")

    def _on_pull_job_done(self, job, state):
        self._persist_refreshed_tokens(state.get("refreshed_tokens"))
        if getattr(job, "failed", False):
            error_dialog(
                self.gui,
                "Nimbus Cloud Error",
                str(getattr(job, "exception", "Sync failed")),
                det_msg=self._job_error_details(job),
                show=True,
            )
            return

        db = self.gui.current_db.new_api
        merged_prog = state.get("merged_prog") or {}
        merged_ann = state.get("merged_ann") or {}
        linked_books = state.get("linked_books") or []

        pct_updates = {}
        status_updates = {}
        date_updates = {}
        rating_updates = {}
        hl_updates = {}
        updated = 0

        for cid, bid in linked_books:
            prog = merged_prog.get(bid)
            ann_entry = merged_ann.get(bid)
            if prog:
                if prefs.get("col_percent"):
                    pct_updates[cid] = round(float(prog.get("percent", 0)) * 100.0, 2)
                if prefs.get("col_status") and prog.get("status"):
                    status_updates[cid] = prog["status"]
                if prefs.get("col_last_read") and prog.get("updated_at"):
                    date_updates[cid] = datetime.datetime.fromtimestamp(int(prog["updated_at"]), tz=datetime.timezone.utc)
                if prefs.get("col_rating") and prog.get("rating") is not None:
                    rating_updates[cid] = int(prog["rating"]) * 2
                updated += 1
            if ann_entry and prefs.get("col_highlights"):
                active = ann_entry.get("active") or []
                if active:
                    hl_updates[cid] = format_highlights_html(active)

        skipped = write_columns(
            db,
            prefs,
            {
                "col_percent": pct_updates,
                "col_status": status_updates,
                "col_last_read": date_updates,
                "col_rating": rating_updates,
                "col_highlights": hl_updates,
            },
        )

        self._sync_indicator(state)
        message = f"Nimbus Cloud: synced reading progress & highlights for {updated} book(s)."
        if skipped:
            message += " Skipped columns that could not be updated: " + ", ".join(skipped) + "."
        self._show_status(message)
