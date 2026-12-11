#!/usr/bin/env bash
# Runs the built extension and UI inside a headless GNOME Shell with its own home, D-Bus
# buses and PipeWire, so nothing touches the current session. Build first with scripts/build.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/sc-shell.XXXXXX")"
EXTENSIONS="$WORK/data/gnome-shell/extensions"
mkdir -p "$WORK"/{home/.local/bin,home/Videos,config/glib-2.0/settings,cache,state} "$EXTENSIONS"
mkdir -m 0700 "$WORK/runtime"
cp -r "$ROOT/dist/soleracapture@soleralinux.org" "$EXTENSIONS/"
cp -r "$ROOT/tests/shell/helper-extension" "$EXTENSIONS/soleracapture-test@soleralinux.org"
cp "$ROOT"/dist/bin/* "$WORK/home/.local/bin/"
cat > "$WORK/config/glib-2.0/settings/keyfile" <<'KEYS'
[org/gnome/shell]
enabled-extensions=['soleracapture@soleralinux.org', 'soleracapture-test@soleralinux.org']
disable-user-extensions=false
welcome-dialog-last-shown-version='99'
KEYS

status=0
env -u DISPLAY -u WAYLAND_DISPLAY -u PIPEWIRE_REMOTE -u XDG_SESSION_ID \
  HOME="$WORK/home" XDG_RUNTIME_DIR="$WORK/runtime" XDG_CONFIG_HOME="$WORK/config" \
  XDG_DATA_HOME="$WORK/data" XDG_CACHE_HOME="$WORK/cache" XDG_STATE_HOME="$WORK/state" \
  GSETTINGS_BACKEND=keyfile LC_ALL=C.UTF-8 GTK_A11Y=none \
  timeout --kill-after=10 180 dbus-run-session -- \
  bash "$ROOT/tests/shell/session.sh" "$ROOT" "$WORK" || status=$?

if [[ "$status" -eq 0 ]]; then
  # Services activated on the private bus may still be writing their last files
  rm -r -- "$WORK" 2>/dev/null || { sleep 1; rm -r -- "$WORK"; }
else
  echo "FAILED ($status). Logs kept in $WORK" >&2
  tail -n 40 "$WORK/shell.log" >&2 || true
fi
exit "$status"
