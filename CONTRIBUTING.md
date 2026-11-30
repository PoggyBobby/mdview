# Contributing

- **Layout.** Nearly all behavior lives in `Resources/` (the page both apps load). `Sources/` is the macOS host,
  `linux/mdview.py` the Linux host; they do file access, menus and dialogs. A feature normally goes in the page, with
  a small message added to both hosts when it needs the file system.
- **Tests.** `tests/run.sh` runs everything for your platform: page checks (`tests/render_test.js`,
  `tests/editor_test.js`), the dialog self-test, exports, a large-document run and the self-update test. Add a check
  alongside the change. CI runs the same script on macOS and Linux.
- **No network.** A document must never be able to reach the network or read outside its root. The only request the
  app makes is the update check, in the host.
- **Releases.** Add a section to `CHANGELOG.md`, then `scripts/release.sh X.Y.Z`. GitHub tests, builds and publishes.
