# Changelog

Each release has a section headed by its version number. `scripts/release.sh` and the release workflow read it.

## 2.2.0

### New

- **Tables.** Tab and Shift+Tab move between cells and line the columns up; Enter adds a row.
- **Smart paste.** A URL pasted onto selected text makes a link. Rich text copied from a web page or a document arrives as Markdown (Settings can turn this off).
- **Brackets and quotes close themselves**, wrap a selection, and are typed over (Settings can turn this off).
- **Quick open** (Cmd/Ctrl+T): type a few letters to jump to any note in the vault.
- **Back and Forward.** Links and wikilinks now open in the same window, with Back and Forward (Cmd/Ctrl+[ and ]). Cmd/Ctrl-click still opens a new window, and a window with unsaved edits is never replaced.
- **Backlinks.** The outline sidebar lists the notes that link to the current one.
- **Images zoom** when clicked, and math and diagrams get a Copy button for their source.
- **Copy as rich text** and **Copy as HTML**, for pasting a rendered note into mail or a document.
- **Export as Word (.docx)**, with headings, lists, tables, code, links and images. Math and diagrams are exported as their source.
- **Paged PDF** on macOS: real pages with the title on top and page numbers below.
- **Custom CSS** for the preview and exports (Settings > Custom CSS).
- **Version history.** Each save keeps the version it replaced, 30 per file, on this computer only. File > Version History loads one back as an unsaved edit.
- **Updates install themselves.** A new version is downloaded in the background, checked against the release checksums, and swapped in when mdview quits; a banner offers to restart sooner. Settings can turn this off, or turn the check off entirely.

### Changed

- Releases are now gated: the full test suite runs on macOS and Linux for every tag, and nothing is published unless it passes.
- Test runs use their own settings and no longer touch yours.
- The Homebrew cask always installs the latest release.

## 2.1.0

### New

- **Colored source.** The editor colors headings, emphasis, links, code, front matter and list markers as you type.
- **Untitled documents.** New opens a window you can type in straight away; the first save asks where to put it and suggests a name from the first line.
- **Task boxes you can tick** in the preview. The `[ ]` in the file flips, and in Read mode the tick is saved at once.
- **Paste or drop images** into the editor. They are stored beside the note, or in a folder you set, and linked at the cursor.
- **Wikilink completion.** Type `[[` to pick from the notes in the vault.
- **Settings** (Cmd/Ctrl+,).
- **Update check**, once a day, on by default.
- **Homebrew**: `brew install --cask poggybobby/mdview/mdview`.

### Changed

- Saving keeps the file's encoding.
- The macOS release is a `.zip` only.

## 2.0.0

- mdview became an editor as well as a viewer: toolbar, Read / Split / Edit, formatting bar, smart lists, safe saving, new files, and packages for macOS and Linux.
