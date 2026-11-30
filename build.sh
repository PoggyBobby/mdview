#!/bin/zsh
# Build MDView.app (with its Quick Look extension).   Usage: ./build.sh [--install] [--default]
#   --install   copy to /Applications and register the app and extension
#   --default   same, then make MDView the default app for Markdown files
# ARCH=arm64|x86_64|universal picks the architecture (default: this machine's).
set -euo pipefail
cd "$(dirname "$0")"

ARCH=${ARCH:-$(uname -m)}
VERSION=$(tr -d '[:space:]' < VERSION)
APP=build/MDView.app
APPEX=$APP/Contents/PlugIns/MDViewQuickLook.appex
DEST=/Applications/MDView.app
FLAGS=(-O -swift-version 5 -framework AppKit -framework WebKit -framework UniformTypeIdentifiers)

compile() {   # $1 = output binary, rest = swiftc arguments; builds one slice per architecture and merges them
  local out=$1; shift
  local archs=("$ARCH") slices=() a
  [[ $ARCH == universal ]] && archs=(arm64 x86_64)
  for a in "${archs[@]}"; do
    swiftc "${FLAGS[@]}" -target "$a-apple-macosx13.0" -o "$out.$a" "$@"
    slices+=("$out.$a")
  done
  if (( ${#slices[@]} > 1 )); then lipo -create -output "$out" "${slices[@]}"; rm -f "${slices[@]}"; else mv "${slices[1]}" "$out"; fi
}
stamp() {     # $1 = Info.plist to mark with the version from VERSION
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$1"
}

rm -rf build
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APPEX/Contents/MacOS" "$APPEX/Contents/Resources"

copy_resources() {   # $1 = destination Resources folder
  cp Resources/viewer.html Resources/app.js Resources/convert.js "$1/"
  rm -rf "$1/vendor"; cp -R Resources/vendor "$1/vendor"
}

# Application
compile "$APP/Contents/MacOS/MDView" -module-name MDView Sources/Shared/Core.swift Sources/App/SelfTest.swift Sources/App/main.swift
cp Info.plist "$APP/Contents/"; stamp "$APP/Contents/Info.plist"
copy_resources "$APP/Contents/Resources"
cp icon/MDView.icns "$APP/Contents/Resources/"
printf 'APPL????' > "$APP/Contents/PkgInfo"

# Quick Look preview extension
compile "$APPEX/Contents/MacOS/MDViewQuickLook" -framework Quartz -parse-as-library -application-extension -module-name MDViewQuickLook \
  -Xlinker -e -Xlinker _NSExtensionMain Sources/Shared/Core.swift Sources/QuickLook/PreviewViewController.swift
cp QuickLook/Info.plist "$APPEX/Contents/"; stamp "$APPEX/Contents/Info.plist"
copy_resources "$APPEX/Contents/Resources"

codesign --force --sign - --identifier one.sellab.mdview.quicklook --entitlements QuickLook/MDViewQuickLook.entitlements "$APPEX" 2>&1 | grep -v 'replacing existing' || true
codesign --force --sign - --identifier one.sellab.mdview "$APP" 2>&1 | grep -v 'replacing existing' || true
codesign --verify --deep "$APP"
echo "Built $APP ($VERSION, $ARCH)"

install=false; setdefault=false
for arg in "$@"; do
  case "$arg" in
    --install) install=true ;;
    --default) install=true; setdefault=true ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done
if $install; then
  pkill -x MDView 2>/dev/null || true
  rm -rf "$DEST"
  ditto "$APP" "$DEST"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST"
  pluginkit -a "$DEST/Contents/PlugIns/MDViewQuickLook.appex" 2>/dev/null || true
  pluginkit -e use -i one.sellab.mdview.quicklook 2>/dev/null || true
  echo "Installed $DEST"
fi
if $setdefault; then
  "$DEST/Contents/MacOS/MDView" --set-default
fi
