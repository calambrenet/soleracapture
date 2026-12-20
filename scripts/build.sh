#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_UUID="soleracapture@soleralinux.org"
DIST_EXT="$ROOT/dist/$EXT_UUID"
DIST_BIN="$ROOT/dist/bin"
DIST_TESTS="$ROOT/dist/tests"

ESBUILD="${ESBUILD:-$(command -v esbuild || echo /home/linuxbrew/.linuxbrew/bin/esbuild)}"
TSC="${TSC:-$(command -v tsc || echo /home/linuxbrew/.linuxbrew/bin/tsc)}"

NO_TYPECHECK=0
DO_INSTALL=0
SOLERA_DEFAULTS=1
DESTDIR=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-typecheck) NO_TYPECHECK=1; shift ;;
    --install) DO_INSTALL=1; shift ;;
    --no-solera-defaults) SOLERA_DEFAULTS=0; shift ;;
    --destdir) DESTDIR="${2:?--destdir requires a path}"; shift 2 ;;
    *) echo "Unknown flag: $1" >&2; exit 1 ;;
  esac
done

if [[ "$NO_TYPECHECK" -eq 0 ]]; then
  "$TSC" -p "$ROOT/tsconfig.json"
fi

rm -rf "$DIST_EXT" "$DIST_BIN" "$DIST_TESTS"
mkdir -p "$DIST_EXT/schemas" "$DIST_BIN" "$DIST_TESTS"

COMMON_FLAGS=(
  --bundle
  --format=esm
  --platform=neutral
  --target=es2022
  --external:gi://*
  --external:resource://*
  --external:cairo
  --external:system
  --external:gettext
)

"$ESBUILD" "$ROOT/src/extension/extension.ts" "${COMMON_FLAGS[@]}" --outfile="$DIST_EXT/extension.js"
"$ESBUILD" "$ROOT/src/extension/prefs.ts" "${COMMON_FLAGS[@]}" --outfile="$DIST_EXT/prefs.js"
"$ESBUILD" "$ROOT/src/cli/soleracapture-shot.ts" "${COMMON_FLAGS[@]}" \
  --banner:js='#!/usr/bin/env -S gjs -m' \
  --outfile="$DIST_BIN/soleracapture-shot"
"$ESBUILD" "$ROOT/src/cli/soleracapture-ocr.ts" "${COMMON_FLAGS[@]}" \
  --banner:js='#!/usr/bin/env -S gjs -m' \
  --outfile="$DIST_BIN/soleracapture-ocr"
"$ESBUILD" "$ROOT/src/cli/soleracapture-record.ts" "${COMMON_FLAGS[@]}" \
  --banner:js='#!/usr/bin/env -S gjs -m' \
  --outfile="$DIST_BIN/soleracapture-record"
"$ESBUILD" "$ROOT/src/ui/main.ts" "${COMMON_FLAGS[@]}" \
  --banner:js='#!/usr/bin/env -S gjs -m' \
  --outfile="$DIST_BIN/soleracapture-ui"
chmod +x "$DIST_BIN/soleracapture-shot" "$DIST_BIN/soleracapture-ocr" "$DIST_BIN/soleracapture-record" "$DIST_BIN/soleracapture-ui"

for test in core recorder i18n; do
  "$ESBUILD" "$ROOT/tests/$test.test.ts" "${COMMON_FLAGS[@]}" --outfile="$DIST_TESTS/$test.test.js"
done
"$ESBUILD" "$ROOT/tests/shell/shell.test.ts" "${COMMON_FLAGS[@]}" --outfile="$DIST_TESTS/shell.test.js"

cp "$ROOT/src/extension/metadata.json" "$DIST_EXT/metadata.json"
cp "$ROOT/src/extension/stylesheet.css" "$DIST_EXT/stylesheet.css"
cp "$ROOT/data/schemas/org.gnome.shell.extensions.soleracapture.gschema.xml" "$DIST_EXT/schemas/"
glib-compile-schemas "$DIST_EXT/schemas/"
while read -r lang; do
  mkdir -p "$DIST_EXT/locale/$lang/LC_MESSAGES"
  msgfmt --check-format --output-file="$DIST_EXT/locale/$lang/LC_MESSAGES/soleracapture.mo" "$ROOT/po/$lang.po"
done < "$ROOT/po/LINGUAS"

echo "Built SoleraCapture -> $ROOT/dist"

# Solera Linux keeps its own defaults; dist/ holds the extensions.gnome.org ones
apply_solera_defaults() {
  cp "$ROOT/data/schemas/solera.gschema.override" "$1/"
  glib-compile-schemas "$1/"
}

if [[ "$DO_INSTALL" -eq 1 ]]; then
  TARGET_EXT="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
  TARGET_BIN="$HOME/.local/bin"
  rm -rf "$TARGET_EXT"
  mkdir -p "$TARGET_EXT" "$TARGET_BIN"
  cp -r "$DIST_EXT/." "$TARGET_EXT/"
  apply_solera_defaults "$TARGET_EXT/schemas"
  install -m 0755 "$DIST_BIN/soleracapture-shot" "$TARGET_BIN/soleracapture-shot"
  install -m 0755 "$DIST_BIN/soleracapture-ocr" "$TARGET_BIN/soleracapture-ocr"
  install -m 0755 "$DIST_BIN/soleracapture-record" "$TARGET_BIN/soleracapture-record"
  install -m 0755 "$DIST_BIN/soleracapture-ui" "$TARGET_BIN/soleracapture-ui"
  echo "Installed extension -> $TARGET_EXT"
  echo "Installed CLI/UI    -> $TARGET_BIN/soleracapture-{shot,ocr,record,ui}"
fi

if [[ -n "$DESTDIR" ]]; then
  SYS_EXT="$DESTDIR/usr/share/gnome-shell/extensions/$EXT_UUID"
  SYS_BIN="$DESTDIR/usr/bin"
  SYS_SCHEMAS="$DESTDIR/usr/share/glib-2.0/schemas"
  SYS_APPS="$DESTDIR/usr/share/applications"
  mkdir -p "$SYS_EXT" "$SYS_BIN" "$SYS_SCHEMAS" "$SYS_APPS"
  cp -r "$DIST_EXT/." "$SYS_EXT/"
  if [[ "$SOLERA_DEFAULTS" -eq 1 ]]; then
    apply_solera_defaults "$SYS_EXT/schemas"
  fi
  install -m 0755 "$DIST_BIN/soleracapture-shot" "$SYS_BIN/soleracapture-shot"
  install -m 0755 "$DIST_BIN/soleracapture-ocr" "$SYS_BIN/soleracapture-ocr"
  install -m 0755 "$DIST_BIN/soleracapture-record" "$SYS_BIN/soleracapture-record"
  install -m 0755 "$DIST_BIN/soleracapture-ui" "$SYS_BIN/soleracapture-ui"
  install -m 0644 "$ROOT/data/schemas/org.gnome.shell.extensions.soleracapture.gschema.xml" "$SYS_SCHEMAS/"
  if [[ "$SOLERA_DEFAULTS" -eq 1 ]]; then
    install -m 0644 "$ROOT/data/schemas/solera.gschema.override" "$SYS_SCHEMAS/20_soleracapture.gschema.override"
  fi
  install -m 0644 "$ROOT/data/applications/org.soleralinux.Capture.desktop" "$SYS_APPS/"
  echo "Staged system package -> $DESTDIR"
fi
