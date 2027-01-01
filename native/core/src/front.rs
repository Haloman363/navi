//! Asks the system about windows: which game is played full screen, so its notes and quests can follow, and where
//! Moonlight's window is, so the drawing tools can lie over it. It never opens or touches the programs themselves.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// The inside of a window, in real pixels. front: that window or Navi's is the one in use.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub front: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Game {
    /// Stays the same when the title changes.
    pub id: String,
    pub title: String,
}

/// Full screen, but not games.
const IGNORED: &str = " explorer navi navi-companion electron moonlight sunshine steam steamwebhelper epicgameslauncher \
  galaxyclient playnite.fullscreenapp playnite.desktopapp lockapp searchhost searchapp shellexperiencehost \
  startmenuexperiencehost textinputhost chrome msedge firefox brave brave-browser opera vivaldi librewolf zen chromium \
  google-chrome microsoft-edge vlc mpv mpc-hc64 mpc-be64 kodi plex plexhtpc obs obs64 discord spotify teams ms-teams \
  zoom powerpnt acrobat code windowsterminal plasmashell kwin_x11 kwin_wayland spectacle ";

/// One program for many games: their windows are told apart by title.
fn shared(id: &str) -> bool {
    let exact = ["applicationframehost", "java", "javaw", "retroarch", "dolphin", "cemu", "ryujinx", "yuzu", "rpcs3", "xemu", "proton"];
    exact.contains(&id) || ["pcsx2", "ppsspp", "duckstation", "wine"].iter().any(|start| id.starts_with(start))
}

/// "ELDEN RING™" and "Minecraft* 1.21.4 - Singleplayer" without what is not their name.
fn clean_title(title: &str) -> String {
    let plain: String = title.chars().filter(|c| !"™®©".contains(*c) && !matches!(c, '\0'..='\u{1f}' | '\u{7f}')).collect();
    let version = |word: &str| {
        let parts: Vec<&str> = word.trim_start_matches(['v', 'V']).split('.').collect();
        let digits = |p: &str| p.starts_with(|c: char| c.is_ascii_digit());
        parts.len() > 1 && parts[0].bytes().all(|b| b.is_ascii_digit()) && digits(parts[0]) && digits(parts[1])
    };
    let mut words: Vec<&str> = plain.split_whitespace().collect();
    if let Some(at) = words.iter().skip(1).position(|w| version(w)) {
        words.truncate(at + 1);
        let last = &mut words[at];
        *last = last.strip_suffix('*').unwrap_or(last);
    }
    crate::check::cut16(words.join(" ").trim(), 80)
}

fn as_game(program: &str, title: &str) -> Option<Game> {
    let lower = program.to_lowercase();
    let id = crate::check::cut16(lower.strip_suffix(".exe").unwrap_or(&lower), 100);
    if id.is_empty() || IGNORED.contains(&format!(" {id} ")) {
        return None;
    }
    let title = Some(clean_title(title)).filter(|t| !t.is_empty()).unwrap_or_else(|| id.clone());
    Some(Game { id: if shared(&id) { format!("{id}:{title}") } else { id }, title })
}

/// Ends its thread when it is dropped.
pub struct Watch(Arc<AtomicBool>);

