#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_UUID="soleracapture@soleralinux.org"
DIST_EXT="$ROOT/dist/$EXT_UUID"
DIST_BIN="$ROOT/dist/bin"
DIST_TESTS="$ROOT/dist/tests"

ESBUILD="${ESBUILD:-$(command -v esbuild || echo /home/linuxbrew/.linuxbrew/bin/esbuild)}"
TSC="${TSC:-$(command -v tsc || echo /home/linuxbrew/.linuxbrew/bin/tsc)}"

if [[ "${1:-}" != "--no-typecheck" ]]; then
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

"$ESBUILD" "$ROOT/tests/core.test.ts" "${COMMON_FLAGS[@]}" --outfile="$DIST_TESTS/core.test.js"

cp "$ROOT/src/extension/metadata.json" "$DIST_EXT/metadata.json"
cp "$ROOT/src/extension/stylesheet.css" "$DIST_EXT/stylesheet.css"
cp "$ROOT/data/schemas/org.gnome.shell.extensions.soleracapture.gschema.xml" "$DIST_EXT/schemas/"
glib-compile-schemas "$DIST_EXT/schemas/"

echo "Built SoleraCapture -> $ROOT/dist"

if [[ "${1:-}" == "--install" || "${2:-}" == "--install" ]]; then
  TARGET_EXT="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
  TARGET_BIN="$HOME/.local/bin"
  rm -rf "$TARGET_EXT"
  mkdir -p "$TARGET_EXT" "$TARGET_BIN"
  cp -r "$DIST_EXT/." "$TARGET_EXT/"
  install -m 0755 "$DIST_BIN/soleracapture-shot" "$TARGET_BIN/soleracapture-shot"
  install -m 0755 "$DIST_BIN/soleracapture-ocr" "$TARGET_BIN/soleracapture-ocr"
  install -m 0755 "$DIST_BIN/soleracapture-record" "$TARGET_BIN/soleracapture-record"
  install -m 0755 "$DIST_BIN/soleracapture-ui" "$TARGET_BIN/soleracapture-ui"
  echo "Installed extension -> $TARGET_EXT"
  echo "Installed CLI/UI    -> $TARGET_BIN/soleracapture-{shot,ocr,record,ui}"
fi
