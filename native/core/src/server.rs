//! Navi's server: the pages, pairing, and the messages between the helpers and the player's screen.
use futures_util::{SinkExt, StreamExt};
use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderValue};
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use include_dir::{include_dir, Dir};
use serde_json::{json, Map, Value};
use std::future::Future;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinSet;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{frame::coding::CloseCode, CloseFrame, Role as WsRole, WebSocketConfig};
use tokio_tungstenite::tungstenite::{Message, Utf8Bytes};
use tokio_tungstenite::WebSocketStream;

use crate::check::{self, Object, FAIRY_COLORS, GUIDE_SETTINGS, ITEMS};
use crate::find::decode;
use crate::store::{random_hex, Store};

static PUBLIC: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../public");

pub const PORT: u16 = 47800;
const MAX_MESSAGE: usize = 1024 * 1024; // a picture; everything else is far smaller
const AUTH_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_TRUSTED: usize = 50;
// A pairing code dies after this long, one use, or a few wrong guesses.
const PAIR_LIFE: Duration = Duration::from_secs(600);
const PAIR_TRIES: u32 = 5;
// The app on Navi's website may pair and look for PCs from there. No other site may read these answers.
const APP_ORIGIN: &str = "https://haloman363.github.io";
const HTML_CSP: &str = "default-src 'self'; img-src 'self' blob: data:; connect-src 'self' ws: wss:";

pub type Picture = Pin<Box<dyn Future<Output = Option<Vec<u8>>> + Send>>;
pub type Saved = Pin<Box<dyn Future<Output = bool> + Send>>;
/// Takes a picture of the game.
pub type GetFrame = Arc<dyn Fn() -> Picture + Send + Sync>;
/// Saves a moment, with its caption and its game.
pub type SaveMoment = Arc<dyn Fn(String, String) -> Saved + Send + Sync>;

pub struct Options {
    pub store: Store,
    pub token: Option<String>,
    pub address: SocketAddr,
    pub get_frame: Option<GetFrame>,
    pub save_moment: Option<SaveMoment>,
    pub screen: (f64, f64),
    pub second_screen: bool,
    /// A taught hint comes back after each of these gaps, then stops.
    pub teach_gaps: Vec<Duration>,
    pub teach_quiet: Duration,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            store: Store::default(),
            token: None,
            address: ([0, 0, 0, 0], PORT).into(),
            get_frame: None,
            save_moment: None,
            screen: (1920.0, 1080.0),
            second_screen: false,
            teach_gaps: [2, 5, 12, 30].map(|m| Duration::from_secs(m * 60)).to_vec(),
            teach_quiet: Duration::from_secs(20),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// Something to see on the player's screen, or nothing any more.
    Visible(bool),
    State,
    Settings,
    Paused(bool),
    /// The player's screen is ready to show things.
    Overlay,
    /// How the code ended: paired, locked or expired.
    Pairing(&'static str),
}

#[derive(Clone, Copy, PartialEq)]
enum Role {
    Guide,
    Overlay,
}

struct Client {
    id: u64,
    role: Role,
    name: String,
    color: Option<String>,
    trusted: Option<String>,
    waiting_for_frame: bool,
    leaving: bool,
    out: mpsc::UnboundedSender<Message>,
}

impl Client {
    // ponytail: no limit on what waits for a slow helper; pictures go one at a time, the rest is small.
    fn send(&self, message: Message) {
        let _ = self.out.send(message);
    }
}

#[derive(Clone)]
struct Helper {
    id: String,
    token: String,
    name: String,
    added: u64,
}

struct Lesson {
    text: String,
    by: u64,
    step: usize,
    due: Instant,
}

struct Pairing {
    code: String,
    tries: u32,
    until: tokio::task::AbortHandle,
}

struct State {
    clients: Vec<Client>,
    next_id: u64,
    trusted: Vec<Helper>,
    notes: Object,
    quests: Object, // game -> items; before 0.7.0 there was one list, kept under ''
    quests_shown: bool,
    game: String,
    game_names: Object, // program -> what the helper calls it
    seen_game: String,
    layout: Object,
    boxes: Object, // where things are on the player's screen right now, as the overlay measured them
    settings: Object,
    card: Option<String>,
    follow_card: bool, // the notes stay on show when the game changes
    hint_top: bool,
    paused: bool,
    blocked: Option<String>, // name of the anti-cheat that made Navi step aside
    visible: bool,
    lessons: Vec<Lesson>,
    last_said: Option<(String, Instant)>,
    saving: bool,
    pairing: Option<Pairing>,
    last_guide: Option<Instant>,
    unannounced: bool, // a helper came before there was a screen to say so on
    screen: (f64, f64),
}

struct Inner {
    state: Mutex<State>,
    store: Store,
    token: String,
    port: u16,
    get_frame: Option<GetFrame>,
    save_moment: Option<SaveMoment>,
    second_screen: bool,
    teach_gaps: Vec<Duration>,
    teach_quiet: Duration,
    events: mpsc::UnboundedSender<Event>,
    stop: watch::Sender<bool>,
    runtime: tokio::runtime::Handle,
}

#[derive(Clone)]
pub struct Server(Arc<Inner>);

fn text_message(value: &Value) -> Message {
    Message::Text(value.to_string().into())
}

fn refuse(why: &'static str) -> Message {
    Message::Close(Some(CloseFrame { code: CloseCode::Library(4001), reason: Utf8Bytes::from_static(why) }))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

pub fn host_name() -> String {
    check::cut16(&gethostname::gethostname().to_string_lossy(), 64)
}

pub fn trust_proof(token: &str, nonce: &str) -> String {
    use hmac::Mac;
    let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(token.as_bytes()).expect("any length will do");
    mac.update(format!("navi-trust:{nonce}").as_bytes());
    mac.finalize().into_bytes().iter().map(|b| format!("{b:02x}")).collect()
}

/// The games Navi has ready-made controls for, read from the page's own list.
fn packs() -> impl Iterator<Item = String> {
    let source = PUBLIC.get_file("packs.js").and_then(|f| f.contents_utf8()).unwrap_or_default();
    source.lines().filter_map(|line| {
        let quoted = line.trim().strip_prefix("game: ")?.trim_end_matches(',');
        Some(quoted.get(1..quoted.len() - 1)?.replace('\\', ""))
    })
}

impl State {
    /// Nothing is drawn and no picture leaves the PC.
    fn closed(&self) -> bool {
        self.paused || self.blocked.is_some()
    }

    fn has(&self, role: Role) -> bool {
        self.clients.iter().any(|c| c.role == role)
    }

    fn send_to(&self, want: impl Fn(&Client) -> bool, value: &Value) {
        let message = text_message(value); // shared, not copied, between the clients
        self.clients.iter().filter(|c| want(c)).for_each(|c| c.send(message.clone()));
    }

    /// A guide without a colour of their own gets the player's choice, or the next free one.
    fn guide_list(&self) -> Vec<Value> {
        let guides = || self.clients.iter().filter(|c| c.role == Role::Guide);
        let mut used: Vec<&str> = guides().filter_map(|g| g.color.as_deref()).collect();
        let favourite = self.settings["color"].as_str().unwrap_or("blue");
        guides()
            .map(|g| {
                let color = g.color.as_deref().unwrap_or_else(|| {
                    let free = std::iter::once(favourite).chain(FAIRY_COLORS).find(|c| !used.contains(c)).unwrap_or(favourite);
                    used.push(free);
                    free
                });
                json!({ "id": g.id, "name": g.name, "color": color })
            })
            .collect()
    }

    fn quests_json(&self) -> Value {
        json!({ "show": self.quests_shown, "games": self.quests })
    }

    fn games_json(&self) -> Value {
        json!({ "current": self.game, "names": self.game_names })
    }
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|broken| broken.into_inner())
    }

