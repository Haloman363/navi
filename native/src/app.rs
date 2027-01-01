//! Navi itself. One task owns everything and takes one message at a time, so nothing needs a lock. Whatever takes long
//! runs beside it and sends its result back as a message.
use navi_core::find::{self, Link, Trusted};
use navi_core::front::{self, Place, Watch};
use navi_core::server::{self, Event, Server};
use navi_core::store::{random_hex, Store};
use navi_core::{anticheat, capture, check, journal, moonlight};
use serde_json::{json, Map, Value};
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::async_runtime::spawn;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tokio::sync::{mpsc, oneshot};

use crate::{pad, platform};

type Object = Map<String, Value>;
type Reply = Option<oneshot::Sender<Value>>;

const STOP_FIRST: &str = "Stop the stream first.";
const NO_MOONLIGHT: &str = "Moonlight was not found on this PC.";
const BACKGROUND: tauri::window::Color = tauri::window::Color(0x16, 0x19, 0x18, 0xff);
// Windows gives a window that is not in front what the game leaves over: marks came up to 0.4 s late.
const BROWSER_ARGS: &str = "--disable-renderer-backgrounding --disable-backgrounding-occluded-windows \
  --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,UseEcoQoSForBackgroundProcess,CalculateNativeWinOcclusion";

pub struct Start {
    pub quiet: bool,
    pub guide: bool,
    pub link: Option<String>,
}

