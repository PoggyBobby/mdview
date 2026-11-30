#!/bin/zsh
# Package the macOS app: dist/MDView-macos.zip (universal: Apple silicon and Intel).
set -euo pipefail
cd "$(dirname "$0")/.."

ARCH=${ARCH:-universal} ./build.sh
mkdir -p dist
rm -f dist/MDView-macos.zip
ditto -c -k --keepParent build/MDView.app dist/MDView-macos.zip
ls -lh dist/MDView-macos.zip
shasum -a 256 dist/MDView-macos.zip