    fn emit(&self, event: Event) {
        let _ = self.events.send(event);
    }

    fn state_message(&self, s: &State) -> Value {
        let list = s.guide_list();
        let mut games: Vec<&String> = s.notes.keys().filter(|g| !g.is_empty()).collect();
        games.extend(s.quests.keys().filter(|g| !g.is_empty() && !s.notes.contains_key(*g)));
        let teaching: Vec<Value> = s.lessons.iter().map(|e| json!({ "text": e.text, "left": self.teach_gaps.len() - e.step })).collect();
        json!({
            "t": "state",
            "paused": s.closed(),
            "blocked": s.blocked,
            "secondScreen": self.second_screen,
            "card": s.card,
            "hintTop": s.hint_top,
            "layout": s.layout,
            "notes": s.notes,
            "game": s.game,
            "games": games,
            "quests": { "show": s.quests_shown, "items": s.quests.get(&s.game).cloned().unwrap_or_else(|| json!([])) },
            "settings": s.settings,
            "teaching": teaching,
            "screen": { "w": s.screen.0, "h": s.screen.1 },
            "guides": list.len(),
            "guideList": list,
        })
    }

    fn broadcast_state(&self, s: &State) {
        s.send_to(|_| true, &self.state_message(s));
        self.emit(Event::State);
    }

    fn set_visible(&self, s: &mut State, on: bool) {
        if s.visible != on {
            s.visible = on;
            self.emit(Event::Visible(on));
        }
    }

    /// Its own notes and quests come with it.
    fn set_game(&self, s: &mut State, name: &str) {
        if s.game == name {
            return;
        }
        s.game = name.to_owned();
        self.store.save("games.json", &s.games_json());
        if s.follow_card {
            s.card = s.notes.contains_key(name).then(|| name.to_owned());
        }
        self.broadcast_state(s);
    }

    fn say(&self, s: &mut State, sender: u64, text: &str, by: u64) {
        s.last_said = Some((text.to_owned(), Instant::now()));
        s.send_to(|c| c.id != sender, &json!({ "t": "say", "text": text, "by": by }));
    }

    /// One due hint at a time, never on top of another.
    fn teach(&self) {
        let mut s = self.lock();
        let now = Instant::now();
        let quiet = s.last_said.as_ref().is_none_or(|(_, at)| now - *at >= self.teach_quiet);
        if s.closed() || !s.has(Role::Overlay) || !quiet {
            return;
        }
        let Some(n) = s.lessons.iter().position(|e| e.due <= now) else { return };
        let (text, by) = (s.lessons[n].text.clone(), s.lessons[n].by);
        self.say(&mut s, 0, &text, by);
        self.move_lesson(&mut s, n, true);
    }

    fn move_lesson(&self, s: &mut State, n: usize, on: bool) {
        let lesson = &mut s.lessons[n];
        lesson.step = if on { lesson.step + 1 } else { lesson.step.saturating_sub(1) };
        match self.teach_gaps.get(lesson.step) {
            Some(gap) => lesson.due = Instant::now() + *gap,
            None => drop(s.lessons.remove(n)),
        }
        self.broadcast_state(s);
    }

    fn help(&self, s: &State) {
        s.send_to(|c| c.role == Role::Guide, &json!({ "t": "help" }));
        let text = if s.has(Role::Guide) { "Asked for help" } else { "No helper is connected" };
        s.send_to(|c| c.role == Role::Overlay, &json!({ "t": "say", "text": text }));
    }

