#!/bin/sh
# Update test: an old copy of the app is pointed at a fake release feed (local files) that offers the current build.
# It must download it, check it against SHA256SUMS, and replace itself when it quits. With a wrong checksum it must
# leave itself alone.   Usage: tests/update_test.sh   (macOS needs ./build.sh first; Linux needs a display or xvfb-run)
set -eu
cd "$(dirname "$0")/.."
VERSION=$(tr -d '[:space:]' < VERSION)
T=$(mktemp -d)
OLD=0.0.1
note() { printf '%s\n' "$*"; }
feed() {   # $1 = asset name, $2 = "good" or "bad"
  sum=$(cd "$T/release" && { shasum -a 256 "$1" 2>/dev/null || sha256sum "$1"; } | cut -d' ' -f1)
  [ "$2" = good ] || sum=0000000000000000000000000000000000000000000000000000000000000000
  printf '%s  %s\n' "$sum" "$1" > "$T/release/SHA256SUMS"
  printf '{"tag_name":"v%s","assets":[{"name":"%s","browser_download_url":"file://%s/release/%s"},{"name":"SHA256SUMS","browser_download_url":"file://%s/release/SHA256SUMS"}]}\n' \
    "$VERSION" "$1" "$T" "$1" "$T" > "$T/release/latest.json"
}
mkdir -p "$T/release" "$T/docs"
printf '# update test\n' > "$T/docs/note.md"
export MDVIEW_UPDATE_FEED="file://$T/release/latest.json" MDVIEW_UPDATE_TEST=1

case "$(uname -s)" in
Darwin)
  APP="$T/installed/MDView.app"
  installed() { /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist"; }
  old_copy() {
    rm -rf "$T/installed"; mkdir -p "$T/installed"
    ditto build/MDView.app "$APP"
    /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $OLD" "$APP/Contents/Info.plist"
    codesign --force --deep --sign - "$APP" >/dev/null 2>&1
  }
  run_old() { "$APP/Contents/MacOS/MDView" "$T/docs/note.md" || true; }
  settle() { i=0; while [ $i -lt 100 ] && { [ -e "$APP.previous" ] || [ "$(installed 2>/dev/null)" != "$1" ]; }; do sleep 0.2; i=$((i + 1)); done; }
  ditto -c -k --keepParent build/MDView.app "$T/release/MDView-macos.zip"
  ASSET=MDView-macos.zip
  ;;
Linux)
  LIB="$T/installed/share/mdview"
  export XDG_CONFIG_HOME="$T/config" XDG_DATA_HOME="$T/data"
  installed() { tr -d '[:space:]' < "$LIB/VERSION"; }
  old_copy() {
    rm -rf "$T/installed"; mkdir -p "$LIB"
    cp -R Resources linux "$LIB/"; echo "$OLD" > "$LIB/VERSION"
    echo '/* old */' >> "$LIB/Resources/app.js"
  }
  run_old() { python3 "$LIB/linux/mdview.py" "$T/docs/note.md" || true; }
  settle() { :; }
  mkdir -p "$T/pack/mdview-$VERSION"
  cp -R Resources linux VERSION "$T/pack/mdview-$VERSION/"
  tar -czf "$T/release/mdview-linux.tar.gz" -C "$T/pack" "mdview-$VERSION"
  ASSET=mdview-linux.tar.gz
  ;;
*) echo "unsupported platform" >&2; exit 2 ;;
esac

fail=0
old_copy; feed "$ASSET" bad
run_old; sleep 1
if [ "$(installed)" = "$OLD" ]; then note "ok   a download that fails its checksum is not installed"; else note "FAIL a bad download was installed"; fail=1; fi

old_copy; feed "$ASSET" good
run_old; settle "$VERSION"
if [ "$(installed)" = "$VERSION" ]; then note "ok   the new version replaces the old one on quit ($OLD -> $VERSION)"; else note "FAIL still at $(installed), expected $VERSION"; fail=1; fi
case "$(uname -s)" in
  Darwin) if codesign --verify --deep "$APP" 2>/dev/null && "$APP/Contents/MacOS/MDView" --help >/dev/null; then note "ok   the updated app is intact and runs"; else note "FAIL the updated app is broken"; fail=1; fi ;;
  Linux)  if ! grep -q '/\* old \*/' "$LIB/Resources/app.js" && python3 "$LIB/linux/mdview.py" --help >/dev/null; then note "ok   the updated install is intact and runs"; else note "FAIL the updated install is broken"; fail=1; fi ;;
esac
[ "$fail" = 0 ] && note "UPDATE-TEST PASS" || { note "UPDATE-TEST FAIL"; exit 1; }
