#!/bin/zsh
# Package the macOS app: dist/MDView-macos.zip and dist/MDView-macos.dmg (universal: Apple silicon and Intel).
set -euo pipefail
cd "$(dirname "$0")/.."

ARCH=${ARCH:-universal} ./build.sh
rm -rf dist/macos && mkdir -p dist/macos/dmg
ditto -c -k --keepParent build/MDView.app dist/MDView-macos.zip

ditto build/MDView.app dist/macos/dmg/MDView.app
ln -s /Applications dist/macos/dmg/Applications
hdiutil create -quiet -volname "MDView $(tr -d '[:space:]' < VERSION)" -srcfolder dist/macos/dmg -fs HFS+ -format UDZO -ov dist/MDView-macos.dmg
rm -rf dist/macos
ls -lh dist/MDView-macos.zip dist/MDView-macos.dmg
