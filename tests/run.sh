#!/bin/sh
# The full test suite. CI runs exactly this, and a release is only published when it passes on macOS and Linux.
#   tests/run.sh            everything for this platform
# macOS builds the app first. Linux needs the GTK/WebKitGTK bindings; without a display it uses xvfb-run.
set -eu
cd "$(dirname "$0")/.."
OS=$(uname -s)
W=$(mktemp -d)
step() { printf '\n== %s\n' "$*"; }
die() { printf 'FAILED: %s\n' "$*" >&2; exit 1; }

step "Static checks"
for f in Resources/app.js Resources/convert.js tests/editor_test.js tests/render_test.js; do
  if command -v node >/dev/null 2>&1; then node --check "$f"; fi
done
python3 -m py_compile linux/mdview.py
sh -n install.sh && sh -n packaging/linux.sh && sh -n tests/update_test.sh && sh -n scripts/release.sh
if command -v shellcheck >/dev/null 2>&1; then shellcheck -S warning install.sh packaging/linux.sh tests/run.sh tests/update_test.sh scripts/release.sh; fi
grep -q "^## $(tr -d '[:space:]' < VERSION)\$" CHANGELOG.md || die "CHANGELOG.md has no section for version $(cat VERSION)"

if [ "$OS" = Darwin ]; then
  step "Build"
  ./build.sh
  mdv() { build/MDView.app/Contents/MacOS/MDView "$@"; }
else
  if [ -z "${DISPLAY:-}" ] && [ -z "${MDVIEW_IN_XVFB:-}" ]; then
    command -v xvfb-run >/dev/null 2>&1 || die "no display and no xvfb-run"
    MDVIEW_IN_XVFB=1 exec xvfb-run -a -s "-screen 0 1300x2400x24" sh "$0" "$@"
  fi
  mdv() { python3 linux/mdview.py "$@"; }
fi

vault() {   # a fresh copy of samples/ to work in; prints its path
  d="$W/$1"; mkdir -p "$d"; cp samples/*.md "$d/"; cp -R samples/img "$d/"; : > "$d/.mdview-root"; echo "$d"
}
page_test() {   # $1 = name, $2 = script, $3 = marker
  d=$(vault "$1")
  MDVIEW_SNAPSHOT_DELAY=${MDVIEW_TEST_DELAY:-7} MDVIEW_SNAPSHOT_JS="$(cat "$2")" mdv --snapshot "$d/out.png" "$d/Sample.md" > "$d/log.txt" 2>&1 || true
  grep -o "$3 .*" "$d/log.txt" | head -5
  grep -q "$3 PASS" "$d/log.txt" || { tail -20 "$d/log.txt"; die "$1"; }
}

step "Rendering, safety and vault checks"
page_test render tests/render_test.js RENDER-TEST

step "Editor checks"
page_test editor tests/editor_test.js EDITOR-TEST
grep -q 'SAVED-BY-TEST' "$W/editor/Sample.md" || die "the editor test did not save to disk"
ls "$W"/editor/Sample-*.png >/dev/null 2>&1 || die "the pasted image was not stored"

step "Dialogs, saving, encoding, history, navigation"
mdv --self-test "$W/self" > "$W/self.txt" 2>&1 || true
grep -E '^(ok|FAIL|SELF-TEST)' "$W/self.txt"
grep -q 'SELF-TEST PASS' "$W/self.txt" || { tail -20 "$W/self.txt"; die "self-test"; }

step "Exports"
d=$(vault export)
MDVIEW_SNAPSHOT_DELAY=5 mdv --snapshot "$d/out.html" "$d/Sample.md" | tail -1
MDVIEW_SNAPSHOT_DELAY=5 mdv --snapshot "$d/out.pdf" "$d/Sample.md" | tail -1
MDVIEW_SNAPSHOT_DELAY=5 mdv --snapshot "$d/out.docx" "$d/Sample.md" | tail -1
grep -q 'class="footnotes"' "$d/out.html" && grep -q 'katex' "$d/out.html" || die "html export is missing content"
[ "$(wc -c < "$d/out.pdf")" -gt 20000 ] && head -c 5 "$d/out.pdf" | grep -q '%PDF' || die "pdf export"
python3 - "$d/out.docx" <<'PY' || die "docx export"
import sys, zipfile, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for part in ('[Content_Types].xml', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels'):
    xml.dom.minidom.parseString(z.read(part))
doc = z.read('word/document.xml').decode()
for needle in ('MDView feature tour', 'Heading2', 'w:tbl', 'w:numPr', 'w:hyperlink'):
    assert needle in doc, needle
print('docx ok:', len(z.namelist()), 'parts')
PY

step "Large document"
python3 tests/make_large.py "$W/large.md" 400
MDVIEW_SNAPSHOT_DELAY=20 mdv --snapshot "$W/large.html" "$W/large.md" > "$W/large.txt" 2>&1 || true
cat "$W/large.txt" | grep -E 'rendered|written'
grep -q 'html written' "$W/large.txt" || die "large document"

step "Self-update"
sh tests/update_test.sh

if [ "$OS" = Linux ]; then
  step "Packaging and installer"
  sh packaging/linux.sh
  test -s dist/mdview-linux.tar.gz
  if command -v dpkg-deb >/dev/null 2>&1; then test -s dist/mdview.deb; fi
  MDVIEW_PREFIX="$W/prefix" HOME="$W/home" sh install.sh --no-default >/dev/null 2>&1 && test -f "$W/prefix/share/mdview/VERSION" || die "installer"
fi

printf '\nALL TESTS PASSED (%s)\n' "$OS"
