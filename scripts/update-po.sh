#!/usr/bin/env bash
# Extracts the translatable strings into po/soleracapture.pot and merges them into every po/*.po.
# With --check nothing is written: it fails if any string in the code lacks a translation.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

POT=po/soleracapture.pot
CHECK=0
if [[ "${1:-}" == "--check" ]]; then
  CHECK=1
  POT="$(mktemp --suffix=.pot)"
  trap 'rm -f "$POT"' EXIT
fi

find src -name '*.ts' | LC_ALL=C sort | xgettext --files-from=- --language=JavaScript --from-code=UTF-8 \
  --keyword=_ --keyword=N_ --no-wrap --add-location=file \
  --package-name=soleracapture --copyright-holder='Solera Linux' \
  --output="$POT"

if [[ "$CHECK" -eq 1 ]]; then
  while read -r lang; do
    msgcmp "po/$lang.po" "$POT"
  done < po/LINGUAS
  echo "All strings are translated"
  exit 0
fi

# Drop the timestamp so the template only changes when the strings do
sed -i '/^"POT-Creation-Date:/d' "$POT"
while read -r lang; do
  msgmerge --quiet --update --backup=none --no-wrap --no-fuzzy-matching "po/$lang.po" "$POT"
done < po/LINGUAS
