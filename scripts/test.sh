#!/usr/bin/env bash
# Runs every self-check that does not need a GNOME Shell. Build first with scripts/build.sh.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

gjs -m dist/tests/core.test.js
gjs -m dist/tests/recorder.test.js

# gettext ignores LANGUAGE under the C locales, and minimal containers have no other one
LOCALES="$(mktemp -d)"
trap 'rm -r -- "$LOCALES"' EXIT
localedef -i en_US -f UTF-8 "$LOCALES/en_US.UTF-8"
LOCPATH="$LOCALES" LC_ALL=en_US.UTF-8 gjs -m dist/tests/i18n.test.js "$PWD/dist"
./scripts/update-po.sh --check