    fn reply(&self, s: &mut State, kind: &str) {
        if kind == "help" {
            return self.help(s);
        }
        if !["ok", "again", "where"].contains(&kind) {
            return;
        }
        s.send_to(|_| true, &json!({ "t": "reply", "kind": kind }));
        // The answer to a taught hint decides how soon it returns.
        let Some((said, at)) = &mut s.last_said else { return };
        if at.elapsed() > Duration::from_secs(60) {
            return;
        }
        let Some(n) = s.lessons.iter().position(|e| e.text == *said) else { return };
        match kind {
            "ok" => {
                said.clear(); // pressing it twice counts once
                self.move_lesson(s, n, true);
            }
            "again" => self.move_lesson(s, n, false),
            _ => {}
        }
    }

    fn set_settings(&self, s: &mut State, next: &Object, only: Option<&[&str]>) {
        let picked = check::pick_settings(next, only);
        if picked.iter().all(|(name, value)| s.settings.get(name) == Some(value)) {
            return;
        }
        s.settings.extend(picked);
        self.store.save("settings.json", &Value::Object(s.settings.clone()));
        self.broadcast_state(s);
        self.emit(Event::Settings);
    }

    fn set_paused(&self, s: &mut State, on: bool) {
        if s.paused == on {
            return;
        }
        s.paused = on;
        if on {
            s.send_to(|_| true, &json!({ "t": "clear" }));
        } else {
            // Hints that came due meanwhile return one by one, not all at once.
            let now = Instant::now();
            for (n, lesson) in s.lessons.iter_mut().enumerate() {
                lesson.due = lesson.due.max(now + self.teach_quiet * (n as u32 + 1));
            }
        }
        self.broadcast_state(s);
        self.emit(Event::Paused(on));
    }

    fn keep_moment(self: &Arc<Self>, s: &mut State, text: String) {
        if s.saving {
            return;
        }
        let Some(save) = self.save_moment.clone().filter(|_| !s.closed()) else {
            return s.send_to(|_| true, &json!({ "t": "saved", "ok": false }));
        };
        s.saving = true;
        let (inner, game) = (self.clone(), s.card.clone().unwrap_or_default());
        self.runtime.spawn(async move {
            let ok = save(text, game).await;
            let mut s = inner.lock();
            s.saving = false;
            s.send_to(|_| true, &json!({ "t": "saved", "ok": ok }));
        });
    }

    fn frame(self: &Arc<Self>, s: &mut State, id: u64) {
        let closed = s.closed();
        let Some(client) = s.clients.iter_mut().find(|c| c.id == id) else { return };
        if client.waiting_for_frame {
            return;
        }
        let none = |reason: &str| text_message(&json!({ "t": "noframe", "reason": reason }));
        if closed {
            return client.send(none("paused"));
        }
        let Some(get) = self.get_frame.clone() else { return client.send(none("unavailable")) };
        client.waiting_for_frame = true;
        let inner = self.clone();
        self.runtime.spawn(async move {
            let picture = get().await.filter(|p| !p.is_empty());
            let mut s = inner.lock();
            let closed = s.closed(); // it may have been paused meanwhile
            let Some(client) = s.clients.iter_mut().find(|c| c.id == id) else { return };
            client.waiting_for_frame = false;
            client.send(match picture {
                _ if closed => none("paused"),
                Some(picture) => Message::Binary(picture.into()),
                None => none("unavailable"),
            });
        });
    }

    fn end_pairing(&self, s: &mut State, why: Option<&'static str>) {
        if let Some(pairing) = s.pairing.take() {
            pairing.until.abort();
            if let Some(why) = why {
                self.emit(Event::Pairing(why));
            }
        }
    }

    fn save_trusted(&self, s: &State) {
        let list: Vec<Value> = s.trusted.iter().map(|h| json!({ "id": h.id, "token": h.token, "name": h.name, "added": h.added })).collect();
        self.store.save("trusted.json", &Value::Array(list));
    }

    fn drop_sockets(&self, s: &mut State, helper: &str) {
        for client in s.clients.iter_mut().filter(|c| c.trusted.as_deref() == Some(helper)) {
            client.leaving = true;
            client.send(refuse("unauthorized"));
        }
    }

    /// Without a code: says which PC this is, so a helper can find it. With the right one: hands over the token.
    /// The code travels in a header of our own, which a web page elsewhere cannot send without permission.
    fn answer_pairing(&self, req: &Request<Incoming>) -> (StatusCode, Value) {
        let mut s = self.lock();
        let Some(pairing) = &mut s.pairing else { return (StatusCode::NOT_FOUND, json!({ "app": "navi" })) };
        let name = host_name();
        let Some(code) = req.headers().get("x-navi-code") else { return (StatusCode::OK, json!({ "app": "navi", "name": name })) };
        if !check::same_secret(code.to_str().unwrap_or_default(), &pairing.code) {
            pairing.tries -= 1;
            if pairing.tries == 0 {
                self.end_pairing(&mut s, Some("locked"));
            }
            return (StatusCode::FORBIDDEN, json!({ "app": "navi" }));
        }
        let header = |name: &str| req.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
        let id = header("x-navi-device");
        let answer = if check::device(id) {
            let helper = Helper { id: id.to_owned(), token: random_hex(16), name: device_name(header("x-navi-name")), added: now_ms() };
            self.drop_sockets(&mut s, id); // its old token ends here
            s.trusted.retain(|h| h.id != id);
            s.trusted.push(helper.clone());
            let extra = s.trusted.len().saturating_sub(MAX_TRUSTED);
            s.trusted.drain(..extra);
            self.save_trusted(&s);
            json!({ "app": "navi", "name": name, "token": helper.token, "trusted": true })
        } else {
            json!({ "app": "navi", "name": name, "token": self.token }) // Navi 0.5.0
        };
        self.end_pairing(&mut s, Some("paired"));
        (StatusCode::OK, answer)
    }

