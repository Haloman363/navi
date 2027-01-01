# Navi in Rust

The same Navi without Electron: Tauri windows, which use the browser engine the system already has, and a server in Rust.
It reads the same files (`navi-companion` in the config folder) and serves the same pages from `public/`.

- `core/`: everything that needs no window. Server, pairing, Moonlight, which window is in front, screen capture, journal.
- `src/app.rs`: one task that owns all state. Windows, tray, shortcuts and the server send it messages.
- `src/platform.rs`: what each system needs of its own.

```sh
cargo run                       # the app; NAVI_DATA=<folder> keeps its files apart from the real ones
cargo test -p navi-core -p navi
npm run test:native             # in the folder above: the tests of the Electron version's server, against this one
```

On Debian: `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libudev-dev`.

Not there yet: updating itself (it needs a signing key), an installer, spoken hints on Linux, and under Wayland a smooth
picture for phones (each one is a screenshot by the desktop) and Moonlight's own Wayland window in second-screen mode.

To publish: change the version in both `Cargo.toml` files (`-preview.1` at the end makes it a prerelease), push, and when GitHub is done run
`scripts/rust-release.sh`.