pub enum Msg {
    /// An action of Navi's own window, or with a colon, a next step of the app.
    Home(String, Value, Reply),
    /// From the drawing page: the window it is in, what it wants, and with what.
    Tool(String, String, Value),
    Menu(String),
    Key(&'static str),
    Pad(&'static str),
    Server(Event),
    Stream(u64, moonlight::Event),
    Place(String, Option<Place>),
    /// Moonlight's window has not been found in time.
    Lost(String),
    /// The anti-cheat that is running; None when that could not be found out.
    Look(Option<Option<&'static str>>),
    Game(front::Game),
    Screen(usize, usize),
    Closed(String),
    NoWindows,
    Again,
}

struct Player {
    server: Server,
    second: bool,
    code: String,
    code_status: &'static str, // how the last code ended, if it did
    adding: bool,              // showing the way in for a new helper
    safe_name: Option<&'static str>,
    clear_checks: u32,
    screen: (f64, f64),
    following: Vec<Box<dyn Send>>, // the game and the controller; they end when dropped
    looking: Option<tauri::async_runtime::JoinHandle<()>>,
    waiting: Vec<&'static str>, // what to do as soon as the overlay is there
    alone: u32,                 // how often nobody was watching, looking every 10 s
}

impl Player {
    fn perform(&self, what: &str) {
        match what {
            "pause" => self.server.set_paused(!self.server.paused()),
            "journal" => self.server.keep_moment(),
            "demo" => drop(self.server.demo()),
            kind => self.server.reply(kind),
        }
    }
}

struct Stream {
    id: u64,
    moonlight: moonlight::Stream,
    ready: bool,
    again: bool,
    stopped: bool, // on purpose
}

struct Guide {
    label: String,
    win: WebviewWindow,
    controlling: bool, // their PC, with the helper's own mouse
    follow: Option<Watch>,
    found: bool,
    away: bool, // hidden together with Moonlight, not by the helper
}

#[derive(PartialEq)]
enum Item {
    Do(&'static str, String, bool),
    Check(String, String, bool),
    Sub(&'static str, Vec<Item>),
    Line,
}

pub struct App {
    h: AppHandle,
    post: mpsc::UnboundedSender<Msg>,
    store: Store,
    role: Option<&'static str>,
    page: String,
    touring: bool,
    error: String,
    player: Option<Player>,
    // The helper's side. saved: { link, name, trusted, known, device, app, size, rate, windowed, moonlight }
    saved: Object,
    finding: bool,
    stream: Option<Stream>,
    guide: Option<Guide>,
    drawing_only: bool, // opened with a link, just to draw
    count: u64,
    tray: Option<TrayIcon>,
    menu: Vec<Item>,
    clipboard: Option<arboard::Clipboard>, // kept, because on Linux its contents go with it
}

fn word<'a>(from: &'a Value, name: &str) -> &'a str {
    from.get(name).and_then(Value::as_str).unwrap_or_default()
}

fn fail(text: impl Into<String>) -> Value {
    json!({ "error": text.into() })
}

impl App {
    pub async fn run(h: AppHandle, post: mpsc::UnboundedSender<Msg>, mut inbox: mpsc::UnboundedReceiver<Msg>, start: Start) {
        // The same folder as before, so that notes, quests and trusted PCs are still there.
        let dir = std::env::var_os("NAVI_DATA").map(PathBuf::from).or_else(|| Some(h.path().config_dir().ok()?.join("navi-companion")));
        let store = Store(dir);
        let mut saved = store.object("guide.json");
        if !saved.get("device").and_then(Value::as_str).is_some_and(check::device) {
            saved.insert("device".into(), random_hex(8).into());
        }
        let one = Value::Object(saved.clone()); // from when only one PC was kept
        let known: Vec<Value> = match saved.get("known").and_then(Value::as_array) {
            Some(known) => known.clone(),
            None => vec![one],
        };
        let known: Vec<Value> = known
            .iter()
            .filter(|k| Link::parse(word(k, "link")).is_some())
            .map(|k| json!({ "link": k["link"], "name": if word(k, "name").is_empty() { "Their PC" } else { word(k, "name") }, "trusted": k["trusted"] == true }))
            .collect();
        saved.insert("known".into(), known.into());

        let mut app = App {
            h,
            post,
            store,
            role: None,
            page: String::new(),
            touring: false,
            error: String::new(),
            player: None,
            saved,
            finding: false,
            stream: None,
            guide: None,
            drawing_only: false,
            count: 0,
            tray: None,
            menu: Vec::new(),
            clipboard: None,
        };
        app.start(start).await;
        while let Some(message) = inbox.recv().await {
            app.handle(message).await;
        }
    }

    // ---- What is remembered

    fn role_file(&self) -> Object {
        self.store.object("role.json")
    }

    fn welcomed(&self, role: &str) -> bool {
        self.role_file().get("welcomed").is_some_and(|w| w[role] == true)
    }

    fn set_role(&self, role: &str) {
        let mut all = self.role_file();
        all.insert("role".into(), role.into());
        self.store.save("role.json", &all.into());
    }

    fn set_welcomed(&self, role: &str) {
        let mut all = self.role_file();
        let mut welcomed = all.get("welcomed").and_then(Value::as_object).cloned().unwrap_or_default();
        welcomed.insert(role.into(), true.into());
        all.insert("welcomed".into(), welcomed.into());
        self.store.save("role.json", &all.into());
    }

    fn save_setting(&self, name: &str, value: Value) {
        let mut all = self.store.object("settings.json");
        all.insert(name.into(), value);
        self.store.save("settings.json", &all.into());
    }

    fn save(&mut self, change: Value) {
        if let Value::Object(change) = change {
            self.saved.extend(change);
        }
        // The link of this PC's own second-screen mode is not the one to come back to.
        if !self.saved_word("link").starts_with("http://127.0.0.1:") {
            self.store.save("guide.json", &Value::Object(self.saved.clone()));
        }
    }

    fn saved_word(&self, name: &str) -> &str {
        self.saved.get(name).and_then(Value::as_str).unwrap_or_default()
    }

    fn link(&self) -> Option<Link> {
        Link::parse(self.saved_word("link"))
    }

    fn known(&self) -> Vec<Value> {
        self.saved.get("known").and_then(Value::as_array).cloned().unwrap_or_default()
    }

    // ---- Starting and changing sides

    async fn start(&mut self, start: Start) {
        let role = self.role_file();
        let role = role.get("role").and_then(Value::as_str);
        let second = self.store.object("settings.json").get("second") == Some(&Value::Bool(true));
        if !start.guide && (second || (role == Some("player") && self.welcomed("player"))) {
            return self.become_player(second, !start.quiet && !platform::is_gamescope()).await;
        }
        self.helper_page();
        // Whoever has not had the introduction gets it from the start, even if an older Navi knows their role.
        self.role = (start.guide || (role == Some("helper") && !self.touring)).then_some("helper");
        let Some(link) = start.link else {
            if !(start.quiet && self.role.is_some()) {
                self.show_home("");
            }
            return self.update_tray();
        };
        match Link::parse(&link) {
            None => self.show_home("That pairing link is not right. It looks like http://192.168.1.20:47800/#…"),
            Some(link) => {
                self.drawing_only = true;
                let host = link.host.clone();
                self.pair_with(&link.to_string(), &host, false);
                self.open_guide(true, None, None);
            }
        }
    }

    fn helper_page(&mut self) {
        let paired = self.link().is_some();
        self.page = if paired { "watch" } else { "connection" }.into();
        self.touring = !paired && !self.welcomed("helper");
    }

    async fn become_player(&mut self, second: bool, show: bool) {
        let first_time = !self.store.0.as_ref().is_some_and(|d| d.join("token").exists());
        let size = self.h.primary_monitor().ok().flatten().map(|m| m.size().to_logical::<f64>(m.scale_factor()));
        let screen = size.filter(|_| !second).map_or((1920.0, 1080.0), |s| (s.width, s.height));
        let post = self.post.clone();
        let last_size = Arc::new(Mutex::new((0, 0)));
        let picture = move |max: usize, quality: u8| {
            let (post, last_size) = (post.clone(), last_size.clone());
            async move {
                if !second {
                    return capture::screen(max, quality).await;
                }
                let (size, jpeg) = capture::moonlight(max, quality).await?;
                if std::mem::replace(&mut *last_size.lock().unwrap(), size) != size {
                    let _ = post.send(Msg::Screen(size.0, size.1));
                }
                Some(jpeg)
            }
        };
        let (frame, moment, folder) = (picture.clone(), picture, self.journal());
        let options = server::Options {
            store: self.store.clone(),
            get_frame: Some(Arc::new(move || Box::pin(frame(1280, 70)))),
            save_moment: Some(Arc::new(move |text, game| {
                let (jpeg, folder) = (moment(usize::MAX, 90), folder.clone());
                Box::pin(async move {
                    let Some(jpeg) = jpeg.await else { return false };
                    let add = move || journal::add(&folder, &jpeg, &text, &game, &journal::now());
                    match tokio::task::spawn_blocking(add).await {
                        Ok(Ok(_)) => true,
                        Ok(Err(err)) => {
                            eprintln!("Could not save the moment: {err}");
                            false
                        }
                        Err(_) => false,
                    }
                })
            })),
            screen,
            second_screen: second,
            ..Default::default()
        };
        let (server, mut events) = match Server::start(options).await {
            Ok(started) => started,
            Err(err) => {
                let text = match err.kind() {
                    std::io::ErrorKind::AddrInUse => "Port 47800 is already in use. Close the other Navi and try again.".into(),
                    _ => format!("Navi could not start: {err}"),
                };
                let h = self.h.clone();
                return self.h.dialog().message(text).title("Navi").show(move |_| h.exit(1));
            }
        };
        let post = self.post.clone();
        spawn(async move {
            while let Some(event) = events.recv().await {
                let _ = post.send(Msg::Server(event));
            }
        });
        self.role = Some("player");
        self.touring = !second && !self.welcomed("player");
        self.page = "helpers".into();
        self.player = Some(Player {
            server,
            second,
            code: String::new(),
            code_status: "",
            adding: false,
            safe_name: None,
            clear_checks: 0,
            screen,
            following: Vec::new(),
            looking: None,
            waiting: Vec::new(),
            alone: 0,
        });
        if second {
            self.player_keys();
        } else {
            // Look before the overlay opens for the first time.
            let found = tokio::task::spawn_blocking(anticheat::check).await;
            self.look(found.ok().and_then(Result::ok));
            let post = self.post.clone();
            let looking = spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(10)).await;
                    let found = tokio::task::spawn_blocking(anticheat::check).await.ok().and_then(Result::ok);
                    if post.send(Msg::Look(found)).is_err() {
                        return;
                    }
                }
            });
            self.player.as_mut().unwrap().looking = Some(looking);
        }
        self.update_tray();
        // Whoever opens Navi wants to see it. In Steam's game mode it would cover the game.
        if first_time || show {
            self.go_to("helpers");
            self.show_home("");
        }
    }

    async fn leave_player(&mut self) {
        let Some(player) = self.player.take() else { return };
        if let Some(looking) = player.looking {
            looking.abort();
        }
        let _ = self.h.global_shortcut().unregister_all();
        self.close_overlay();
        self.close_guide();
        player.server.close().await;
    }

    /// Second-screen mode: Navi runs on the helper's PC, and the player looks at a phone or tablet.
    async fn set_second(&mut self, second: bool) {
        self.leave_player().await;
        self.save_setting("second", second.into());
        if second || (self.role_file().get("role").is_some_and(|r| r == "player")) {
            self.become_player(second, true).await;
        } else {
            self.become_helper().await;
        }
    }

    async fn become_helper(&mut self) {
        self.set_role("helper");
        if self.player.as_ref().is_some_and(|p| p.second) {
            self.leave_player().await;
            self.save_setting("second", false.into());
        }
        self.leave_player().await;
        self.role = Some("helper");
        self.helper_page();
        self.show_home("");
    }

    async fn quit(&mut self) {
        if let Some(stream) = &self.stream {
            stream.moonlight.stop();
            tokio::time::sleep(Duration::from_millis(300)).await; // so that it hears of it
        }
        self.leave_player().await;
        self.h.exit(0);
    }

    // ---- Messages

    async fn handle(&mut self, message: Msg) {
        match message {
            Msg::Home(action, arg, reply) => self.action(&action, arg, reply).await,
            Msg::Tool(from, action, arg) => {
                if self.guide.as_ref().is_some_and(|g| g.label == from) {
                    self.tool(&action, arg);
                }
            }
            Msg::Menu(id) => self.chosen(&id).await,
            Msg::Key("draw") => match &self.guide {
                Some(g) if g.controlling || !g.win.is_visible().unwrap_or(false) => self.show_again(),
                Some(g) => drop(g.win.hide()),
                None => {}
            },
            Msg::Key(what) => self.on_screen(what),
            Msg::Pad(kind) => {
                if self.player.as_ref().is_some_and(|p| p.server.settings()["pad"] == true) {
                    self.on_screen(kind);
                }
            }
            Msg::Server(event) => self.server_event(event),
            Msg::Stream(id, event) => self.stream_event(id, event).await,
            Msg::Place(label, place) => self.place(&label, place),
            Msg::Lost(label) => {
                // Not every system tells. Then the tools cover the screen, and are lined up with the picture by hand.
                if self.guide.as_ref().is_some_and(|g| g.label == label && !g.found) {
                    self.open_guide(true, None, None);
                }
            }
            Msg::Look(found) => {
                self.look(found);
                self.check_screen();
                self.close_idle_overlay();
            }
            Msg::Game(game) => {
                if let Some(p) = &self.player {
                    p.server.set_seen_game(&game.id, &game.title);
                }
            }
            Msg::Screen(w, h) => {
                if let Some(p) = &self.player {
                    p.server.set_screen(w as f64, h as f64);
                }
            }
            Msg::Closed(label) => self.closed(&label).await,
            // The player's side goes on in the tray.
            Msg::NoWindows => {
                if self.player.is_none() && self.stream.is_none() && self.guide.is_none() && self.home().is_none() {
                    self.quit().await;
                }
            }
            Msg::Again => {
                if self.player.is_some() { self.show_player_home("") } else { self.show_again() }
            }
        }
    }

    fn server_event(&mut self, event: Event) {
        match event {
            Event::Visible(on) => {
                let Some(overlay) = self.h.get_webview_window("overlay") else { return };
                if on {
                    let _ = overlay.show();
                    platform::mark_gamescope(&overlay);
                } else {
                    let _ = overlay.hide();
                }
            }
            Event::State => {
                if self.player.as_ref().is_some_and(|p| !p.server.guides().is_empty()) {
                    self.open_overlay();
                }
                self.send_state();
            }
            Event::Overlay => {
                if let Some(p) = &mut self.player {
                    for what in std::mem::take(&mut p.waiting) {
                        p.perform(what);
                    }
                }
            }
            Event::Settings | Event::Paused(_) => self.update_tray(),
            Event::Pairing(why) => {
                // Old numbers make way for new ones, for as long as somebody may be reading them.
                if why == "expired" && self.home().is_some() {
                    self.new_code();
                } else if let Some(p) = &mut self.player {
                    (p.code, p.code_status) = (String::new(), why);
                }
                self.send_state();
            }
        }
    }

    /// Closes everything an anti-cheat might object to while one is running.
    fn look(&mut self, found: Option<Option<&'static str>>) {
        let (Some(p), Some(found)) = (self.player.as_mut().filter(|p| !p.second), found) else { return };
        let safe = p.server.settings()["safe"] == true;
        let found = found.filter(|_| safe);
        p.clear_checks = if found.is_some() { 0 } else { p.clear_checks + 1 };
        let first = p.looking.is_none();
        // A restart of the game is not the end of it.
        let waiting = found.is_none() && p.safe_name.is_some() && safe && p.clear_checks < 2;
        if (found == p.safe_name || waiting) && !first {
            return;
        }
        p.safe_name = found;
        p.server.set_blocked(found);
        p.following.clear();
        if found.is_some() {
            let _ = self.h.global_shortcut().unregister_all();
            self.close_overlay();
        } else {
            let (game, pad) = (self.post.clone(), self.post.clone());
            p.following.push(Box::new(front::watch_game(move |g| drop(game.send(Msg::Game(g))))));
            p.following.push(Box::new(pad::listen(move |kind| drop(pad.send(Msg::Pad(kind))))));
            self.player_keys();
            self.server_event(Event::State); // somebody may be watching already
        }
        self.update_tray();
    }

    /// The overlay is a browser, the biggest part of Navi by far. So it is there only while somebody helps, or when
    /// there is something to answer.
    fn on_screen(&mut self, what: &'static str) {
        let Some(p) = &mut self.player else { return };
        if p.second || !p.server.open() || self.h.get_webview_window("overlay").is_some() {
            return p.perform(what);
        }
        p.alone = 0;
        p.waiting.push(what);
        self.open_overlay();
    }

    /// A minute after the last helper left: one who drops off for a moment finds everything as it was.
    fn close_idle_overlay(&mut self) {
        let Some(p) = &mut self.player else { return };
        p.alone = if p.server.guides().is_empty() { p.alone + 1 } else { 0 };
        if p.alone >= 6 {
            self.close_overlay();
        }
    }

    fn keys(&self, all: &[(&str, &'static str)]) {
        for (keys, name) in all {
            let (post, name) = (self.post.clone(), *name);
            let pressed = self.h.global_shortcut().on_shortcut(*keys, move |_, _, event| {
                if event.state == ShortcutState::Pressed {
                    let _ = post.send(Msg::Key(name));
                }
            });
            if let Err(err) = pressed {
                eprintln!("Could not use {keys}: {err}");
            }
        }
    }

    fn player_keys(&self) {
        self.keys(&[("ctrl+alt+J", "journal"), ("ctrl+alt+N", "pause")]);
        if self.player.as_ref().is_some_and(|p| !p.second) {
            self.keys(&[("ctrl+alt+H", "help"), ("ctrl+alt+G", "ok"), ("ctrl+alt+A", "again"), ("ctrl+alt+W", "where")]);
        }
    }

    // ---- Windows

    fn home(&self) -> Option<WebviewWindow> {
        self.h.get_webview_window("home")
    }

    fn closed_later(&self, win: &WebviewWindow) {
        let (post, label) = (self.post.clone(), win.label().to_owned());
        win.on_window_event(move |event| {
            if let WindowEvent::Destroyed = event {
                let _ = post.send(Msg::Closed(label.clone()));
            }
        });
    }

    async fn closed(&mut self, label: &str) {
        if label == "home" {
            if let Some(p) = &self.player {
                p.server.close_pairing();
            }
        }
        if self.guide.as_ref().is_none_or(|g| g.label != label) {
            return;
        }
        self.guide = None;
        if self.player.is_some() {
            return;
        }
        let _ = self.h.global_shortcut().unregister_all();
        match &mut self.stream {
            Some(stream) => stream.moonlight.stop(), // the end of it brings the launcher back
            None if self.drawing_only => self.quit().await,
            None => self.show_home(""),
        }
    }

    /// Navi's own window, the same for the player and the helper.
    fn show_home(&mut self, error: &str) {
        self.error = error.to_owned();
        if !error.is_empty() && self.player.is_none() {
            self.page = if self.link().is_some() { "watch" } else { "connection" }.into();
        }
        self.update_tray();
        if let Some(win) = self.home() {
            self.send_state();
            let _ = win.show();
            let _ = win.set_focus();
            return;
        }
        let bridge = "window.home={call:(action,arg)=>window.__TAURI_INTERNALS__.invoke('home',{action,arg:arg===undefined?null:arg}),\
            onState:(f)=>{window.__naviState=f}};window.close=()=>{window.home.call('close')};";
        let built = WebviewWindowBuilder::new(&self.h, "home", WebviewUrl::App("home.html".into()))
            .title("Navi")
            .inner_size(880.0, 620.0)
            .min_inner_size(720.0, 520.0)
            .background_color(BACKGROUND)
            .additional_browser_args(BROWSER_ARGS)
            .initialization_script(bridge)
            .on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
            .build();
        match built {
            Ok(win) => self.closed_later(&win),
            Err(err) => eprintln!("Could not open the window: {err}"),
        }
    }

    fn show_player_home(&mut self, page: &str) {
        if !page.is_empty() || self.home().is_none() {
            self.go_to(if page.is_empty() { "helpers" } else { page });
        }
        self.show_home("");
    }

    fn open_overlay(&mut self) {
        let Some(p) = self.player.as_ref().filter(|p| !p.second && p.safe_name.is_none()) else { return };
        if self.h.get_webview_window("overlay").is_some() {
            return;
        }
        let url = format!("http://127.0.0.1:{}/overlay#{}", p.server.port(), p.server.token());
        let origin = format!("http://127.0.0.1:{}", p.server.port());
        let Ok(Some(monitor)) = self.h.primary_monitor() else { return };
        // The controller is pad.rs's.
        let script = "Object.defineProperty(navigator,'getGamepads',{value:undefined});";
        let built = WebviewWindowBuilder::new(&self.h, "overlay", WebviewUrl::External(url.parse().expect("a plain address")))
            .title("Navi")
            .visible(false)
            .transparent(true)
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .focused(false)
            .focusable(false)
            .additional_browser_args(BROWSER_ARGS)
            .initialization_script(script)
            .on_navigation(move |url| url.origin().ascii_serialization() == origin)
            .on_page_load(|_, _| platform::come_first())
            .build();
        match built {
            Err(err) => eprintln!("Could not open the overlay: {err}"),
            Ok(win) => {
                platform::above_all(&win);
                let _ = win.set_ignore_cursor_events(true);
                let _ = win.set_position(*monitor.position());
                let _ = win.set_size(*monitor.size());
                platform::mark_gamescope(&win);
            }
        }
    }

    fn close_overlay(&self) {
        if let Some(win) = self.h.get_webview_window("overlay") {
            let _ = win.destroy();
        }
    }

    /// The system has no word for a screen that changes, so this looks now and then.
    fn check_screen(&mut self) {
        let (Some(p), Ok(Some(monitor))) = (&mut self.player, self.h.primary_monitor()) else { return };
        let size = monitor.size().to_logical::<f64>(monitor.scale_factor());
        if p.second || p.screen == (size.width, size.height) {
            return;
        }
        p.screen = (size.width, size.height);
        p.server.set_screen(size.width, size.height);
        if let Some(win) = self.h.get_webview_window("overlay") {
            let _ = win.set_position(*monitor.position());
            let _ = win.set_size(*monitor.size());
        }
    }

    fn close_guide(&mut self) {
        if let Some(guide) = self.guide.take() {
            let _ = guide.win.destroy();
        }
    }

    /// The drawing page, over everything or in a window. size: the stream's, when Navi started it. pid: that Moonlight,
    /// when it has a window of its own to follow.
    fn open_guide(&mut self, over: bool, size: Option<(u32, u32)>, pid: Option<u32>) {
        let own = self.player.as_ref().map(|p| Link { host: "127.0.0.1".into(), port: p.server.port(), token: p.server.token().into() });
        let Some(link) = own.or_else(|| self.link()) else { return };
        if self.player.is_none() {
            let _ = self.h.global_shortcut().unregister_all();
        }
        self.close_guide();
        self.count += 1;
        let label = format!("guide{}", self.count);
        let origin = link.origin();
        let query = match (over, size) {
            (true, Some((w, h))) => format!("?over=1&stream={w}x{h}"),
            (true, None) => "?over=1".into(),
            _ => String::new(),
        };
        let here = self.home().and_then(|w| w.current_monitor().ok().flatten()).or_else(|| self.h.primary_monitor().ok().flatten());
        let several = self.h.available_monitors().is_ok_and(|m| m.len() > 1);
        let allowed = origin.clone();
        let Ok(url) = format!("{origin}/{query}#{}", link.token).parse() else { return };
        let mut builder = WebviewWindowBuilder::new(&self.h, &label, WebviewUrl::External(url))
            .title("Navi")
            .additional_browser_args(BROWSER_ARGS)
            .on_navigation(move |url| url.origin().ascii_serialization() == allowed);
        if over {
            // Only this page, only in this window, and only the one command.
            let may = tauri::ipc::CapabilityBuilder::new(&label).window(&label).local(false).remote(format!("{origin}/*")).permission("allow-tool");
            if let Err(err) = self.h.add_capability(may) {
                eprintln!("The drawing page gets no buttons of Navi's: {err}");
            }
            let script = format!(
                "if(window.top===window){{const t=(action,arg=null)=>window.__TAURI_INTERNALS__.invoke('tool',{{action,arg}});\
                 window.naviApp={{streaming:{},monitors:{},control:(p)=>t('control',p),onDraw:(f)=>{{window.__naviDraw=f}},tools:(a)=>t(String(a))}};\
                 window.close=()=>t('close');}}",
                size.is_some(),
                pid.is_none() && several
            );
            builder = builder.initialization_script(script).transparent(true).decorations(false).shadow(false).skip_taskbar(pid.is_some()).always_on_top(pid.is_none()).visible(pid.is_none());
        } else {
            builder = builder.inner_size(1200.0, 800.0).background_color(BACKGROUND);
        }
        let win = match builder.build() {
            Ok(win) => win,
            Err(err) => return self.show_home(&format!("Could not open the drawing tools: {err}")),
        };
        self.closed_later(&win);
        if over && pid.is_none() {
            if let Some(monitor) = here {
                let _ = win.set_position(*monitor.position());
            }
            let _ = win.set_fullscreen(true);
        }
        if let Some(home) = self.home() {
            let _ = home.hide();
        }
        let follow = pid.map(|pid| {
            let (post, name) = (self.post.clone(), label.clone());
            let lost = Msg::Lost(label.clone());
            let later = self.post.clone();
            spawn(async move {
                tokio::time::sleep(Duration::from_secs(8)).await;
                let _ = later.send(lost);
            });
            front::follow_window(pid, platform::id(&win).unwrap_or_default() as u32, move |place| drop(post.send(Msg::Place(name.clone(), place))))
        });
        if over && pid.is_none() {
            // An active full-screen window outranks "always on top", and Moonlight takes the focus as it opens.
            // So the tools ask for it, now and until the stream has settled.
            let win = win.clone();
            spawn(async move {
                for _ in 0..8 {
                    tokio::time::sleep(Duration::from_millis(400)).await;
                    if win.is_visible().unwrap_or(false) && !win.is_focused().unwrap_or(true) {
                        let _ = win.set_focus();
                    }
                }
            });
        }
        self.guide = Some(Guide { label, win, controlling: false, follow, found: false, away: false });
        if over {
            self.keys(&[("ctrl+alt+D", "draw")]);
        }
        self.update_tray();
    }

    /// Keeps the drawing window over Moonlight's window.
    fn place(&mut self, label: &str, place: Option<Place>) {
        let Some(g) = self.guide.as_mut().filter(|g| g.label == label && g.follow.is_some()) else { return };
        let Some(place) = place else {
            if g.found && g.win.is_visible().unwrap_or(false) {
                g.away = true;
                let _ = g.win.hide();
            }
            return;
        };
        let put = |win: &WebviewWindow| {
            let _ = win.set_size(PhysicalSize::new(place.width, place.height));
            let _ = win.set_position(PhysicalPosition::new(place.x, place.y));
        };
        put(&g.win);
        let _ = g.win.set_always_on_top(place.front); // or it would cover other programs
        if !g.found || g.away {
            let first = !std::mem::replace(&mut g.found, true);
            g.away = false;
            let _ = g.win.show();
            if first {
                let _ = g.win.set_focus();
            }
            put(&g.win); // some desktops choose a place of their own for a window that has just opened
        }
    }

    fn show_again(&mut self) {
        let Some(g) = &self.guide else { return self.show_home("") };
        let _ = g.win.show();
        if g.controlling {
            self.control(&Value::Null);
            if let Some(g) = &self.guide {
                let _ = g.win.eval("window.__naviDraw&&window.__naviDraw()");
            }
        }
    }

    /// While the helper controls their PC, the window is cut down to its bar, and Moonlight gets the mouse everywhere else.
    fn control(&mut self, parts: &Value) {
        let Some(g) = &mut self.guide else { return };
        let scale = g.win.scale_factor().unwrap_or(1.0);
        let part = |p: &Value| {
            let n = |name: &str| p.get(name)?.as_f64().filter(|n| n.abs() < 20_000.0).map(|n| n * scale);
            let (x, y, w, h) = (n("x")?, n("y")?, n("width")?, n("height")?);
            Some(Place { x: x.floor() as i32, y: y.floor() as i32, width: w.ceil() as u32, height: h.ceil() as u32, front: false })
        };
        let parts: Vec<Place> = parts.as_array().into_iter().flatten().filter_map(part).take(10).collect();
        platform::shape(&g.win, &parts);
        if g.controlling && parts.is_empty() {
            let _ = g.win.show();
            let _ = g.win.set_focus();
        }
        g.controlling = !parts.is_empty();
    }

    /// From the buttons on the drawing page.
    fn tool(&mut self, action: &str, arg: Value) {
        let Some(g) = &self.guide else { return };
        match action {
            "control" => self.control(&arg),
            "hide" => drop(g.win.hide()),
            "close" => drop(g.win.destroy()),
            "stop" => self.stop_stream(),
            "restart" => {
                if let Some(stream) = &mut self.stream {
                    stream.again = true;
                    stream.moonlight.stop();
                }
            }
            "monitor" => {
                let (Ok(all), Ok(Some(now))) = (g.win.available_monitors(), g.win.current_monitor()) else { return };
                let n = all.iter().position(|m| m.position() == now.position()).map_or(0, |n| (n + 1) % all.len());
                let _ = g.win.set_fullscreen(false);
                let _ = g.win.set_position(*all[n].position());
                let _ = g.win.set_fullscreen(true);
            }
            _ => {}
        }
    }

    // ---- The stream

    fn stop_stream(&mut self) {
        if let Some(stream) = &mut self.stream {
            stream.stopped = true;
            stream.moonlight.stop();
        }
    }

    fn start_stream(&mut self, command: &[String]) -> Value {
        let Some(link) = self.link().filter(|_| self.stream.is_none()) else { return json!({}) };
        self.count += 1;
        let (id, post) = (self.count, self.post.clone());
        let look = moonlight::Look { size: self.saved_word("size"), rate: self.saved_word("rate"), windowed: self.windowed() };
        let app = if self.saved_word("app").is_empty() { "Desktop" } else { self.saved_word("app") };
        match moonlight::start(command, &link.host, app, &look, move |event| drop(post.send(Msg::Stream(id, event)))) {
            Err(err) => fail(err.to_string()),
            Ok(moonlight) => {
                self.error.clear();
                self.stream = Some(Stream { id, moonlight, ready: false, again: false, stopped: false });
                self.send_state();
                json!({})
            }
        }
    }

    fn windowed(&self) -> bool {
        self.saved.get("windowed") == Some(&Value::Bool(true))
    }

    async fn stream_event(&mut self, id: u64, event: moonlight::Event) {
        let Some(stream) = self.stream.as_mut().filter(|s| s.id == id) else { return };
        match event {
            moonlight::Event::Ready(w, h) => {
                stream.ready = true;
                let pid = stream.moonlight.pid;
                let pid = self.windowed().then_some(pid);
                self.open_guide(true, Some((w, h)), pid);
                self.send_state();
            }
            moonlight::Event::End(why) => {
                let (fine, again) = (stream.ready || stream.stopped, stream.again);
                self.stream = None;
                self.close_guide();
                if self.player.is_some() {
                    return;
                }
                let _ = self.h.global_shortcut().unregister_all();
                if again {
                    return self.reach(":watch", None);
                }
                let error = match (self.error.is_empty(), fine, why.is_empty()) {
                    (false, _, _) => self.error.clone(),
                    (_, true, _) => String::new(),
                    (_, _, false) => why,
                    _ => "Moonlight closed before the stream started.".into(),
                };
                self.show_home(&error);
            }
        }
    }

    // ---- What takes a while

    /// Runs beside the app; what comes out is the next action, with the same reply.
    fn later(&self, reply: Reply, work: impl Future<Output = (&'static str, Value)> + Send + 'static) {
        let post = self.post.clone();
        spawn(async move {
            let (action, arg) = work.await;
            let _ = post.send(Msg::Home(action.into(), arg, reply));
        });
    }

    /// Asks the person at this PC first.
    fn confirm(&self, text: [&str; 3], yes: &'static str, arg: Value, reply: Reply) {
        let [message, detail, button] = text;
        let mut dialog = self.h.dialog().message(format!("{message}\n\n{detail}")).title("Navi");
        dialog = dialog.buttons(MessageDialogButtons::OkCancelCustom(button.into(), "Cancel".into()));
        if let Some(home) = self.home() {
            dialog = dialog.parent(&home);
        }
        let post = self.post.clone();
        dialog.show(move |ok| {
            let _ = post.send(Msg::Home(if ok { yes } else { ":nothing" }.into(), arg, reply));
        });
    }

    /// Makes sure their PC is there, and where we think it is, before the next action.
    fn reach(&mut self, next: &'static str, reply: Reply) {
        let Some(link) = self.link() else { return answer(reply, json!({})) };
        if self.finding {
            return answer(reply, fail("Still looking for their PC."));
        }
        self.finding = true;
        self.send_state();
        let device = self.saved_word("device").to_owned();
        let trusted = self.saved.get("trusted") == Some(&Value::Bool(true));
        let name = Some(self.saved_word("name")).filter(|n| !n.is_empty()).unwrap_or("their PC").to_owned();
        let chosen = self.saved_word("moonlight").to_owned();
        self.later(reply, async move {
            let was = link.to_string();
            let mut result = if trusted {
                match find::find_trusted(&link, &device, &find::lan_addresses()).await {
                    Trusted::At(link) => json!({ "link": link.to_string() }),
                    Trusted::Removed => fail(format!("{name} no longer lets this PC in. Connect to it again with new numbers.")),
                    Trusted::Nowhere => fail(format!("Could not find {name}. Is it on, with Navi open?")),
                }
            } else {
                let there = tokio::time::timeout(Duration::from_secs(4), tokio::net::TcpStream::connect((link.host.as_str(), link.port))).await;
                match there {
                    Ok(Ok(_)) => json!({ "link": was }),
                    _ => fail("Could not reach their PC. Is Navi running there? Then try again."),
                }
            };
            if next == ":watch" && result.get("error").is_none() {
                result["moonlight"] = json!(moonlight::find(Some(&chosen)).await);
            }
            result["was"] = was.into();
            result["next"] = next.into();
            (":reached", result)
        });
    }

    fn reached(&mut self, result: &Value) -> Value {
        self.finding = false;
        let was = word(result, "was");
        if self.saved_word("link") != was {
            self.send_state();
            return json!({}); // another PC was chosen meanwhile
        }
        if let Some(link) = result["link"].as_str().filter(|l| *l != was) {
            let mut known = self.known();
            known.iter_mut().filter(|k| k["link"] == was).for_each(|k| k["link"] = link.into());
            self.save(json!({ "link": link, "known": known }));
        }
        self.send_state();
        if result.get("error").is_some() {
            return fail(word(result, "error"));
        }
        match word(result, "next") {
            ":watch" => match serde_json::from_value::<Vec<String>>(result["moonlight"].clone()) {
                Ok(command) => return self.start_stream(&command),
                Err(_) => return fail(NO_MOONLIGHT),
            },
            ":draw" => self.open_guide(true, None, None),
            _ => self.open_guide(false, None, None),
        }
        json!({})
    }

    fn pair_with(&mut self, link: &str, name: &str, trusted: bool) {
        let mut known = self.known();
        known.retain(|k| k["name"] != name && k["link"] != link);
        known.push(json!({ "link": link, "name": name, "trusted": trusted }));
        self.saved.shift_remove("app");
        self.save(json!({ "link": link, "name": name, "trusted": trusted, "known": known }));
        self.page = "watch".into();
    }

    // ---- What Navi's window asks for

    async fn action(&mut self, action: &str, arg: Value, reply: Reply) {
        match action {
            ":nothing" => return answer(reply, json!({})),
            ":answer" => return answer(reply, arg),
            "state" => return answer(reply, self.state()),
            "close" => {
                if let Some(home) = self.home() {
                    let _ = home.close();
                }
                return answer(reply, json!({}));
            }
            "update" => return answer(reply, json!({})),
            _ => {}
        }
        if self.player.is_some() {
            self.player_action(action, arg, reply).await;
        } else {
            self.helper_action(action, arg, reply).await;
        }
    }

    async fn player_action(&mut self, action: &str, arg: Value, reply: Reply) {
        let text = arg.as_str().unwrap_or_default();
        let (server, second) = match &self.player {
            Some(p) => (p.server.clone(), p.second),
            None => return,
        };
        let mut result = json!({});
        match action {
            "go" if ["helpers", "fairy", "settings"].contains(&text) => self.go_to(text),
            "add" => self.new_code(),
            "code" if self.page == "helpers" => self.new_code(),
            "qr" => {
                result = Value::Null;
                let code = self.app_link(&arg).and_then(|link| qrcode::QrCode::new(link).ok());
                if let Some(code) = code {
                    let svg = code.render::<qrcode::render::svg::Color>().min_dimensions(408, 408).build();
                    result = format!("data:image/svg+xml,{}", find::encode(&svg)).into();
                }
            }
            "copy" => {
                if let Some(link) = self.link_to(&arg) {
                    self.copy(link);
                }
            }
            "pause" => server.set_paused(arg == true),
            "set" => match (word(&arg, "name"), &arg["value"]) {
                ("autostart", on) => autostart(on == true),
                ("second", _) => {}
                (name, value) => server.set_settings(&Object::from_iter([(name.to_owned(), value.clone())])),
            },
            "tour" if !second => {
                self.touring = arg == true;
                if !self.touring {
                    self.set_welcomed("player");
                }
                self.go_to("helpers");
            }
            "demo" => {
                self.on_screen("demo");
                return answer(reply, json!({ "ok": !second && server.open() }));
            }
            "journal" => {
                self.open_journal();
                return answer(reply, result);
            }
            "quit" => return self.quit().await,
            "distrust" => {
                let Some(name) = server.trusted().iter().find(|h| h["id"] == text).map(|h| word(h, "name").to_owned()) else { return answer(reply, result) };
                let text = [&format!("Stop letting in {name}?"), "They can no longer see your screen, and need new numbers to come back.", "Stop letting them in"];
                return self.confirm(text, ":distrust", arg.clone(), reply);
            }
            ":distrust" => {
                server.remove_trusted(text);
                if server.trusted().is_empty() && self.player.as_ref().is_some_and(|p| p.code.is_empty()) {
                    self.new_code();
                }
            }
            "draw" if second => self.open_guide(true, None, None),
            "second" if second => {
                answer(reply, result);
                return self.set_second(false).await;
            }
            "second" => {
                let detail = "Do this on the helper's PC only. Navi then runs next to Moonlight here, and hints appear on a phone or tablet beside the player.";
                return self.confirm(["Switch to second-screen mode?", detail, "Switch"], ":second", arg, reply);
            }
            ":second" => {
                answer(reply, result);
                return self.set_second(true).await;
            }
            "role" if text == "helper" => {
                answer(reply, result);
                return self.become_helper().await;
            }
            _ => {}
        }
        self.send_state();
        answer(reply, result);
    }

    async fn helper_action(&mut self, action: &str, arg: Value, reply: Reply) {
        let text = arg.as_str().unwrap_or_default().to_owned();
        let chosen = self.saved_word("moonlight").to_owned();
        let busy = self.stream.is_some();
        let result = match action {
            "apps" => {
                let host = self.link().map(|l| l.host);
                return self.later(reply, async move {
                    let Some(command) = moonlight::find(Some(&chosen)).await else { return (":answer", json!({ "missing": true })) };
                    (":answer", match host {
                        Some(host) => moonlight::list_apps(&command, &host).await,
                        None => json!({}),
                    })
                });
            }
            "watch" => {
                let app = word(&arg, "app");
                if app.is_empty() || app.starts_with('-') || app.chars().count() > 200 {
                    return answer(reply, fail("Choose what to watch."));
                }
                if app != "Desktop" && app != self.saved_word("app") {
                    let message = format!("Start {app} on their PC?");
                    let detail = "If they are already playing something, choose Desktop instead: it shows whatever is on their screen.";
                    return self.confirm([&message, detail, "Start"], ":start", arg.clone(), reply);
                }
                return Box::pin(self.helper_action(":start", arg, reply)).await;
            }
            ":start" => {
                let look = json!({ "app": arg["app"], "size": word(&arg, "size"), "rate": word(&arg, "rate"), "windowed": arg["windowed"] == true });
                self.save(look);
                return self.reach(":watch", reply);
            }
            "draw" => return self.reach(":draw", reply),
            "window" => return self.reach(":window", reply),
            ":reached" => {
                let result = self.reached(&arg);
                if reply.is_none() && result.get("error").is_some() {
                    self.show_home(word(&result, "error"));
                }
                result
            }
            "stop" => {
                self.stop_stream();
                json!({})
            }
            "moonlight" => {
                return self.later(reply, async move {
                    let Some(command) = moonlight::find(Some(&chosen)).await else { return (":answer", fail(NO_MOONLIGHT)) };
                    let words: Vec<&str> = command.iter().map(String::as_str).collect();
                    platform::run(&words);
                    (":answer", json!({}))
                });
            }
            // Where Moonlight is, in words.
            "where" => {
                return self.later(reply, async move {
                    let path = moonlight::find(Some(&chosen)).await.map(|c| if c.len() > 1 { "Installed with Flatpak".into() } else { c[0].clone() });
                    (":answer", json!({ "path": path }))
                });
            }
            "install" => {
                platform::open("https://moonlight-stream.org");
                json!({})
            }
            "locate" => {
                let post = self.post.clone();
                self.h.dialog().file().set_title("Where is Moonlight?").pick_file(move |file| {
                    let path = file.and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned());
                    let _ = post.send(Msg::Home(":located".into(), json!(path), reply));
                });
                return;
            }
            ":located" => {
                if !text.is_empty() {
                    self.save(json!({ "moonlight": text }));
                }
                json!({ "changed": !text.is_empty() })
            }
            "tour" => {
                self.touring = arg == true;
                if !self.touring {
                    self.set_welcomed("helper");
                    self.page = if self.link().is_some() { "watch" } else { "connection" }.into();
                }
                json!({})
            }
            "go" if ["watch", "connection", "settings"].contains(&text.as_str()) => {
                self.page = text;
                self.error.clear();
                json!({})
            }
            "set" => {
                match (word(&arg, "name"), &arg["value"]) {
                    ("autostart", on) => autostart(on == true),
                    ("updates", Value::Bool(on)) => self.save_setting("updates", (*on).into()),
                    _ => {}
                }
                json!({})
            }
            "show" => {
                self.show_again();
                json!({})
            }
            "find" => return self.later(reply, async { (":answer", find::find_players(server::PORT, &find::lan_addresses()).await.into()) }),
            "pair" | "paste" | "use" | "forget" if busy => fail(STOP_FIRST),
            "pair" => {
                let device = self.saved_word("device").to_owned();
                return self.later(reply, async move { (":paired", find::pair(word(&arg, "address"), word(&arg, "code"), Some(&device)).await) });
            }
            ":paired" => {
                if let Some(link) = arg["link"].as_str() {
                    self.pair_with(link, word(&arg, "name"), arg["trusted"] == true);
                    self.show_home("");
                }
                json!({ "error": arg["error"] })
            }
            "paste" => {
                let copied = arboard::Clipboard::new().and_then(|mut c| c.get_text()).unwrap_or_default();
                match Link::parse(&copied) {
                    None => fail("You have not copied a Navi link yet. It looks like http://192.168.1.20:47800/#…"),
                    Some(link) => {
                        self.pair_with(&link.to_string(), &link.host, false);
                        self.show_home("");
                        json!({})
                    }
                }
            }
            "use" => {
                if let Some(k) = self.known().iter().find(|k| k["name"] == text) {
                    self.pair_with(word(k, "link"), &text, k["trusted"] == true);
                    self.show_home("");
                }
                json!({})
            }
            "drop" => {
                let mut known = self.known();
                let current = known.iter().any(|k| k["name"] == text && k["link"] == self.saved_word("link"));
                if current && busy {
                    fail(STOP_FIRST)
                } else {
                    known.retain(|k| k["name"] != text);
                    self.save(json!({ "known": known }));
                    if current {
                        self.forget();
                    }
                    json!({})
                }
            }
            "forget" => {
                self.forget();
                json!({})
            }
            "second" => {
                let detail = "Navi then runs only on this PC. Quit it on theirs. Hints appear on a phone or tablet beside the player, not on their screen.";
                return self.confirm(["Switch to second-screen mode?", detail, "Switch"], ":second", arg, reply);
            }
            ":second" | "role" if busy => fail(STOP_FIRST),
            ":second" => {
                answer(reply, json!({}));
                self.close_guide();
                return self.set_second(true).await;
            }
            "role" if text == "player" => {
                answer(reply, json!({}));
                self.set_role("player");
                self.close_guide();
                let _ = self.h.global_shortcut().unregister_all();
                return self.become_player(false, true).await;
            }
            "role" if text == "helper" => {
                self.role = Some("helper");
                self.set_role("helper");
                self.show_home("");
                json!({})
            }
            _ => json!({}),
        };
        self.send_state();
        answer(reply, result);
    }

    fn forget(&mut self) {
        self.close_guide();
        for name in ["link", "name", "trusted", "app"] {
            self.saved.shift_remove(name);
        }
        self.save(json!({}));
        self.page = "connection".into();
        self.show_home("");
    }

    // ---- The player's window

    fn new_code(&mut self) {
        let Some(p) = &mut self.player else { return };
        p.adding = true;
        p.code = if p.second { String::new() } else { p.server.open_pairing() };
        p.code_status = "";
    }

    /// A code works only while it is on show.
    fn go_to(&mut self, page: &str) {
        let fresh = page == "helpers" && (self.page != page || self.home().is_none() || self.touring);
        let touring = self.touring;
        let Some(p) = &mut self.player else { return };
        if fresh {
            p.adding = p.second || touring || p.server.trusted().is_empty();
            (p.code, p.code_status) = (String::new(), "");
        }
        let adding = p.adding;
        if page != "helpers" || (fresh && !adding) {
            p.server.close_pairing();
        }
        if fresh && adding {
            self.new_code();
        }
        self.page = page.into();
    }

    fn hosts() -> Vec<String> {
        find::lan_addresses().iter().map(ToString::to_string).collect()
    }

    /// The link in a QR code or on the clipboard. Its token opens this PC, so the window itself never gets it as text.
    fn link_to(&self, arg: &Value) -> Option<String> {
        let (p, to, host) = (self.player.as_ref()?, word(arg, "to"), word(arg, "host"));
        let known = host == "127.0.0.1" || Self::hosts().iter().any(|h| h == host);
        (known && ["", "player"].contains(&to)).then(|| format!("http://{host}:{}/{to}#{}", p.server.port(), p.server.token()))
    }

    /// For the camera: the app on the website, which sends browsers that cannot use it on to this PC's own page.
    /// What follows the # is never sent to the website.
    fn app_link(&self, arg: &Value) -> Option<String> {
        let link = self.link_to(arg)?;
        if !word(arg, "to").is_empty() {
            return Some(link);
        }
        let server = &self.player.as_ref()?.server;
        Some(format!("https://haloman363.github.io/navi/app/#{}@{}:{},{}", server.token(), word(arg, "host"), server.port(), find::encode(&server::host_name())))
    }

    fn copy(&mut self, text: String) {
        if self.clipboard.is_none() {
            self.clipboard = arboard::Clipboard::new().ok();
        }
        if let Some(Err(err)) = self.clipboard.as_mut().map(|c| c.set_text(text)) {
            eprintln!("Could not copy: {err}");
        }
    }

    fn journal(&self) -> PathBuf {
        let pictures = self.h.path().picture_dir().or_else(|_| self.h.path().home_dir()).unwrap_or_default();
        pictures.join("Navi Journal")
    }

    fn open_journal(&self) {
        let index = self.journal().join("index.html");
        if index.exists() {
            return platform::open(&index.to_string_lossy());
        }
        self.h.dialog().message("The adventure journal is empty.\n\nPress Ctrl+Alt+J during a game to save the first moment.").title("Navi").show(|_| {});
    }

    fn state(&self) -> Value {
        let version = env!("CARGO_PKG_VERSION");
        // ponytail: this build does not update itself yet; that needs a signing key of its own.
        let update = json!({ "status": "never" });
        if let Some(p) = &self.player {
            let hosts = Self::hosts();
            let offline = hosts.is_empty();
            let mut settings = p.server.settings();
            settings.extend(platform::autostart().map(|on| ("autostart".to_owned(), on.into())));
            return json!({
                "view": "app", "role": "player", "second": p.second, "page": self.page, "tour": self.touring,
                "pairing": { "code": p.code, "status": p.code_status }, "adding": p.adding,
                "hosts": if offline { vec!["127.0.0.1".to_owned()] } else { hosts }, "offline": offline,
                "paused": p.server.paused(), "blocked": p.safe_name, "guides": p.server.guides(), "trusted": p.server.trusted(),
                "settings": settings, "version": version, "update": update,
            });
        }
        if self.role.is_none() {
            return json!({ "view": "choose", "version": version });
        }
        let link = self.link();
        let known: Vec<Value> = self.known().iter().filter_map(|k| Some(json!({ "name": k["name"], "address": Link::parse(word(k, "link"))?.host, "current": k["link"] == self.saved_word("link") }))).collect();
        let mut settings = json!({ "updates": self.store.object("settings.json").get("updates") != Some(&Value::Bool(false)) });
        if let Some(on) = platform::autostart() {
            settings["autostart"] = on.into();
        }
        json!({
            "view": "app", "role": "helper", "page": self.page, "tour": self.touring, "error": self.error,
            "watching": match &self.stream { None => "", Some(s) if s.ready => "on", _ => "starting" },
            "finding": self.finding, "known": known, "paired": link.is_some(),
            "name": if self.saved_word("name").is_empty() { "the player" } else { self.saved_word("name") },
            "address": link.map(|l| l.host).unwrap_or_default(),
            "app": self.saved.get("app"), "size": self.saved_word("size"), "rate": self.saved_word("rate"), "windowed": self.windowed(),
            "settings": settings, "version": version, "update": update,
        })
    }

    fn send_state(&mut self) {
        if let Some(home) = self.home() {
            let _ = home.eval(format!("window.__naviState&&window.__naviState({})", self.state()));
        }
        self.update_tray();
    }

    // ---- The tray

    fn items(&self) -> Vec<Item> {
        let act = |id, label: &str| Item::Do(id, label.into(), true);
        let Some(p) = &self.player else {
            return vec![
                Item::Do("show", "Show the drawing tools".into(), self.guide.is_some()),
                Item::Do("hide", "Hide the drawing tools".into(), self.guide.is_some()),
                Item::Do("stop", "Stop the stream".into(), self.stream.is_some()),
                Item::Line,
                act("open", "Open Navi"),
                act("quit", "Quit"),
            ];
        };
        let settings = p.server.settings();
        let toggle = |name: &str, label: &str| Item::Check(format!("set:{name}"), label.into(), settings[name] == true);
        let choose = |label: &'static str, name: &str| {
            let one = |value: &&str| {
                let (first, rest) = value.split_at(1);
                Item::Check(format!("set:{name}:{value}"), first.to_uppercase() + rest, settings[name] == *value)
            };
            Item::Sub(label, check::words(name).iter().map(one).collect())
        };
        let mut all = vec![act("open", "Open Navi"), act("letin", "Let a helper in"), act("pause", if p.server.paused() { "Resume" } else { "Pause" })];
        if p.second {
            all.push(act("draw", "Draw over Moonlight on this PC"));
        }
        if let Some(name) = p.safe_name {
            all.push(Item::Do("safe", format!("Safe mode: {name} is running"), false));
        }
        if !p.second {
            all.extend([Item::Line, act("help", "Ask for help (Ctrl+Alt+H)"), act("ok", "Got it (Ctrl+Alt+G)"), act("again", "Show me again (Ctrl+Alt+A)"), act("where", "Where? (Ctrl+Alt+W)")]);
        }
        all.extend([Item::Line, act("moment", "Save this moment (Ctrl+Alt+J)"), act("journal", "Open adventure journal"), Item::Line]);
        all.push(Item::Sub("Fairy", vec![choose("Colour", "color"), choose("Trail", "trail"), choose("Sound", "sound")]));
        all.push(toggle("voice", "Read hints aloud"));
        if !p.second {
            all.extend([toggle("pad", "Reply with the controller (View + D-pad)"), toggle("safe", "Safe mode when anti-cheat runs")]);
        }
        all.push(Item::Check("second".into(), "Second-screen mode (run Navi on the helper's PC)".into(), p.second));
        all.extend([act("helper", "I'm the helper: draw on another PC"), Item::Line, act("quit", "Quit")]);
        all
    }

    fn build_menu(&self, items: &[Item]) -> tauri::Result<Vec<Box<dyn IsMenuItem<Wry>>>> {
        let h = &self.h;
        let build = |item: &Item| -> tauri::Result<Box<dyn IsMenuItem<Wry>>> {
            Ok(match item {
                Item::Line => Box::new(PredefinedMenuItem::separator(h)?),
                Item::Do(id, label, on) => Box::new(MenuItem::with_id(h, *id, label, *on, None::<&str>)?),
                Item::Check(id, label, on) => Box::new(CheckMenuItem::with_id(h, id, label, true, *on, None::<&str>)?),
                Item::Sub(label, inside) => {
                    let inside = self.build_menu(inside)?;
                    let inside: Vec<&dyn IsMenuItem<Wry>> = inside.iter().map(AsRef::as_ref).collect();
                    Box::new(Submenu::with_items(h, label, true, &inside)?)
                }
            })
        };
        items.iter().map(build).collect()
    }

    /// The way back to Navi when its windows are hidden. Built again only when something in it has changed.
    fn update_tray(&mut self) {
        if self.role.is_none() || self.drawing_only {
            return;
        }
        let items = self.items();
        if self.tray.is_some() && items == self.menu {
            return;
        }
        let make = || -> tauri::Result<Option<TrayIcon>> {
            let all = self.build_menu(&items)?;
            let all: Vec<&dyn IsMenuItem<Wry>> = all.iter().map(AsRef::as_ref).collect();
            let menu = Menu::with_items(&self.h, &all)?;
            if let Some(tray) = &self.tray {
                tray.set_menu(Some(menu))?;
                return Ok(None);
            }
            let post = self.post.clone();
            let icon = tauri::image::Image::from_bytes(include_bytes!("../../public/tray.png"))?;
            let tray = TrayIconBuilder::with_id("navi").icon(icon).menu(&menu).show_menu_on_left_click(false).on_tray_icon_event(move |_, event| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                    let _ = post.send(Msg::Again);
                }
            });
            tray.build(&self.h).map(Some)
        };
        match make() {
            Ok(tray) => self.tray = tray.or(self.tray.take()),
            Err(err) => return eprintln!("Tray unavailable: {err}"),
        }
        self.menu = items;
        if let Some(tray) = &self.tray {
            let about = match &self.player {
                Some(Player { safe_name: Some(name), .. }) => format!("Navi (Safe mode: {name})"),
                Some(p) if p.server.paused() => "Navi (Paused)".into(),
                _ => "Navi".into(),
            };
            let _ = tray.set_tooltip(Some(about));
        }
    }

    async fn chosen(&mut self, id: &str) {
        self.menu.clear(); // a click changes the tick by itself, so show what is really so
        let server = self.player.as_ref().map(|p| p.server.clone());
        match (id, server) {
            ("quit", _) => return self.quit().await,
            ("open", Some(_)) => self.show_player_home(""),
            ("open", None) => {
                // Full screen, it would lie on top and take the clicks.
                if let Some(g) = self.guide.as_ref().filter(|g| g.win.is_fullscreen().unwrap_or(false)) {
                    let _ = g.win.hide();
                }
                self.show_home("");
            }
            ("show", _) => self.show_again(),
            ("hide", _) => {
                if let Some(g) = &self.guide {
                    let _ = g.win.hide();
                }
            }
            ("stop", _) => self.stop_stream(),
            ("letin", Some(_)) => {
                self.show_player_home("helpers");
                if self.player.as_ref().is_some_and(|p| p.code.is_empty()) {
                    self.new_code();
                }
                self.send_state();
            }
            ("pause", Some(_)) => self.on_screen("pause"),
            ("moment", Some(_)) => self.on_screen("journal"),
            ("help", Some(_)) => self.on_screen("help"),
            ("ok", Some(_)) => self.on_screen("ok"),
            ("again", Some(_)) => self.on_screen("again"),
            ("where", Some(_)) => self.on_screen("where"),
            ("journal", Some(_)) => self.open_journal(),
            ("draw", Some(_)) => self.open_guide(true, None, None),
            ("second", Some(_)) => {
                let second = self.player.as_ref().is_some_and(|p| p.second);
                return self.set_second(!second).await;
            }
            ("helper", Some(_)) => return self.become_helper().await,
            (id, Some(server)) => {
                let mut parts = id.split(':').skip(1);
                if let Some(name) = parts.next() {
                    let value = parts.next().map_or_else(|| (server.settings()[name] != true).into(), Value::from);
                    server.set_settings(&Object::from_iter([(name.to_owned(), value)]));
                }
            }
            _ => {}
        }
        self.update_tray();
    }
}

fn autostart(on: bool) {
    if let Err(err) = platform::set_autostart(on) {
        eprintln!("Could not change what starts with this PC: {err}");
    }
}

fn answer(reply: Reply, value: Value) {
    if let Some(reply) = reply {
        let _ = reply.send(value);
    }
}
