//! What the window library has no words for.
use navi_core::front::Place;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use tauri::WebviewWindow;

/// The number the system knows a window by.
pub fn id(win: &WebviewWindow) -> Option<usize> {
    match win.window_handle().ok()?.as_raw() {
        RawWindowHandle::Xlib(x) => Some(x.window as usize),
        RawWindowHandle::Win32(w) => Some(w.hwnd.get() as usize),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
mod system {
    use super::*;
    use gtk::prelude::*;
    use tauri::Manager;
    use x11rb::protocol::shape::{ConnectionExt as _, SK, SO};
    use x11rb::protocol::xproto::{AtomEnum, ClipOrdering, ConnectionExt as _, PropMode, Rectangle};
    use x11rb::wrapper::ConnectionExt as _;

    /// Before any window: where the desktop is, and that Navi uses X11 there. The overlay, and the drawing window over
    /// Moonlight, can only stay on top under X11 or XWayland.
    pub fn prepare() {
        // Some launchers, such as Gear Lever, can start programs without telling them where the desktop is.
        let knows = |name: &str| std::env::var_os(name).is_some_and(|v| !v.is_empty());
        if !knows("DISPLAY") && !knows("WAYLAND_DISPLAY") {
            let asked = std::process::Command::new("systemctl").args(["--user", "show-environment"]).output();
            for line in asked.iter().flat_map(|o| std::str::from_utf8(&o.stdout)).flat_map(str::lines) {
                let Some((name, value)) = line.split_once('=') else { continue };
                let wanted = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP"].contains(&name);
                if wanted && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"_./:-".contains(&b)) {
                    std::env::set_var(name, value);
                }
            }
        }
        if knows("DISPLAY") {
            std::env::set_var("GDK_BACKEND", "x11");
        }
        // Without a graphics card WebKit's usual way to the screen is eight times slower, and with NVIDIA's driver it
        // can stay blank.
        let card = std::fs::read_dir("/dev/dri").is_ok_and(|d| d.flatten().any(|f| f.file_name().as_encoded_bytes().starts_with(b"renderD")));
        if (!card || std::path::Path::new("/proc/driver/nvidia").exists()) && !knows("WEBKIT_DISABLE_DMABUF_RENDERER") {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }

    pub fn is_gamescope() -> bool {
        let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
        std::env::var_os("GAMESCOPE_WAYLAND_DISPLAY").is_some() || desktop.split(':').any(|d| d == "gamescope")
    }

    /// The window manager leaves this window alone, so that it stays over games and never takes the keyboard.
    pub fn above_all(win: &WebviewWindow) {
        let window = win.clone();
        let _ = win.app_handle().run_on_main_thread(move || {
            let Ok(gtk) = window.gtk_window() else { return };
            gtk.set_accept_focus(false);
            gtk.realize();
            if let Some(gdk) = gtk.window() {
                gdk.set_override_redirect(true);
            }
        });
    }

    /// Tells Steam's game mode that this window belongs on top of the game.
    pub fn mark_gamescope(win: &WebviewWindow) {
        let Some(id) = super::id(win).filter(|_| is_gamescope()) else { return };
        let mark = || -> Option<()> {
            let (x, _) = x11rb::connect(None).ok()?;
            let name = x.intern_atom(false, b"GAMESCOPE_EXTERNAL_OVERLAY").ok()?.reply().ok()?.atom;
            x.change_property32(PropMode::REPLACE, id as u32, name, AtomEnum::CARDINAL, &[1]).ok()?.ignore_error();
            x.sync().ok()
        };
        if mark().is_none() {
            eprintln!("Could not tell gamescope about the overlay");
        }
    }

    /// Only these parts of the window stay; none for all of it.
    pub fn shape(win: &WebviewWindow, parts: &[Place]) {
        let Some(id) = super::id(win).map(|id| id as u32) else { return };
        let cut = || -> Result<(), Box<dyn std::error::Error>> {
            let (x, _) = x11rb::connect(None)?;
            let all: Vec<Rectangle> = parts.iter().map(|p| Rectangle { x: p.x as i16, y: p.y as i16, width: p.width as u16, height: p.height as u16 }).collect();
            for kind in [SK::BOUNDING, SK::INPUT] {
                // Each is waited for: what is still on its way when the connection closes may be lost.
                if all.is_empty() {
                    x.shape_mask(SO::SET, kind, id, 0, 0, x11rb::NONE)?.check()?;
                } else {
                    x.shape_rectangles(SO::SET, kind, ClipOrdering::UNSORTED, id, 0, 0, &all)?.check()?;
                }
            }
            Ok(())
        };
        if let Err(err) = cut() {
            eprintln!("Could not cut the window to its bar: {err}");
        }
    }

    pub fn come_first() {}

    fn desktop_file() -> Option<std::path::PathBuf> {
        let config = std::env::var_os("XDG_CONFIG_HOME").map(Into::into).or_else(|| Some(std::path::PathBuf::from(std::env::var_os("HOME")?).join(".config")))?;
        Some(config.join("autostart/navi-companion.desktop"))
    }

    /// The rules for Exec= in a .desktop file: quoted, with these four escaped, once more for the file itself, and % doubled.
    pub fn desktop_entry(program: &str) -> String {
        let mut quoted = String::new();
        for c in program.chars() {
            match c {
                '\\' => quoted += "\\\\\\\\",
                '"' | '`' | '$' => quoted.extend(["\\\\", &c.to_string()]),
                '%' => quoted += "%%",
                _ => quoted.push(c),
            }
        }
        format!("[Desktop Entry]\nType=Application\nName=Navi\nComment=Lets your helper see this screen\nExec=\"{quoted}\" --quiet\nX-GNOME-Autostart-enabled=true\n")
    }

    /// Only an installed Navi can start with the PC. None: this one cannot.
    pub fn autostart() -> Option<bool> {
        std::env::var_os("APPIMAGE")?;
        Some(desktop_file()?.exists())
    }

    pub fn set_autostart(on: bool) -> std::io::Result<()> {
        let (Some(file), Ok(program)) = (desktop_file(), std::env::var("APPIMAGE")) else { return Ok(()) };
        if on {
            std::fs::create_dir_all(file.parent().unwrap())?;
            return std::fs::write(file, desktop_entry(&program));
        }
        match std::fs::remove_file(file) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err),
            _ => Ok(()),
        }
    }

    pub fn open(what: &str) {
        run(&["xdg-open", what]);
    }

    pub fn run(words: &[&str]) {
        let words: Vec<String> = words.iter().map(|w| w.to_string()).collect();
        if let Err(err) = navi_core::moonlight::command(&words).spawn() {
            eprintln!("Could not start {}: {err}", words[0]);
        }
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_OR};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
    use windows_sys::Win32::System::Registry::*;
    use windows_sys::Win32::System::Threading::{OpenProcess, SetPriorityClass, HIGH_PRIORITY_CLASS, PROCESS_SET_INFORMATION};

    pub fn prepare() {}

    pub fn is_gamescope() -> bool {
        false
    }

    pub fn above_all(_win: &WebviewWindow) {}

    pub fn mark_gamescope(_win: &WebviewWindow) {}

    /// Only these parts of the window stay; none for all of it.
    pub fn shape(win: &WebviewWindow, parts: &[Place]) {
        let Some(window) = super::id(win).map(|id| id as HWND) else { return };
        unsafe {
            if parts.is_empty() {
                SetWindowRgn(window, std::ptr::null_mut(), 1);
                return;
            }
            let all = CreateRectRgn(0, 0, 0, 0);
            for p in parts {
                let part = CreateRectRgn(p.x, p.y, p.x + p.width as i32, p.y + p.height as i32);
                CombineRgn(all, all, part, RGN_OR);
                DeleteObject(part);
            }
            SetWindowRgn(window, all, 1); // the system owns it from here
        }
    }

    /// While someone plays, none of Navi's windows is in front, and Windows then gives it what the game leaves over.
    /// Navi needs very little, but it needs it at once. That goes for the programs that draw its pages too.
    pub fn come_first() {
        unsafe {
            let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if list == INVALID_HANDLE_VALUE {
                return;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            let mut all = Vec::new();
            let mut more = Process32FirstW(list, &mut entry);
            while more != 0 {
                all.push((entry.th32ParentProcessID, entry.th32ProcessID));
                more = Process32NextW(list, &mut entry);
            }
            CloseHandle(list);
            let mut ours = vec![std::process::id()];
            let mut n = 0;
            while let Some(&parent) = ours.get(n) {
                let children: Vec<u32> = all.iter().filter(|(p, id)| *p == parent && !ours.contains(id)).map(|(_, id)| *id).collect();
                ours.extend(children);
                n += 1;
            }
            for id in ours {
                let process = OpenProcess(PROCESS_SET_INFORMATION, 0, id);
                if !process.is_null() {
                    SetPriorityClass(process, HIGH_PRIORITY_CLASS);
                    CloseHandle(process);
                }
            }
        }
    }

    const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// Only an installed Navi can start with the PC. None: this one cannot.
    pub fn autostart() -> Option<bool> {
        if cfg!(debug_assertions) {
            return None;
        }
        let found = unsafe { RegGetValueW(HKEY_CURRENT_USER, wide(RUN).as_ptr(), wide("Navi").as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) };
        Some(found == 0)
    }

    pub fn set_autostart(on: bool) -> std::io::Result<()> {
        let (key, name) = (wide(RUN), wide("Navi"));
        let result = unsafe {
            if on {
                let program = wide(&format!("\"{}\" --quiet", std::env::current_exe()?.display()));
                RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), REG_SZ, program.as_ptr().cast(), (program.len() * 2) as u32)
            } else {
                RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr())
            }
        };
        const NOT_FOUND: u32 = 2;
        if result == 0 || (!on && result == NOT_FOUND) { Ok(()) } else { Err(std::io::Error::from_raw_os_error(result as i32)) }
    }

    pub fn open(what: &str) {
        run(&["rundll32.exe", "url.dll,FileProtocolHandler", what]);
    }

    pub fn run(words: &[&str]) {
        let words: Vec<String> = words.iter().map(|w| w.to_string()).collect();
        if let Err(err) = navi_core::moonlight::command(&words).spawn() {
            eprintln!("Could not start {}: {err}", words[0]);
        }
    }
}

pub use system::*;

#[cfg(all(test, target_os = "linux"))]
mod tests {
    #[test]
    fn starting_with_the_pc_copes_with_odd_file_names() {
        let entry = super::desktop_entry("/home/a b/100% \"Navi\".AppImage");
        assert!(entry.contains("\nExec=\"/home/a b/100%% \\\\\"Navi\\\\\".AppImage\" --quiet\n"), "{entry}");
    }
}