    /// Lets a trusted helper find this PC again at a new address. It learns that this is the right PC, because only that
    /// one can make the proof; nobody else learns more than "Navi runs here". The token itself is never sent.
    fn answer_trust(&self, req: &Request<Incoming>) -> (StatusCode, Value) {
        let header = |name: &str| req.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
        let (id, nonce) = (header("x-navi-device"), header("x-navi-nonce"));
        match self.lock().trusted.iter().find(|h| h.id == id) {
            Some(helper) if check::hex(nonce, 32) => (StatusCode::OK, json!({ "app": "navi", "proof": trust_proof(&helper.token, nonce) })),
            _ => (StatusCode::NOT_FOUND, json!({ "app": "navi" })),
        }
    }

    /// Returns false when the connection has to end.
    fn hello(&self, id: u64, msg: &Object, out: &mpsc::UnboundedSender<Message>) -> bool {
        let word = |name: &str| msg.get(name).and_then(Value::as_str).unwrap_or_default();
        let role = match word("role") {
            "guide" => Role::Guide,
            "overlay" => Role::Overlay,
            _ => return false,
        };
        let mut s = self.lock();
        let token = word("token");
        let helper = s.trusted.iter().filter(|_| role == Role::Guide).find(|h| check::same_secret(token, &h.token)).map(|h| h.id.clone());
        if word("t") != "hello" || (helper.is_none() && !check::same_secret(token, &self.token)) {
            return false;
        }
        // Nobody starts watching unnoticed. A phone that drops off for a moment is not news.
        let recent = s.last_guide.is_some_and(|at| at.elapsed() < Duration::from_secs(60));
        if role == Role::Guide && !s.has(Role::Guide) && !s.closed() && !recent {
            s.send_to(|c| c.role == Role::Overlay, &json!({ "t": "watching" }));
            s.unannounced = !s.has(Role::Overlay);
        }
        let client = Client { id, role, name: String::new(), color: None, trusted: helper, waiting_for_frame: false, leaving: false, out: out.clone() };
        s.clients.push(client);
        if role == Role::Guide {
            self.broadcast_state(&s);
            if !s.boxes.is_empty() {
                s.send_to(|c| c.id == id, &json!({ "t": "boxes", "boxes": s.boxes }));
            }
        } else {
            s.send_to(|c| c.id == id, &self.state_message(&s));
            if std::mem::take(&mut s.unannounced) && s.has(Role::Guide) {
                s.send_to(|c| c.id == id, &json!({ "t": "watching" }));
            }
            self.emit(Event::Overlay);
        }
        true
    }

    fn goodbye(&self, id: u64) {
        let mut s = self.lock();
        let Some(n) = s.clients.iter().position(|c| c.id == id) else { return };
        if s.clients.remove(n).role == Role::Guide {
            s.last_guide = Some(Instant::now());
            self.broadcast_state(&s);
        } else if !s.has(Role::Overlay) {
            s.boxes.clear();
            self.set_visible(&mut s, false);
        }
    }

    fn message(self: &Arc<Self>, id: u64, msg: &Object) {
        let mut guard = self.lock();
        let s = &mut *guard;
        let Some(client) = s.clients.iter().find(|c| c.id == id && !c.leaving) else { return };
        let kind = msg.get("t").and_then(Value::as_str).unwrap_or_default();
        if client.role == Role::Overlay {
            self.from_overlay(s, id, kind, msg);
        } else {
            self.from_guide(s, id, kind, msg);
        }
    }

    fn from_overlay(self: &Arc<Self>, s: &mut State, id: u64, kind: &str, msg: &Object) {
        let on = msg.get("on").and_then(Value::as_bool);
        match (kind, on) {
            ("visible", Some(on)) => self.set_visible(s, on),
            ("pause", Some(on)) => self.set_paused(s, on),
            // From the controller, or the player's page.
            ("reply", _) => self.reply(s, msg.get("kind").and_then(Value::as_str).unwrap_or_default()),
            ("drawn", _) => {
                if let Some(stroke) = check::text(msg.get("id"), 64) {
                    s.send_to(|c| c.role == Role::Guide, &json!({ "t": "drawn", "id": stroke }));
                }
            }
            ("frame", _) if self.second_screen => self.frame(s, id),
            ("boxes", _) => {
                let Some(boxes) = msg.get("boxes").and_then(Value::as_object) else { return };
                let fine = |b: &&Value| b.as_array().is_some_and(|b| b.len() == 4 && b.iter().all(check::unit));
                s.boxes = ITEMS.iter().filter_map(|item| Some((item.to_string(), boxes.get(*item).filter(fine)?.clone()))).collect();
                s.send_to(|c| c.role == Role::Guide, &json!({ "t": "boxes", "boxes": s.boxes }));
            }
            _ => {}
        }
    }

