<p align="center">
  <img src="icon/mdview-256.png" width="120" alt="mdview icon">
</p>

<h1 align="center">mdview</h1>

<p align="center">
  <strong>A lightweight Markdown viewer and editor for Mac and Linux.</strong><br>
  Opens instantly, edits with a live preview, and keeps your documents on your machine.
</p>

<p align="center">
  <a href="https://github.com/PoggyBobby/mdview/actions/workflows/test.yml"><img src="https://github.com/PoggyBobby/mdview/actions/workflows/test.yml/badge.svg?branch=main" alt="tests"></a>
  <a href="https://github.com/PoggyBobby/mdview/releases/latest"><img src="https://img.shields.io/github/v/release/PoggyBobby/mdview?color=1f6feb" alt="latest release"></a>
  <img src="https://img.shields.io/badge/macOS-13%2B-000000?logo=apple&logoColor=white" alt="macOS 13 or newer">
  <img src="https://img.shields.io/badge/Linux-GTK%20%2B%20WebKitGTK-FCC624?logo=linux&logoColor=black" alt="Linux">
  <img src="https://img.shields.io/badge/documents-stay%20local-2ea44f" alt="documents stay local">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1f6feb" alt="MIT license"></a>
</p>

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/PoggyBobby/mdview/main/install.sh | sh
```

That one line installs mdview and makes it the default app for `.md` files, on either platform.

| | macOS | Linux |
|---|---|---|
| **What you get** | `MDView.app` in `/Applications` plus a Quick Look extension, so Space in Finder previews Markdown | A GTK app under `~/.local`, a desktop entry for `text/markdown`, and a `mdview` command |
| **Needs** | macOS 13+, Apple silicon or Intel. Nothing else: the installer downloads the released app | Python 3 with GTK 3 and WebKitGTK bindings (the installer adds them with apt, dnf, pacman, zypper or apk) |
| **Build it yourself** | `curl -fsSL …/install.sh \| sh -s -- --build` (needs the Xcode Command Line Tools) | not needed, the Linux edition is plain Python |
| **Keep your current default** | `curl -fsSL …/install.sh \| sh -s -- --no-default` | same |
| **Uninstall** | `curl -fsSL …/install.sh \| sh -s -- --uninstall` | same |

Prefer to look first? Clone the repo and run `./install.sh`, or on macOS `./build.sh` to just build `build/MDView.app`.

### Homebrew (macOS)

```sh
brew install --cask poggybobby/mdview/mdview
```

The cask installs the latest released app, the same one as the command above. mdview then keeps itself up to date.

### Packages

Every [release](https://github.com/PoggyBobby/mdview/releases/latest) carries the same builds the installer uses:

| File | For |
|---|---|
| `MDView-macos.zip` | macOS: unzip and move MDView to Applications |
| `mdview.deb` | Debian and Ubuntu: `sudo apt install ./mdview.deb` |
| `mdview-linux.tar.gz` | Any Linux: unpack and run `./install.sh` |
| `SHA256SUMS` | Checksums for the files above |

The macOS app is signed ad hoc, not notarized by Apple. The install command above is not affected. If you download the `.zip` in a browser instead, macOS will refuse to open the app the first time; allow it under System Settings > Privacy & Security > Open Anyway, or run `xattr -dr com.apple.quarantine /Applications/MDView.app`.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
    <img src="docs/screenshot-light.png" width="860" alt="mdview in split mode: the outline, the Markdown source with its formatting bar, and the live preview with tags, a callout, highlighted code, math and a diagram">
  </picture>
</p>

## Why mdview

- **Read and write in one window.** Read is the default. Split puts the source next to a live preview, Edit gives the source the whole window. One click or ⌘E switches, and the view stays on the paragraph you were looking at.
- **Fast.** A 20,000-line document renders in about half a second. Files re-render in place when they change on disk, keeping your scroll position.
- **Private by construction.** No telemetry, no accounts. A document cannot make a network request, and can only load files from inside its own vault or project, so a stray image link cannot read anything else on your disk. The only thing the app itself fetches is its own updates from this repository's releases, which Settings can turn off.
- **One renderer, two platforms.** The macOS app and the Linux app run the same page runtime, so a note looks the same on both. Light and dark follow your system.
- **Obsidian-aware.** Wikilinks, embeds, highlights, callouts and front matter all work the way your vault expects.

## What it renders

| Writing | Code and figures | Obsidian and GitHub |
|---|---|---|
| GitHub-flavored Markdown: tables, task lists, strikethrough, autolinks | Syntax highlighting for 190+ languages, with a hover **Copy** button | `[[wikilinks]]` and `![[image.png\|300]]` embeds, found by name anywhere in the vault |
| Footnotes `[^1]` | Math with KaTeX: `$inline$` and `$$display$$` | `==highlights==` and callouts such as `> [!NOTE]` (GitHub alerts use the same syntax) |
| YAML front matter: `title` becomes the heading and window title, `tags` become chips, the rest collapses under **Properties** | Mermaid diagrams in ```` ```mermaid ```` blocks, loaded only when a document uses one | Raw HTML, with scripts, iframes and event handlers stripped |

