#!/usr/bin/env bash
# Runs every self-check that does not need a GNOME Shell. Build first with scripts/build.sh.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

LOCALES="$(mktemp -d)"
STAGE="$(mktemp -d)"
trap 'rm -r -- "$LOCALES" "$STAGE"' EXIT

# Isolate from any older SoleraCapture schema installed on the host
GSETTINGS_BACKEND=memory \
  GSETTINGS_SCHEMA_DIR="$PWD/dist/soleracapture@soleralinux.org/schemas" \
  XDG_DATA_HOME="$STAGE/xdg-data" \
  gjs -m dist/tests/core.test.js
gjs -m dist/tests/recorder.test.js

# gettext ignores LANGUAGE under the C locales, and minimal containers have no other one
localedef -i en_US -f UTF-8 "$LOCALES/en_US.UTF-8"
LOCPATH="$LOCALES" LC_ALL=en_US.UTF-8 gjs -m dist/tests/i18n.test.js "$PWD/dist"
./scripts/update-po.sh --check

# Shortcuts are off in the extensions.gnome.org and neutral distro packages, and on in the Solera one
EXT=soleracapture@soleralinux.org
./scripts/build.sh --no-typecheck --destdir "$STAGE/solera" > /dev/null 2>&1
./scripts/build.sh --no-typecheck --no-solera-defaults --destdir "$STAGE/neutral" > /dev/null 2>&1
region_shortcut() {
  GSETTINGS_BACKEND=memory gsettings --schemadir "$1/schemas" \
    get org.gnome.shell.extensions.soleracapture shortcut-region
}
[[ "$(region_shortcut "dist/$EXT")" == "@as []" ]]
[[ "$(region_shortcut "$STAGE/solera/usr/share/gnome-shell/extensions/$EXT")" == "['Print']" ]]
glib-compile-schemas "$STAGE/solera/usr/share/glib-2.0/schemas"
[[ "$(region_shortcut "$STAGE/solera/usr/share/glib-2.0")" == "['Print']" ]]
[[ "$(region_shortcut "$STAGE/neutral/usr/share/gnome-shell/extensions/$EXT")" == "@as []" ]]
glib-compile-schemas "$STAGE/neutral/usr/share/glib-2.0/schemas"
[[ "$(region_shortcut "$STAGE/neutral/usr/share/glib-2.0")" == "@as []" ]]
echo "Default shortcuts are right in all packages"