impl Drop for Watch {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

fn watch(name: &str, work: impl FnOnce(&dyn Fn() -> bool) + Send + 'static) -> Watch {
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    let spawned = std::thread::Builder::new().name(name.into()).spawn(move || work(&|| !stopped.load(Ordering::Relaxed)));
    if let Err(err) = spawned {
        eprintln!("Could not start {name}: {err}");
    }
    Watch(stop)
}

/// Calls on_game for as long as a game is in front.
pub fn watch_game(on_game: impl Fn(Game) + Send + 'static) -> Watch {
    watch("game", move |going| {
        let mut system = System::new();
        let mut last = String::new();
        while going() {
            let game = system.as_mut().and_then(System::front).and_then(|(program, title)| as_game(&program, &title));
            let id = game.as_ref().map(|g| g.id.clone()).unwrap_or_default();
            // Twice in a row, so that a loading window or a quick look at something else does not count.
            if let Some(game) = game.filter(|g| g.id == last) {
                on_game(game);
            }
            last = id;
            for _ in 0..30 {
                if going() {
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        }
    })
}

/// Calls on_place when something changes, and on_place(None) when the window is minimised or gone. pid is Moonlight's,
/// for Windows; own is the X11 id of the drawing window.
pub fn follow_window(pid: u32, own: u32, on_place: impl Fn(Option<Place>) + Send + 'static) -> Watch {
    watch("follow", move |going| {
        let mut system = System::new();
        let mut last = None;
        while going() {
            let place = system.as_mut().and_then(|s| s.stream(pid, own));
            if last != Some(place) {
                last = Some(place);
                on_place(place);
            }
            // Looking costs a few small questions. While there is nothing to follow, there is no hurry either.
            std::thread::sleep(Duration::from_millis(if place.is_some() { 16 } else { 150 }));
        }
    })
}

/// The window of Moonlight on this PC, as the system numbers it.
#[cfg(target_os = "linux")]
pub fn moonlight_window() -> Option<u32> {
    System::new()?.moonlight()
}
#[cfg(windows)]
pub fn moonlight_window() -> Option<isize> {
    windows::moonlight()
}

#[cfg(target_os = "linux")]
use linux::System;
#[cfg(windows)]
use windows::System;

#[cfg(target_os = "linux")]
mod linux {
    use super::Place;
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{Atom, AtomEnum, ConnectionExt, MapState, Window};
    use x11rb::rust_connection::RustConnection;

    x11rb::atom_manager! {
        Atoms: AtomsCookie {
            _NET_ACTIVE_WINDOW, _NET_WM_STATE, _NET_WM_STATE_FULLSCREEN, _NET_WM_NAME, }
    }

    // ponytail: sees X11 and XWayland windows, which is what Proton games use. A native Wayland game goes unnoticed, and
    // the helper picks it by hand.
    pub struct System {
        x: RustConnection,
        root: Window,
        atoms: Atoms,
        stream: Option<Window>,
    }

    /// "<PC> - Moonlight" is a stream, Moonlight's own window is just "Moonlight".
    pub fn is_stream(class: &str, title: &str) -> bool {
        class.to_lowercase().contains("moonlight") && title.ends_with(" - Moonlight")
    }

    impl System {
        pub fn new() -> Option<Self> {
            let (x, screen) = x11rb::connect(None).ok()?;
            let root = x.setup().roots[screen].root;
            let atoms = Atoms::new(&x).ok()?.reply().ok()?;
            Some(Self { x, root, atoms, stream: None })
        }

        fn property(&self, window: Window, name: Atom) -> Option<x11rb::protocol::xproto::GetPropertyReply> {
            self.x.get_property(false, window, name, AtomEnum::ANY, 0, 1024).ok()?.reply().ok()
        }

        fn text(&self, window: Window, name: Atom) -> String {
            self.property(window, name).map(|p| String::from_utf8_lossy(&p.value).into_owned()).unwrap_or_default()
        }

        fn active(&self) -> Option<Window> {
            self.property(self.root, self.atoms._NET_ACTIVE_WINDOW)?.value32()?.next().filter(|w| *w != 0)
        }

        fn title(&self, window: Window) -> String {
            let title = self.text(window, self.atoms._NET_WM_NAME);
            if title.is_empty() { self.text(window, AtomEnum::WM_NAME.into()) } else { title }
        }

        /// The program and the title of the window in front, when it fills the screen.
        pub fn front(&mut self) -> Option<(String, String)> {
            let window = self.active()?;
            let full = self.property(window, self.atoms._NET_WM_STATE)?.value32()?.any(|a| a == self.atoms._NET_WM_STATE_FULLSCREEN);
            let class = full.then(|| self.text(window, AtomEnum::WM_CLASS.into()))?;
            let program = class.trim_end_matches('\0').rsplit('\0').next()?.to_owned();
            Some((program, self.title(window)))
        }

        /// A stream of Moonlight, else its menu. Never the whole desktop.
        pub fn moonlight(&mut self) -> Option<Window> {
            let mut found = Vec::new();
            self.streams(self.root, 2, &mut found);
            found.into_iter().max().map(|(_, window)| window)
        }

        fn place(&self, window: Window) -> Option<(i32, i32, u32, u32)> {
            // All asked at once, so that it takes one way there and back.
            let state = self.x.get_window_attributes(window).ok()?;
            let size = self.x.get_geometry(window).ok()?;
            let corner = self.x.translate_coordinates(window, self.root, 0, 0).ok()?;
            let (state, size, corner) = (state.reply().ok()?, size.reply().ok()?, corner.reply().ok()?);
            (state.map_state == MapState::VIEWABLE).then(|| (corner.dst_x.into(), corner.dst_y.into(), size.width.into(), size.height.into()))
        }

        fn streams(&self, window: Window, depth: u8, out: &mut Vec<(u32, Window)>) {
            let Some(tree) = self.x.query_tree(window).ok().and_then(|c| c.reply().ok()) else { return };
            for child in tree.children {
                if is_stream(&self.text(child, AtomEnum::WM_CLASS.into()), &self.title(child)) {
                    if let Some((_, _, w, h)) = self.place(child).filter(|p| p.2 * p.3 >= 200 * 150) {
                        out.push((w * h, child));
                    }
                } else if depth > 0 {
                    self.streams(child, depth - 1, out); // inside its frame
                }
            }
        }

        pub fn stream(&mut self, _pid: u32, own: u32) -> Option<Place> {
            let place = self.stream.and_then(|w| self.place(w)).or_else(|| {
                let mut found = Vec::new();
                self.streams(self.root, 2, &mut found);
                self.stream = found.into_iter().max().map(|(_, window)| window);
                self.place(self.stream?)
            });
            let (x, y, width, height) = place?;
            // A Wayland program does not show here, so then neither is in front.
            let front = self.active().is_some_and(|a| Some(a) == self.stream || a == own);
            Some(Place { x, y, width, height, front })
        }
    }
}

#[cfg(windows)]
mod windows {
    use super::Place;
    use std::mem::zeroed;
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::{ClientToScreen, GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::WindowsAndMessaging::*;

    pub struct System;

    fn process_of(window: HWND) -> u32 {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(window, &mut pid) };
        pid
    }

    fn program(pid: u32) -> Option<String> {
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let mut name = [0u16; 1024];
            let mut len = name.len() as u32;
            let ok = QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut len);
            CloseHandle(process);
            let path = (ok != 0).then(|| String::from_utf16_lossy(&name[..len as usize]))?;
            path.rsplit('\\').next().map(str::to_owned)
        }
    }

    struct Search {
        pid: u32,
        best: Option<Place>,
    }

    unsafe extern "system" fn each(window: HWND, search: LPARAM) -> BOOL {
        let search = unsafe { &mut *(search as *mut Search) };
        unsafe {
            let (mut inside, mut corner): (RECT, POINT) = (zeroed(), zeroed());
            if process_of(window) != search.pid || IsWindowVisible(window) == 0 || IsIconic(window) != 0 || GetClientRect(window, &mut inside) == 0 || ClientToScreen(window, &mut corner) == 0 {
                return 1;
            }
            let (width, height) = (inside.right as u32, inside.bottom as u32);
            if width >= 200 && height >= 150 && search.best.is_none_or(|b| width * height > b.width * b.height) {
                search.best = Some(Place { x: corner.x, y: corner.y, width, height, front: false });
            }
        }
        1
    }

    /// "Moonlight" is its menu, "Living room - Moonlight" a stream, which goes first.
    pub fn moonlight() -> Option<isize> {
        unsafe extern "system" fn each(window: HWND, found: LPARAM) -> BOOL {
            let found = unsafe { &mut *(found as *mut (isize, isize)) };
            let title = title(window);
            if unsafe { IsWindowVisible(window) } != 0 && program(process_of(window)).is_some_and(|p| p.eq_ignore_ascii_case("moonlight.exe")) {
                if title.ends_with(" - Moonlight") {
                    found.0 = window as isize;
                } else if title == "Moonlight" {
                    found.1 = window as isize;
                }
            }
            1
        }
        let mut found = (0isize, 0isize);
        unsafe { EnumWindows(Some(each), &mut found as *mut _ as LPARAM) };
        [found.0, found.1].into_iter().find(|w| *w != 0)
    }

    fn title(window: HWND) -> String {
        let mut title = [0u16; 256];
        let len = unsafe { GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32) }.max(0) as usize;
        String::from_utf16_lossy(&title[..len])
    }