    fn from_guide(self: &Arc<Self>, s: &mut State, id: u64, kind: &str, msg: &Object) {
        // While Navi is paused or has stepped aside, nothing new reaches the screen.
        if s.closed() && ["stroke", "say", "cheer", "picture", "teach"].contains(&kind) {
            return;
        }
        let others = |c: &Client| c.id != id;
        match kind {
            "stroke" => {
                if let Some(stroke) = check::stroke(msg, id) {
                    s.send_to(others, &stroke);
                }
            }
            "remove" => {
                if let Some(stroke) = check::text(msg.get("id"), 64) {
                    s.send_to(others, &json!({ "t": "remove", "id": stroke }));
                }
            }
            "clear" | "picture.hide" => s.send_to(others, &json!({ "t": kind })),
            "say" => {
                if let Some(text) = check::text(msg.get("text"), 200) {
                    self.say(s, id, text, id);
                }
            }
            "cheer" => {
                if let Some(text) = check::text(msg.get("text"), 40) {
                    s.send_to(others, &json!({ "t": "cheer", "text": text, "by": id }));
                }
            }
            "picture" => {
                if let (Some(jpeg), Some(keep)) = (check::jpeg(msg.get("jpeg")), msg.get("keep").and_then(Value::as_bool)) {
                    s.send_to(|c| c.role == Role::Overlay, &json!({ "t": "picture", "jpeg": jpeg, "keep": keep, "by": id }));
                }
            }
            "teach" => {
                let Some(text) = check::text(msg.get("text"), 200) else { return };
                s.lessons.retain(|e| e.text != text);
                if s.lessons.len() >= 10 {
                    s.lessons.remove(0);
                }
                if let Some(gap) = self.teach_gaps.first() {
                    s.lessons.push(Lesson { text: text.to_owned(), by: id, step: 0, due: Instant::now() + *gap });
                }
                self.say(s, id, text, id);
                self.broadcast_state(s);
            }
            "teach.stop" => {
                let text = msg.get("text").and_then(Value::as_str);
                s.lessons.retain(|e| Some(e.text.as_str()) != text);
                self.broadcast_state(s);
            }
            "quests" => {
                let (Some(show), Some(items)) = (msg.get("show").and_then(Value::as_bool), check::quest_items(msg.get("items"))) else { return };
                // The helper names the game, so a list never lands on a game that has just started.
                let game = match msg.get("game") {
                    None => s.game.clone(),
                    Some(game) if game == "" => String::new(),
                    game => match check::game_name(game) {
                        Some(game) => game.to_owned(),
                        None => return,
                    },
                };
                s.quests_shown = show;
                if items.is_empty() {
                    s.quests.shift_remove(&game);
                } else {
                    s.quests.insert(game, Value::Array(items));
                }
                self.store.save("quests.json", &s.quests_json());
                self.broadcast_state(s);
            }
            "game" => {
                let game = match msg.get("game") {
                    Some(game) if game == "" => "",
                    game => match check::game_name(game) {
                        Some(game) => game,
                        None => return,
                    },
                };
                if !s.seen_game.is_empty() && !game.is_empty() {
                    s.game_names.insert(s.seen_game.clone(), game.into()); // right from now on
                }
                if s.game == game {
                    self.store.save("games.json", &s.games_json());
                } else {
                    self.set_game(s, game);
                }
            }
            "layout" => {
                let Some(item) = msg.get("item").and_then(Value::as_str).filter(|i| ITEMS.contains(i)) else { return };
                match msg.get("place") {
                    Some(Value::Null) => drop(s.layout.shift_remove(item)),
                    place => match check::place(place) {
                        Some(place) => drop(s.layout.insert(item.to_owned(), place)),
                        None => return,
                    },
                }
                if msg.get("done") == Some(&Value::Bool(true)) {
                    self.store.save("layout.json", &Value::Object(s.layout.clone()));
                    self.broadcast_state(s);
                } else {
                    // While dragging, only the screen itself needs to know.
                    s.send_to(|c| c.role == Role::Overlay, &json!({ "t": "layout", "layout": s.layout }));
                }
            }
            "settings" => self.set_settings(s, msg, Some(&GUIDE_SETTINGS)),
            "me" => {
                let Some(name) = msg.get("name").and_then(Value::as_str).filter(|n| check::len16(n) <= 20) else { return };
                let color = match msg.get("color") {
                    Some(Value::Null) => None,
                    Some(Value::String(color)) if FAIRY_COLORS.contains(&color.as_str()) => Some(color.clone()),
                    _ => return,
                };
                if let Some(client) = s.clients.iter_mut().find(|c| c.id == id) {
                    client.name = name.trim().to_owned();
                    client.color = color;
                }
                self.broadcast_state(s);
            }
            "journal" => {
                if let Some(text) = msg.get("text").and_then(Value::as_str).filter(|t| check::len16(t) <= 120) {
                    self.keep_moment(s, text.to_owned());
                }
            }
            "card" => {
                let next = match msg.get("game") {
                    Some(Value::Null) => None,
                    game => Some(check::game_name(game)),
                };
                s.follow_card = next.is_some();
                let card = match next {
                    None => None,
                    Some(Some(game)) if s.notes.contains_key(game) => Some(game.to_owned()),
                    _ => return,
                };
                if s.card != card {
                    s.card = card;
                    self.broadcast_state(s);
                }
            }
            "hintTop" => {
                if let Some(on) = msg.get("on").and_then(Value::as_bool).filter(|on| *on != s.hint_top) {
                    s.hint_top = on;
                    s.layout.shift_remove("hint"); // top or bottom, not where it was dragged
                    self.store.save("layout.json", &Value::Object(s.layout.clone()));
                    self.broadcast_state(s);
                }
            }
            "notes.save" => {
                if let (Some(game), Some(items)) = (check::game_name(msg.get("game")), check::notes_items(msg.get("items"))) {
                    s.notes.insert(game.to_owned(), items);
                    self.store.save("notes.json", &Value::Object(s.notes.clone()));
                    self.broadcast_state(s);
                }
            }
            "notes.delete" => {
                let Some(game) = check::game_name(msg.get("game")) else { return };
                if s.notes.shift_remove(game).is_some() {
                    if s.card.as_deref() == Some(game) {
                        s.card = None;
                    }
                    self.store.save("notes.json", &Value::Object(s.notes.clone()));
                    self.broadcast_state(s);
                }
            }
            "frame" => self.frame(s, id),
            _ => {}
        }
    }

