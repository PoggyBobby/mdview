## New

- **Colored source.** The editor colors headings, emphasis, links, code, front matter and list markers as you type.
- **Untitled documents.** New opens a window you can type in straight away; the first save asks where to put it and suggests a name from the first line.
- **Task boxes you can tick** in the preview. The `[ ]` in the file flips, and in Read mode the tick is saved at once.
- **Paste or drop images** into the editor. They are stored beside the note, or in a folder you set, and linked at the cursor.
- **Wikilink completion.** Type `[[` to pick from the notes in the vault.
- **Settings** (Cmd/Ctrl+,): appearance, the mode files open in, editor text size, source coloring, spell check, image folder, external editor, update check.
- **Update check.** Once a day mdview asks GitHub whether there is a newer release and shows a banner if so. The request carries only the app name and version. It is on by default; turn it off in Settings and mdview never connects to anything.
- **Homebrew**: `brew install --cask poggybobby/mdview/mdview`.

## Changed

- Saving keeps the file's encoding: a Latin-1 file stays Latin-1 instead of becoming UTF-8.
- The macOS release is a `.zip` only; the `.dmg` is gone.
- The close, quit and first-save dialogs are now covered by an automated self-test on both platforms (`mdview --self-test DIR`).

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/PoggyBobby/mdview/main/install.sh | sh
```

The macOS app is signed ad hoc, not notarized. If you download the `.zip` in a browser, allow the app under System Settings > Privacy & Security > Open Anyway the first time, or use the install command or Homebrew.
