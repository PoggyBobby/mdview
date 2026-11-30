mdview is now an editor as well as a viewer.

## New

- **Toolbar** on every document: outline, Read / Split / Edit, Save, find, and a menu for new file, open, export and print.
- **Built-in editor** with a live preview. Split shows source and preview side by side; Edit gives the source the whole window. The preview follows the cursor.
- **Formatting bar and shortcuts** for headings, bold, italic, strikethrough, code, links, lists, task lists, quotes, code blocks, tables and dividers.
- **Smart lists**: Enter continues lists, task lists and quotes; Tab and Shift+Tab indent.
- **Safe saving**: one-step writes that keep line endings, an unsaved-changes prompt on close and quit, and a reload-or-keep choice when the file changes on disk under unsaved edits.
- **New file** from the start page, the toolbar menu, or Cmd/Ctrl+N.
- **Packages**: a universal macOS app (`.dmg`, `.zip`), a `.deb` and a tarball. The install command now downloads the released Mac app, so it no longer needs the Xcode Command Line Tools.

## Changed

- Cmd/Ctrl+E now switches between reading and editing. Opening the file in another editor moved to Option+Cmd+E / Ctrl+Alt+E.
- Cmd/Ctrl+N creates a new file. New Window is Shift+Cmd+N / Ctrl+Shift+N.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/PoggyBobby/mdview/main/install.sh | sh
```

The macOS app is signed ad hoc, not notarized. If you download the `.dmg` or `.zip` in a browser, allow the app under System Settings > Privacy & Security > Open Anyway the first time, or use the install command above.