    /// One helper or overlay, from its first message to its last.
    async fn socket(self: Arc<Self>, stream: TokioIo<hyper::upgrade::Upgraded>) {
        let config = WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE)).max_frame_size(Some(MAX_MESSAGE));
        let (mut sink, mut incoming) = WebSocketStream::from_raw_socket(stream, WsRole::Server, Some(config)).await.split();
        let (out, mut waiting) = mpsc::unbounded_channel::<Message>();
        let id = {
            let mut s = self.lock();
            s.next_id += 1;
            s.next_id
        };
        // Apart from reading, so that a picture on its way to a slow phone does not hold up what it draws.
        let writer = async move {
            while let Some(message) = waiting.recv().await {
                let last = message.is_close();
                if sink.send(message).await.is_err() {
                    return;
                }
                if last {
                    return tokio::time::sleep(Duration::from_secs(2)).await; // for the other side to answer
                }
            }
        };
        let reader = async {
            let deadline = tokio::time::Instant::now() + AUTH_TIMEOUT;
            let mut known = false;
            let mut refused = false;
            loop {
                let next = if known || refused {
                    incoming.next().await
                } else {
                    match tokio::time::timeout_at(deadline, incoming.next()).await {
                        Ok(next) => next,
                        Err(_) => {
                            let _ = out.send(refuse("auth timeout"));
                            refused = true;
                            continue;
                        }
                    }
                };
                let text = match next {
                    Some(Ok(Message::Text(text))) => text,
                    Some(Ok(_)) => continue,
                    _ => return,
                };
                if refused {
                    continue;
                }
                let msg = serde_json::from_str::<Value>(&text).ok();
                let msg = msg.as_ref().and_then(Value::as_object).filter(|m| m.get("t").is_some_and(Value::is_string));
                match msg {
                    Some(msg) if known => self.message(id, msg),
                    Some(msg) if self.hello(id, msg, &out) => known = true,
                    _ if known => {}
                    _ => {
                        let _ = out.send(refuse("unauthorized"));
                        refused = true;
                    }
                }
            }
        };
        tokio::select! { _ = reader => {}, _ = writer => {} }
        self.goodbye(id);
    }

    fn respond(self: &Arc<Self>, mut req: Request<Incoming>, sockets: &mpsc::UnboundedSender<hyper::upgrade::OnUpgrade>) -> Response<Full<Bytes>> {
        let plain = |status: StatusCode, text: &'static str| build(status, "text/plain; charset=utf-8", Bytes::from_static(text.as_bytes()));
        let whole = req.uri().path_and_query().map_or("/", |p| p.as_str()).to_owned();
        let from_app = whole == "/pair" && req.headers().get(header::ORIGIN).is_some_and(|o| o == APP_ORIGIN);
        let asks_json = req.method() == Method::GET && (whole == "/pair" || whole == "/trust");

        let mut res = if from_app && req.method() == Method::OPTIONS {
            let mut res = build(StatusCode::NO_CONTENT, "", Bytes::new());
            res.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("X-Navi-Code, X-Navi-Device, X-Navi-Name"));
            res.headers_mut().insert("access-control-allow-private-network", HeaderValue::from_static("true"));
            res
        } else if req.method() != Method::GET && req.method() != Method::HEAD {
            plain(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed")
        } else if asks_json {
            let (status, body) = if whole == "/pair" { self.answer_pairing(&req) } else { self.answer_trust(&req) };
            let mut res = build(status, "application/json; charset=utf-8", body.to_string().into());
            res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            res
        } else if req.headers().contains_key(header::UPGRADE) {
            let wants = |name: header::HeaderName, word: &str| {
                req.headers().get(name).and_then(|v| v.to_str().ok()).is_some_and(|v| v.to_ascii_lowercase().contains(word))
            };
            let right = req.uri().path() == "/ws" && wants(header::UPGRADE, "websocket") && wants(header::CONNECTION, "upgrade") && wants(header::SEC_WEBSOCKET_VERSION, "13");
            match req.headers().get(header::SEC_WEBSOCKET_KEY).filter(|_| right).map(|key| derive_accept_key(key.as_bytes())) {
                None => plain(StatusCode::BAD_REQUEST, "Bad Request"),
                Some(accept) => {
                    let _ = sockets.send(hyper::upgrade::on(&mut req));
                    let mut res = build(StatusCode::SWITCHING_PROTOCOLS, "", Bytes::new());
                    res.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
                    res.headers_mut().insert(header::UPGRADE, HeaderValue::from_static("websocket"));
                    res.headers_mut().insert(header::SEC_WEBSOCKET_ACCEPT, HeaderValue::from_str(&accept).expect("base64"));
                    res
                }
            }
        } else {
            match static_file(req.uri().path()) {
                Ok(file) => file,
                Err(StatusCode::BAD_REQUEST) => plain(StatusCode::BAD_REQUEST, "Bad Request"),
                Err(status) => plain(status, "Not Found"),
            }
        };
        let headers = res.headers_mut();
        headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
        headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
        if from_app {
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static(APP_ORIGIN));
            headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        }
        res
    }

    async fn connection(self: Arc<Self>, stream: TcpStream) {
        let _ = stream.set_nodelay(true);
        let (sockets, mut upgrades) = mpsc::unbounded_channel();
        let inner = self.clone();
        let service = hyper::service::service_fn(move |req| {
            let res = inner.respond(req, &sockets);
            async move { Ok::<_, std::convert::Infallible>(res) }
        });
        let http = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), service).with_upgrades();
        let _ = http.await;
        if let Some(Ok(upgraded)) = match upgrades.try_recv() {
            Ok(upgrade) => Some(upgrade.await),
            Err(_) => None,
        } {
            self.socket(TokioIo::new(upgraded)).await;
        }
    }

    async fn run(self: Arc<Self>, listener: TcpListener, mut stop: watch::Receiver<bool>) {
        let mut connections = JoinSet::new();
        let mut lessons = tokio::time::interval(self.teach_quiet.clamp(Duration::from_millis(10), Duration::from_secs(5)));
        loop {
            tokio::select! {
                _ = stop.changed() => break,
                _ = lessons.tick() => self.teach(),
                Some(_) = connections.join_next() => {}
                accepted = listener.accept() => match accepted {
                    Ok((stream, _)) => drop(connections.spawn(self.clone().connection(stream))),
                    Err(_) => tokio::time::sleep(Duration::from_millis(50)).await, // out of sockets: some will close
                },
            }
        }
        drop(listener);
        connections.shutdown().await; // a browser holding one open must not stall quitting
    }
}