    impl System {
        pub fn new() -> Option<Self> {
            Some(Self)
        }

        /// A window without a title bar that covers its whole monitor: its program and its title.
        pub fn front(&mut self) -> Option<(String, String)> {
            unsafe {
                let window = GetForegroundWindow();
                let (mut size, mut monitor): (RECT, MONITORINFO) = (zeroed(), zeroed());
                monitor.cbSize = size_of::<MONITORINFO>() as u32;
                if window.is_null() || GetWindowRect(window, &mut size) == 0 || GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &mut monitor) == 0 {
                    return None;
                }
                let screen = monitor.rcMonitor;
                let bare = GetWindowLongW(window, GWL_STYLE) as u32 & WS_CAPTION != WS_CAPTION;
                if !bare || size.left > screen.left || size.top > screen.top || size.right < screen.right || size.bottom < screen.bottom {
                    return None;
                }
                Some((program(process_of(window))?, title(window)))
            }
        }

        pub fn stream(&mut self, pid: u32, _own: u32) -> Option<Place> {
            let mut search = Search { pid, best: None };
            unsafe { EnumWindows(Some(each), &mut search as *mut Search as LPARAM) };
            let front = process_of(unsafe { GetForegroundWindow() });
            search.best.map(|place| Place { front: front == pid || front == std::process::id(), ..place })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_loses_what_is_not_the_name_of_the_game() {
        for (title, name) in [("ELDEN RING™", "ELDEN RING"), ("Minecraft* 1.21.4 - Singleplayer", "Minecraft"), ("Portal 2", "Portal 2"), ("  Hades\u{7} II ", "Hades II"), ("Test Quest v1.2.3", "Test Quest"), ("", "")] {
            assert_eq!(clean_title(title), name);
        }
    }

    #[test]
    fn browsers_are_no_games_and_shared_programs_go_by_title() {
        let game = |id: &str, title: &str| Some(Game { id: id.into(), title: title.into() });
        assert_eq!(as_game("chrome", "A video"), None);
        assert_eq!(as_game("Navi.exe", "Navi"), None);
        assert_eq!(as_game("", "x"), None);
        assert_eq!(as_game("eldenring.exe", "ELDEN RING™"), game("eldenring", "ELDEN RING"));
        assert_eq!(as_game("steam_app_620", ""), game("steam_app_620", "steam_app_620"));
        assert_eq!(as_game("javaw", "Minecraft 1.21.4"), game("javaw:Minecraft", "Minecraft"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_stream_is_told_from_moonlights_other_windows() {
        assert!(linux::is_stream("moonlight\0moonlight\0", "den \"x\" - Moonlight"));
        assert!(!linux::is_stream("moonlight\0com.moonlight_stream.Moonlight\0", "Moonlight"));
        assert!(!linux::is_stream("chrome\0Chrome\0", "How to use it - Moonlight"));
    }
}