## Editing

- **Three modes** in the toolbar: Read, Split and Edit. Double-clicking a paragraph in Read mode starts editing at that paragraph.
- **Formatting bar and shortcuts** for headings, bold, italic, strikethrough, code, links, bulleted, numbered and task lists, quotes, code blocks, tables and dividers. Each one toggles: press it again to take the formatting off.
- **Lists that continue themselves.** Enter carries on a list, a task list or a quote and counts numbered items up; Enter on an empty item ends it. Tab and Shift+Tab indent and outdent.
- **Preview that follows the cursor.** In Split mode the preview scrolls to the block you are typing in, and the outline jumps both panes.
- **Saving is explicit.** ⌘S writes the file in one step, keeping its line endings. An "Edited" marker shows unsaved work, and closing or quitting asks first.
- **No silent overwrites.** If another program changes the file while you have unsaved edits, mdview asks whether to reload it or keep your version. Without unsaved edits it just reloads.
- **New files** from the start page, the toolbar menu or ⌘N open as an untitled window you can type in straight away. The first save asks where to put it and suggests a name from the first line.
- **Colored source.** Headings, emphasis, links, code, front matter and list markers are colored as you type, in the same monospaced layout.
- **Task boxes you can tick.** Clicking a checkbox in the preview flips the `[ ]` in the file. In Read mode the tick is saved straight away.
- **Paste or drop images.** A pasted screenshot or dropped image is stored beside the note (or in a folder you choose in Settings) and linked at the cursor.
- **Wikilink completion.** Typing `[[` lists the notes in the vault; keep typing to narrow it, Enter to insert.
- **Tables.** Tab and Shift+Tab move between cells and line the columns up as you go; Enter adds a row, and Enter on an empty row leaves the table.
- **Smart paste.** A URL pasted onto selected text makes a link. Rich text copied from a web page or a document arrives as Markdown.
- **Brackets and quotes close themselves**, wrap a selection, and are typed over.
- **Version history.** Each save keeps the version it replaced, 30 per file, on this computer only. Version History in the toolbar menu loads one back as an unsaved edit, so you can look, keep it, or undo.
- A line, column, word and character count under the editor.

Files are saved in the encoding they were read in, so a Latin-1 file stays Latin-1. New files are UTF-8.

## Everyday use

- **Outline sidebar** that follows your reading position, with a **Linked from** list of the notes that link to this one.
- **Quick open** (⌘T): type a few letters to jump to any note in the vault.
- **Back and Forward.** Links to other notes open in the same window, with Back and Forward. ⌘-click opens a new window instead, and a window with unsaved edits is never replaced.
- **Images zoom** when clicked. Math and diagrams have a Copy button for their source, like code blocks.
- **Find** with match counts, next and previous.
- **Links** to other Markdown files open in a new window. Web links open in your browser. Other files open in their default app, except programs, scripts, bundles, disk images and installer packages, which are revealed in the file manager instead of launched.
- **Open in external editor** hands the file to another editor when you want one.
- **Export** as a standalone HTML file with images and math fonts embedded, as PDF (on macOS with the title on top and page numbers below), as Word, or print. Word files carry headings, lists, tables, code, links and images; math and diagrams go in as their source.
- **Copy as rich text or HTML**, for pasting a rendered note into mail or a document.
- **Custom CSS** for the preview and exports: Settings > Custom CSS opens your stylesheet.
- **Start page** with recent documents and a drop target when you launch without a file.
- **Scroll memory** per file, and zoom that sticks.

## Keyboard

