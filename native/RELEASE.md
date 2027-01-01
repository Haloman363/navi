Navi rewritten in Rust, without Electron: a much smaller program, and much less memory while nobody is helping.

- **Windows:** `Navi-Rust-….exe`. It needs no installation. It uses the WebView2 that comes with Windows 10 and 11.
- **Linux:** `Navi-Rust-….AppImage`.

Close the other Navi first. This one uses the same settings, notes and trusted PCs.

**Good to know**

- It does not update itself and has no installer. Installed copies of 0.11.0 stay on 0.11.0.
- It has passed the automatic tests on Windows and Linux, but has not been tried with a real game, a real Moonlight
  stream or a controller. If something does not work, go back to 0.11.0 and please report it.
- Spoken hints may be missing on Linux. Under Wayland, each picture for a phone is a screenshot by the desktop, and
  second-screen mode cannot see Moonlight's own Wayland window.

The other files here are those of Navi 0.11.0 (Electron), also so that installed copies can still find their updates.
