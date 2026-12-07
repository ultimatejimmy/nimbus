#!/usr/bin/env bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KOREADER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Under WSL, reading the Windows drive (/mnt/...) makes the suite about 40 times slower, so the
# tests run on a copy in WSL's own file system. NIMBUS_TESTS_IN_PLACE=1 runs them where they are.
if [[ "$KOREADER_DIR" == /mnt/* && -z "${NIMBUS_TESTS_IN_PLACE:-}" ]]; then
    REPO_DIR="$(cd "$KOREADER_DIR/.." && pwd)"
    WORK_DIR="${TMPDIR:-/tmp}/nimbus-tests-$(id -u)"
    mkdir -p "$WORK_DIR/koreader" "$WORK_DIR/spec"
    if command -v rsync >/dev/null 2>&1; then
        rsync -a --delete --exclude "tests/tmp/" "$KOREADER_DIR/" "$WORK_DIR/koreader/"
        rsync -a --delete "$REPO_DIR/spec/" "$WORK_DIR/spec/"
    else
        rm -rf "$WORK_DIR/koreader" "$WORK_DIR/spec"
        mkdir -p "$WORK_DIR"
        (cd "$REPO_DIR" && tar --exclude=koreader/tests/tmp -cf - koreader spec) | tar -xf - -C "$WORK_DIR"
    fi
    KOREADER_DIR="$WORK_DIR/koreader"
    SCRIPT_DIR="$KOREADER_DIR/tests"
fi
cd "$KOREADER_DIR"

LUAJIT_BIN=""
for c in "${KOREADER_APP_DIR:-}/luajit" "/usr/lib/koreader/luajit" "/home/jimmy/squashfs-root/usr/lib/koreader/luajit" "$(which luajit 2>/dev/null || true)"; do
    if [ -x "$c" ]; then
        LUAJIT_BIN="$c"
        break
    fi
done

if [ -z "$LUAJIT_BIN" ]; then
    echo "Error: LuaJIT binary not found." >&2
    exit 1
fi

exec "$LUAJIT_BIN" "$SCRIPT_DIR/spec_runner.lua" "$@"