| macOS | Linux | Action |
|---|---|---|
| ⌘O | Ctrl+O | Open a file |
| ⌘T | Ctrl+T | Quick open a note in the vault |
| ⌘[ · ⌘] | Ctrl+[ · Ctrl+] or Alt+← · Alt+→ | Back · forward |
| ⌘N | Ctrl+N | New file |
| ⇧⌘N | Ctrl+Shift+N | New window |
| ⌘E | Ctrl+E | Switch between reading and editing |
| ⌘1 · ⌘2 · ⌘3 | Ctrl+1 · Ctrl+2 · Ctrl+3 | Read · Split · Edit |
| ⌘S | Ctrl+S | Save |
| ⌘B · ⌘I · ⌘K | Ctrl+B · Ctrl+I · Ctrl+K | Bold · italic · link |
| ⌘F · ⌘G · ⇧⌘G | Ctrl+F · Ctrl+G · Ctrl+Shift+G | Find · next · previous |
| ⇧⌘O | Ctrl+Shift+O | Toggle the outline sidebar |
| ⌘+ · ⌘- · ⌘0 | Ctrl++ · Ctrl+- · Ctrl+0 | Zoom in · out · reset |
| ⌘R | Ctrl+R or F5 | Re-render |
| ⌥⌘E | Ctrl+Alt+E | Open in an external editor |
| ⌥⌘R | Ctrl+Alt+R | Reveal in Finder · show in Files |
| ⇧⌘E | Ctrl+Shift+E | Export as HTML |
| ⇧⌘P | Ctrl+Shift+P | Export as PDF |
| ⌘P | Ctrl+P | Print |
| ⌘, | Ctrl+, | Settings |

On macOS the Format menu lists a shortcut for every formatting command.

## How it stays private

The page never sees a `file://` URL. The app serves everything through its own `mdview://` scheme: `mdview://app/` for the viewer's own files, and `mdview:///path` only for files inside the document's root. The root is the nearest folder containing `.obsidian`, `.git` or `.mdview-root`, or else the document's own folder. Anything outside it stays blank. Scripts and embedded frames from the document are stripped, and a content security policy blocks any network request the page could try to make.

The app itself talks to one place: this repository's releases on GitHub. Once a day it asks for the latest release, and when there is a newer one it downloads it. Those requests carry the app's name and version and nothing else: nothing about you, your machine or your files. Turn off Settings > Check for updates automatically and mdview never connects to anything.

Version history and your custom CSS stay on your computer, in `~/Library/Application Support/mdview` on macOS and `~/.local/share/mdview-data` and `~/.config/mdview` on Linux.

<details>
<summary><strong>Linux packages</strong></summary>

The installer runs one of these for you. Install them yourself if you prefer:

| Distribution | Packages |
|---|---|
| Debian, Ubuntu | `python3 python3-gi python3-gi-cairo gir1.2-gtk-3.0 gir1.2-webkit2-4.1 xdg-utils` (`gir1.2-webkit2-4.0` also works) |
| Fedora | `python3-gobject python3-cairo gtk3 webkit2gtk4.1 xdg-utils` |
| Arch | `python-gobject python-cairo gtk3 webkit2gtk-4.1 xdg-utils` |
| openSUSE | `python3-gobject python3-gobject-cairo typelib-1_0-Gtk-3_0 typelib-1_0-WebKit2-4_1 xdg-utils` |
| Alpine | `python3 py3-gobject3 py3-cairo gtk+3.0 webkit2gtk-4.1 xdg-utils` |

Set `MDVIEW_PREFIX` to install somewhere other than `~/.local`.
</details>

## Settings

⌘, on macOS, Ctrl+, on Linux, or **Settings…** in the toolbar menu.

| Setting | What it does |
|---|---|
| Appearance | Match the system, or always light or dark |
| Open files in | Read (the default), Split or Edit |
| Editor text size | 12 to 20 points |
| Color Markdown in the editor | Turn the source coloring on or off |
| Check spelling while typing | The system spell checker in the editor |
| Save pasted images in | A folder next to the note, such as `assets`. Empty stores them beside the note |
| External editor | The app (macOS) or command (Linux) used by Open in External Editor. Empty picks VS Code, Cursor, Zed, Sublime Text, BBEdit, Nova or TextEdit on macOS, and the default text editor on Linux |
| Close brackets and quotes as you type | On by default |
| Paste rich text as Markdown | On by default. Off pastes plain text |
| Keep earlier versions when saving | On by default. The last 30 saves of each file, on this computer only |
| Check for updates automatically | On by default. Off means mdview never connects to anything |
| Install updates automatically | On by default. Off shows a banner with an Update now button instead |
| Custom CSS | Opens your stylesheet for the preview and exports |

Settings are stored in the `one.sellab.mdview` defaults domain on macOS and in `~/.config/mdview/prefs.json` on Linux.

<details>
<summary><strong>Command line</strong></summary>

```
mdview file.md            open a file (reuses the running app)
mdview --set-default      make mdview the default app for Markdown
mdview --which            print the current default app for Markdown
mdview --snapshot OUT f   render f to OUT (.png, .pdf, .html or .docx) and exit
mdview --self-test DIR    click through the save, close and quit dialogs using files in DIR
```