/// What a helper calls itself: a header can only carry plain characters, hence the encoding.
fn device_name(header: &str) -> String {
    let name = decode(header).unwrap_or_default();
    let clean: String = name.chars().filter(|c| !matches!(c, '\0'..='\u{1f}' | '\u{7f}')).collect();
    let name = check::cut16(clean.trim(), 64);
    if name.is_empty() { "A helper".into() } else { name }
}

fn build(status: StatusCode, mime: &'static str, body: Bytes) -> Response<Full<Bytes>> {
    let mut res = Response::new(Full::new(body));
    *res.status_mut() = status;
    if !mime.is_empty() {
        res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    }
    res
}

/// The pages are part of the program, so there is no way out of their folder.
fn static_file(path: &str) -> Result<Response<Full<Bytes>>, StatusCode> {
    let path = decode(path).filter(|p| !p.contains(['\0', '\\'])).ok_or(StatusCode::BAD_REQUEST)?;
    let name = match path.as_str() {
        "/" => "guide.html",
        "/player" => "player.html",
        "/overlay" => "overlay.html",
        other => other.trim_start_matches('/'),
    };
    let file = PUBLIC.get_file(name).ok_or(StatusCode::NOT_FOUND)?;
    let mime = match name.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    };
    let mut res = build(StatusCode::OK, mime, Bytes::from_static(file.contents()));
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    if name.ends_with(".html") {
        res.headers_mut().insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(HTML_CSP));
    }
    Ok(res)
}

fn load_quests(store: &Store) -> (bool, Object) {
    let mut saved = store.object("quests.json");
    let shown = saved.get("show") == Some(&Value::Bool(true));
    let games = match saved.shift_remove("games") {
        Some(Value::Object(games)) => games,
        _ => Map::from_iter([(String::new(), saved.shift_remove("items").unwrap_or_default())]),
    };
    let fine = |(game, items): (String, Value)| {
        let items = check::quest_items(Some(&items)).filter(|i| !i.is_empty())?;
        (check::len16(&game) <= 80).then_some((game, Value::Array(items)))
    };
    (shown, games.into_iter().filter_map(fine).collect())
}

fn load_trusted(store: &Store) -> Vec<Helper> {
    let Some(Value::Array(list)) = store.load("trusted.json") else { return Vec::new() };
    let read = |h: &Value| {
        let word = |name: &str| h.get(name)?.as_str();
        Some(Helper {
            id: word("id").filter(|id| check::device(id))?.to_owned(),
            token: word("token").filter(|t| check::hex(t, 32))?.to_owned(),
            name: check::cut16(word("name")?, 64),
            added: h.get("added")?.as_f64()? as u64,
        })
    };
    list.iter().filter_map(read).collect()
}

impl Server {
    /// Starts listening. The receiver tells what the app itself has to react to.
    pub async fn start(options: Options) -> std::io::Result<(Server, mpsc::UnboundedReceiver<Event>)> {
        let store = options.store;
        let token = match options.token.filter(|t| !t.is_empty()) {
            Some(token) => token,
            None => store.token()?,
        };
        let notes = store.notes()?;
        let (quests_shown, quests) = load_quests(&store);
        let mut games = store.object("games.json");
        let game = check::game_name(games.get("current")).unwrap_or_default().to_owned();
        let mut game_names = match games.shift_remove("names") {
            Some(Value::Object(names)) => names,
            _ => Map::new(),
        };
        game_names.retain(|_, name| check::game_name(Some(name)).is_some());
        let saved_layout = store.object("layout.json");
        let mut layout: Object = ITEMS.iter().filter_map(|i| Some((i.to_string(), check::place(saved_layout.get(*i))?))).collect();

        let mut raw = store.object("settings.json");
        let saved = check::pick_settings(&raw, None);
        let sized = saved.contains_key("boxSize");
        let mut settings = check::default_settings();
        settings.extend(saved);

        let listener = TcpListener::bind(options.address).await?;
        let port = listener.local_addr()?.port();
        if !sized {
            // Up to 0.9.0 everything was drawn 1 / 0.45 times as big. What was resized by hand keeps the size it had.
            for place in layout.values_mut() {
                let size = place["size"].as_f64().unwrap_or(1.0);
                if size != 1.0 {
                    place["size"] = (size / 0.45).clamp(0.5, 2.5).into();
                }
            }
            store.save("layout.json", &Value::Object(layout.clone()));
            raw.insert("boxSize".into(), 100.into());
            store.save("settings.json", &Value::Object(raw));
        }

        let state = State {
            clients: Vec::new(),
            next_id: 0,
            trusted: load_trusted(&store),
            notes,
            quests,
            quests_shown,
            game,
            game_names,
            seen_game: String::new(),
            layout,
            boxes: Map::new(),
            settings,
            card: None,
            follow_card: false,
            hint_top: false,
            paused: false,
            blocked: None,
            visible: false,
            lessons: Vec::new(),
            last_said: None,
            saving: false,
            pairing: None,
            last_guide: None,
            unannounced: false,
            screen: options.screen,
        };
        let (events, receiver) = mpsc::unbounded_channel();
        let (stop, stopped) = watch::channel(false);
        let inner = Arc::new(Inner {
            state: Mutex::new(state),
            store,
            token,
            port,
            get_frame: options.get_frame,
            save_moment: options.save_moment,
            second_screen: options.second_screen,
            teach_gaps: options.teach_gaps,
            teach_quiet: options.teach_quiet,
            events,
            stop,
            runtime: tokio::runtime::Handle::current(),
        });
        tokio::spawn(inner.clone().run(listener, stopped));
        Ok((Server(inner), receiver))
    }

