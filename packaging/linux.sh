#!/bin/sh
# Package the Linux edition: dist/mdview-linux.tar.gz, plus dist/mdview.deb where dpkg-deb is available.
set -eu
cd "$(dirname "$0")/.."

VERSION=$(tr -d '[:space:]' < VERSION)
rm -rf dist/linux && mkdir -p dist/linux

# Tarball: the files install.sh needs, so it can be unpacked and installed offline with ./install.sh
T="dist/linux/mdview-$VERSION"
mkdir -p "$T/icon"
cp -R Resources linux "$T/"
cp icon/mdview-256.png "$T/icon/"
cp install.sh build.sh LICENSE README.md VERSION "$T/"
find "$T" -name '__pycache__' -prune -exec rm -rf {} +
tar -czf dist/mdview-linux.tar.gz -C dist/linux "mdview-$VERSION"

# Debian package: /usr/share/mdview, /usr/bin/mdview, desktop entry and icon
if command -v dpkg-deb >/dev/null 2>&1; then
  D=dist/linux/deb
  mkdir -p "$D/DEBIAN" "$D/usr/share/mdview" "$D/usr/bin" "$D/usr/share/applications" \
           "$D/usr/share/icons/hicolor/256x256/apps" "$D/usr/share/doc/mdview"
  cp -R Resources linux VERSION "$D/usr/share/mdview/"
  find "$D" -name '__pycache__' -prune -exec rm -rf {} +
  rm -f "$D/usr/share/mdview/linux/mdview.desktop"
  cp icon/mdview-256.png "$D/usr/share/icons/hicolor/256x256/apps/mdview.png"
  cp LICENSE "$D/usr/share/doc/mdview/copyright"
  sed 's|@LIB@|/usr/share/mdview|g' linux/mdview.desktop > "$D/usr/share/applications/mdview.desktop"
  printf '#!/bin/sh\nexec python3 /usr/share/mdview/linux/mdview.py "$@"\n' > "$D/usr/bin/mdview"
  chmod 755 "$D/usr/bin/mdview"
  cat > "$D/DEBIAN/control" <<CONTROL
Package: mdview
Version: $VERSION
Section: text
Priority: optional
Architecture: all
Depends: python3, python3-gi, python3-gi-cairo, gir1.2-gtk-3.0, gir1.2-webkit2-4.1 | gir1.2-webkit2-4.0, xdg-utils
Maintainer: PoggyBobby <253020958+PoggyBobby@users.noreply.github.com>
Homepage: https://github.com/PoggyBobby/mdview
Description: Lightweight Markdown viewer and editor
 Opens Markdown files instantly, edits them with a live preview, and never
 touches the network. Renders GitHub-flavored Markdown, Obsidian wikilinks
 and callouts, KaTeX math and Mermaid diagrams.
CONTROL
  dpkg-deb --root-owner-group --build "$D" dist/mdview.deb >/dev/null
fi
rm -rf dist/linux
ls -lh dist/mdview-linux.tar.gz dist/mdview.deb 2>/dev/null || ls -lh dist/mdview-linux.tar.gz