`--snapshot` is what the test suite uses. `MDVIEW_SNAPSHOT_DELAY` (seconds) and, on macOS, `MDVIEW_SNAPSHOT_SIZE` (`WxH`) and `MDVIEW_APPEARANCE` (`light` or `dark`) tune it. `MDVIEW_SNAPSHOT_JS` runs a script in the page before the capture, which is how `tests/editor_test.js` exercises the editor.
</details>

<details>
<summary><strong>Building and project layout</strong></summary>

```
Sources/Shared/Core.swift       mdview:// scheme handler, root rules, page template, HTML export (macOS)
Sources/App/main.swift          windows, menus, saving, settings, update check, link routing (macOS)
Sources/App/SelfTest.swift      --self-test: drives the dialogs that guard unsaved work (macOS)
Sources/QuickLook/              Quick Look preview extension (macOS)
linux/mdview.py                 the GTK edition, same page runtime
linux/mdview.desktop            desktop entry template
Resources/viewer.html           page template and CSS: toolbar, editor, preview
Resources/app.js                renderer, editor and its commands, modes, outline, find, start page
Resources/convert.js            rich text to Markdown, and the Word (.docx) writer
Resources/vendor/               bundled libraries and their licenses
samples/                        documents that exercise every supported feature
tests/run.sh                    the full test suite; CI and releases run exactly this
tests/render_test.js            rendering, safety and vault checks, run inside the real page
tests/editor_test.js            editor checks, run inside the real page
tests/update_test.sh            an old copy updates itself from a local fake release
tests/make_large.py             generates big documents for timing
scripts/release.sh              cuts a release: signed commit, signed tag, push
CHANGELOG.md                    release notes; the release workflow publishes the matching section
install.sh                      one-command installer for both platforms
build.sh                        macOS build: app, extension, ad-hoc signing, optional install
packaging/macos.sh              universal app as a .zip
packaging/linux.sh              tarball and .deb
VERSION                         the version every build and package is stamped with
.github/workflows/test.yml      the full suite on macOS and Linux for every push and pull request
.github/workflows/release.yml   for a v* tag: full tests, then packages, then the published release
```

macOS builds need only the Xcode Command Line Tools: `./build.sh` compiles the app and the Quick Look extension with `swiftc`, signs them ad hoc, and `--install` or `--default` copies the result to `/Applications`. The Linux edition is plain Python and runs straight from the checkout: `python3 linux/mdview.py file.md`.

`tests/run.sh` is the whole test suite: static checks, rendering and safety checks in the real page (including that a document cannot read outside its vault, run script, or reach the network), the editor checks, a self-test that clicks through the close, quit and save dialogs, the exports, a 20,000-line document, and a self-update from a fake release. Every push and pull request runs it on macOS and Linux.
</details>

<details>
<summary><strong>Performance</strong></summary>

| Document | Render time |
|---|---|
| 20,000 lines, 600 KB, 400 code blocks | about 500 ms |
| 100,000 lines, 3 MB | about 1.2 s |

Code blocks above 40,000 characters are shown without highlighting to keep that true. Mermaid is loaded only when a document contains a diagram.
</details>

## How releases work

```sh
scripts/release.sh 2.3.0
```

That is the whole release. It needs a `## 2.3.0` section in `CHANGELOG.md`, then makes a signed commit and a signed tag and pushes them. GitHub takes it from there:

1. checks the tag matches `VERSION` and sits on `main`;
2. runs the full test suite on macOS and Linux;
3. builds the universal Mac app, the `.deb` and the tarball;
4. publishes the release with checksums and the changelog section as notes.

If any step fails, nothing is published. Installed copies only ever look at published releases, so a release that fails its tests never reaches anyone. Once it is published, every copy of mdview with updates on finds it within a day, downloads it, checks it against the release's `SHA256SUMS`, and switches to it the next time it quits. Homebrew and the install command always fetch the latest release, so they need no changes.

mdview installed from the `.deb` does not replace itself, because it lives in system folders; it shows a banner linking to the new release instead.

## Coming soon

- **Draft recovery**: unsaved edits kept in a local draft and offered back after a crash.
- **Find and replace in the editor.** Find currently searches the preview.
- **Draggable split divider** and line-for-line scroll sync between source and preview.
- **Flatpak and AppImage** packages for Linux.
- **Windows.**

## Credits

mdview bundles [marked](https://github.com/markedjs/marked) 18.1.1 (MIT), [highlight.js](https://github.com/highlightjs/highlight.js) 11.12.0 (BSD-3-Clause), [KaTeX](https://github.com/KaTeX/KaTeX) 0.19.1 (MIT) and [mermaid](https://github.com/mermaid-js/mermaid) 12.2.0 (MIT). Their license texts live in `Resources/vendor/`.

## License

[MIT](LICENSE)