    pub fn token(&self) -> &str {
        &self.0.token
    }

    pub fn port(&self) -> u16 {
        self.0.port
    }

    /// Whether something can be drawn at all.
    pub fn open(&self) -> bool {
        !self.0.lock().closed()
    }

    pub fn paused(&self) -> bool {
        self.0.lock().paused
    }

    pub fn settings(&self) -> Object {
        self.0.lock().settings.clone()
    }

    pub fn guides(&self) -> Vec<Value> {
        self.0.lock().guide_list()
    }

    pub fn trusted(&self) -> Vec<Value> {
        let s = self.0.lock();
        let here = |id: &str| s.clients.iter().any(|c| c.trusted.as_deref() == Some(id));
        s.trusted.iter().map(|h| json!({ "id": h.id, "name": h.name, "added": h.added, "here": here(&h.id) })).collect()
    }

    pub fn remove_trusted(&self, id: &str) {
        let mut s = self.0.lock();
        let before = s.trusted.len();
        s.trusted.retain(|h| h.id != id);
        if s.trusted.len() != before {
            self.0.save_trusted(&s);
            self.0.drop_sockets(&mut s, id);
            self.0.broadcast_state(&s);
        }
    }

    /// Shows the player what a helper's mark and hint look like. False while nothing may be drawn.
    pub fn demo(&self) -> bool {
        let s = self.0.lock();
        if s.closed() || !s.has(Role::Overlay) {
            return false;
        }
        let overlay = |c: &Client| c.role == Role::Overlay;
        s.send_to(overlay, &json!({ "t": "stroke", "id": format!("demo-{}", now_ms()), "kind": "ping", "color": "#ffd83d", "points": [[0.5, 0.2]], "pin": false, "by": 0 }));
        s.send_to(overlay, &json!({ "t": "say", "text": "Your helper says *hello*", "by": 0 }));
        true
    }

    /// The game in front. A new one brings its notes and quests; the helper's own choice stays until then.
    pub fn set_seen_game(&self, id: &str, title: &str) {
        let mut s = self.0.lock();
        if s.closed() || s.seen_game == id {
            return;
        }
        s.seen_game = id.to_owned();
        if !s.game_names.contains_key(id) {
            let mut known = s.notes.keys().chain(s.quests.keys()).cloned().chain(packs());
            let name = known.find(|name| !name.is_empty() && check::same_game(name, title)).unwrap_or_else(|| title.to_owned());
            drop(known);
            s.game_names.insert(id.to_owned(), name.into());
            self.0.store.save("games.json", &s.games_json());
        }
        let name = s.game_names[id].as_str().unwrap_or_default().to_owned();
        self.0.set_game(&mut s, &name);
    }

    pub fn set_settings(&self, next: &Object) {
        self.0.set_settings(&mut self.0.lock(), next, None);
    }

    pub fn reply(&self, kind: &str) {
        self.0.reply(&mut self.0.lock(), kind);
    }

    pub fn keep_moment(&self) {
        self.0.keep_moment(&mut self.0.lock(), String::new());
    }

    pub fn set_paused(&self, on: bool) {
        self.0.set_paused(&mut self.0.lock(), on);
    }

    pub fn set_blocked(&self, name: Option<&str>) {
        let mut s = self.0.lock();
        if s.blocked.as_deref() == name {
            return;
        }
        s.blocked = name.map(str::to_owned);
        if name.is_some() {
            s.send_to(|_| true, &json!({ "t": "clear" }));
        }
        self.0.broadcast_state(&s);
    }

    pub fn set_screen(&self, w: f64, h: f64) {
        if w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0 {
            let mut s = self.0.lock();
            s.screen = (w, h);
            self.0.broadcast_state(&s);
        }
    }

    /// Returns a new 6-digit code. The pairing event tells how it ended.
    pub fn open_pairing(&self) -> String {
        let mut s = self.0.lock();
        self.0.end_pairing(&mut s, None);
        // Out of 2^64, a million leaves no code measurably likelier than another.
        let code = format!("{:06}", getrandom::u64().expect("the system has no random numbers") % 1_000_000);
        let inner = self.0.clone();
        let until = self.0.runtime.spawn(async move {
            tokio::time::sleep(PAIR_LIFE).await;
            inner.end_pairing(&mut inner.lock(), Some("expired"));
        });
        s.pairing = Some(Pairing { code: code.clone(), tries: PAIR_TRIES, until: until.abort_handle() });
        code
    }

    pub fn close_pairing(&self) {
        self.0.end_pairing(&mut self.0.lock(), None);
    }

    /// Ends every connection. Comes back once the port is free again.
    pub async fn close(&self) {
        self.close_pairing();
        let _ = self.0.stop.send(true);
        self.0.stop.closed().await;
    }
}
