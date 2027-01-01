//! What a message may contain. Anything else is dropped. Lengths count UTF-16 units, as the pages do.
use serde_json::{json, Map, Value};

pub type Object = Map<String, Value>;

pub const ITEMS: [&str; 4] = ["hint", "card", "quests", "picture"];
pub const FAIRY_COLORS: [&str; 5] = ["blue", "gold", "rose", "green", "violet"];
/// The rest of the settings is for the player only.
pub const GUIDE_SETTINGS: [&str; 7] = ["color", "trail", "sound", "voice", "boxSize", "fairySize", "markSize"];

pub fn default_settings() -> Object {
    let all = json!({ "color": "blue", "trail": "sparks", "sound": "off", "boxSize": 100, "fairySize": 100, "markSize": 100,
        "voice": false, "pad": true, "updates": true, "safe": true, "second": false });
    match all {
        Value::Object(map) => map,
        _ => unreachable!(),
    }
}

/// The values of a setting that is chosen from a list of words.
pub fn words(name: &str) -> &'static [&'static str] {
    match name {
        "color" => &FAIRY_COLORS,
        "trail" => &["sparks", "stars", "none"],
        "sound" => &["off", "chime", "bell"],
        _ => &[],
    }
}

fn allowed(name: &str, value: &Value) -> bool {
    match name {
        "color" | "trail" | "sound" => value.as_str().is_some_and(|v| words(name).contains(&v)),
        "boxSize" | "fairySize" | "markSize" => value.as_f64().is_some_and(|n| (50.0..=250.0).contains(&n) && n % 10.0 == 0.0),
        "voice" | "pad" | "updates" | "safe" | "second" => value.is_boolean(),
        _ => false,
    }
}

/// Keeps only known settings with allowed values.
pub fn pick_settings(from: &Object, only: Option<&[&str]>) -> Object {
    from.iter()
        .filter(|(name, value)| only.is_none_or(|o| o.contains(&name.as_str())) && allowed(name, value))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect()
}

pub fn len16(s: &str) -> usize {
    // Never more units than bytes, so most need no counting.
    s.encode_utf16().count()
}

pub fn cut16(s: &str, max: usize) -> String {
    let mut units = 0;
    s.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= max
        })
        .collect()
}

/// Text of 1 to `max` units.
pub fn text(value: Option<&Value>, max: usize) -> Option<&str> {
    value?.as_str().filter(|s| !s.is_empty() && (s.len() <= max || len16(s) <= max))
}

pub fn game_name(value: Option<&Value>) -> Option<&str> {
    text(value, 80)
}

pub fn unit(value: &Value) -> bool {
    value.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n))
}

pub fn hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn device(s: &str) -> bool {
    hex(s, 16) && !s.bytes().any(|b| b.is_ascii_uppercase())
}

pub fn notes_items(value: Option<&Value>) -> Option<Value> {
    let items = value?.as_array().filter(|a| a.len() <= 60)?;
    let part = |item: &Value, name: &str, max: usize| item.get(name)?.as_str().filter(|s| len16(s) <= max).map(str::to_owned);
    items
        .iter()
        .map(|item| Some(json!({ "key": part(item, "key", 40)?, "text": part(item, "text", 300)? })))
        .collect::<Option<Vec<_>>>()
        .map(Value::Array)
}

pub fn quest_items(value: Option<&Value>) -> Option<Vec<Value>> {
    value?
        .as_array()
        .filter(|a| a.len() <= 30)?
        .iter()
        .map(|it| Some(json!({ "text": text(it.get("text"), 100)?, "done": it.get("done")?.as_bool()? })))
        .collect()
}

/// Where the helper put a thing on the player's screen: { x, y, size }, x and y of the middle.
pub fn place(value: Option<&Value>) -> Option<Value> {
    let p = value?.as_object()?;
    let (x, y, size) = (p.get("x")?, p.get("y")?, p.get("size")?);
    (unit(x) && unit(y) && size.as_f64().is_some_and(|s| (0.5..=2.5).contains(&s))).then(|| json!({ "x": x, "y": y, "size": size }))
}

pub fn stroke(msg: &Object, by: u64) -> Option<Value> {
    let id = text(msg.get("id"), 64)?;
    let color = msg.get("color")?.as_str().filter(|c| c.starts_with('#') && hex(&c[1..], 6))?;
    let pin = match msg.get("pin") {
        None => false,
        Some(pin) => pin.as_bool()?,
    };
    let kind = msg.get("kind")?.as_str()?;
    let points = msg.get("points")?.as_array()?;
    let count = match kind {
        "ping" => points.len() == 1,
        "circle" | "arrow" => points.len() == 2,
        "pen" => (1..=500).contains(&points.len()),
        _ => false,
    };
    let fine = |p: &Value| p.as_array().is_some_and(|p| p.len() == 2 && p.iter().all(unit));
    (count && points.iter().all(fine))
        .then(|| json!({ "t": "stroke", "id": id, "kind": kind, "color": color, "points": points, "pin": pin, "by": by }))
}

/// The start of a JPEG in base64.
pub fn jpeg(value: Option<&Value>) -> Option<&str> {
    let s = value?.as_str()?;
    let body = s.strip_prefix("/9j/")?;
    let body = body.strip_suffix("==").or_else(|| body.strip_suffix('=')).unwrap_or(body);
    (!body.is_empty() && body.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')).then_some(s)
}

/// Without caring about the time it takes, a comparison would give a token away piece by piece.
pub fn same_secret(a: &str, b: &str) -> bool {
    a.len() == b.len() && std::hint::black_box(a.bytes().zip(b.bytes()).fold(0, |diff, (x, y)| diff | (x ^ y))) == 0
}

fn plain_name(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

pub fn same_game(a: &str, b: &str) -> bool {
    plain_name(a) == plain_name(b)
}
