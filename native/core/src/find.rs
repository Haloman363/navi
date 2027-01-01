//! The helper's side of pairing: finds PCs that are showing a pairing code, and trades that code for the token.
use futures_util::{stream, StreamExt};
use serde_json::{json, Value};
use std::future::Future;
use std::net::Ipv4Addr;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::check;
use crate::server::{host_name, trust_proof, PORT};
use crate::store::random_hex;

pub fn lan_addresses() -> Vec<Ipv4Addr> {
    let all = if_addrs::get_if_addrs().unwrap_or_default();
    all.into_iter()
        .filter(|i| !i.is_loopback())
        .filter_map(|i| match i.ip() {
            std::net::IpAddr::V4(ip) => Some(ip),
            _ => None,
        })
        .collect()
}

/// "192.168.1.5", "192.168.1.5:47800" or a PC's name.
pub fn parse_address(text: &str) -> Option<(String, u16)> {
    let text = text.trim();
    let (host, port) = match text.split_once(':') {
        Some((host, port)) => (host, port.bytes().all(|b| b.is_ascii_digit()).then(|| port.parse().ok())??),
        None => (text, PORT),
    };
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'.' || b == b'-';
    (port > 0 && (1..=253).contains(&host.len()) && host.bytes().all(plain)).then(|| (host.to_owned(), port))
}

/// A link like http://192.168.1.20:47800/#token, taken apart.
#[derive(Debug, Clone, PartialEq)]
pub struct Link {
    pub host: String,
    pub port: u16,
    pub token: String,
}

impl Link {
    pub fn parse(text: &str) -> Option<Link> {
        let (address, token) = text.trim().strip_prefix("http://")?.split_once("/#")?;
        let (_, port) = address.split_once(':')?;
        let (host, _) = parse_address(address).filter(|_| !port.is_empty())?;
        check::hex(token, 32).then(|| Link { host: host.to_ascii_lowercase(), port: port.parse().unwrap_or(PORT), token: token.to_ascii_lowercase() })
    }

    pub fn origin(&self) -> String {
        format!("http://{}:{}", self.host, self.port)
    }
}

impl std::fmt::Display for Link {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "http://{}:{}/#{}", self.host, self.port, self.token)
    }
}

struct Answer {
    status: u16,
    body: Option<Value>, // only from a Navi
    text: String,
}

impl Answer {
    fn word(&self, name: &str) -> Option<&str> {
        self.body.as_ref()?.get(name)?.as_str().filter(|s| !s.is_empty())
    }
}

/// None when nothing useful answered. Only the start of a long text counts.
async fn ask(host: &str, port: u16, path: &str, headers: &[(&str, &str)], timeout: Duration) -> Option<Answer> {
    let talk = async {
        let mut stream = TcpStream::connect((host, port)).await.ok()?;
        // 1.0, so that the answer comes in one piece and the connection ends with it.
        let mut request = format!("GET {path} HTTP/1.0\r\nHost: {host}:{port}\r\n");
        for (name, value) in headers {
            request += &format!("{name}: {value}\r\n");
        }
        stream.write_all((request + "\r\n").as_bytes()).await.ok()?;
        let mut raw = Vec::new();
        if let Err(err) = stream.take(16 * 1024).read_to_end(&mut raw).await {
            if raw.is_empty() {
                return Some(Err(err));
            }
        }
        Some(Ok(raw))
    };
    let raw = tokio::time::timeout(timeout, talk).await.ok()??.ok()?;
    let raw = String::from_utf8_lossy(&raw);
    let (head, text) = raw.split_once("\r\n\r\n")?;
    let status = head.strip_prefix("HTTP/1.")?.get(2..5)?.parse().ok()?;
    let body = serde_json::from_str::<Value>(text).ok().filter(|b| b.get("app").is_some_and(|a| a == "navi"));
    Some(Answer { status, body, text: text.to_owned() })
}

const SOON: Duration = Duration::from_millis(1500);

/// Tries the 254 addresses next to each of this PC's own, and collects what check() makes of them.
async fn scan<T, F: Future<Output = Option<T>>>(own: &[Ipv4Addr], check: impl Fn(String) -> F) -> Vec<T> {
    let mut hosts: Vec<Ipv4Addr> = own
        .iter()
        .flat_map(|ip| {
            let [a, b, c, _] = ip.octets();
            (1..=254).map(move |d| Ipv4Addr::new(a, b, c, d))
        })
        .filter(|ip| !own.contains(ip))
        .collect();
    hosts.sort();
    hosts.dedup();
    // All of one network at once: an address where nobody lives costs the whole wait.
    stream::iter(hosts).map(|ip| check(ip.to_string())).buffer_unordered(256).filter_map(|found| async { found }).collect().await
}

/// Every PC that runs Navi: { address, name, state }. state: 'ready' (shows a code), 'closed' (does not, so its name
/// stays unknown), or 'old' (before 0.5.0, which had no codes).
pub async fn find_players(port: u16, own: &[Ipv4Addr]) -> Vec<Value> {
    let mut found = scan(own, |host| async move {
        let answer = ask(&host, port, "/pair", &[], SOON).await?;
        let address = format!("{host}:{port}");
        if answer.status == 200 && answer.body.is_some() {
            let name = check::cut16(answer.word("name").unwrap_or(&host), 64);
            return Some(json!({ "address": address, "name": name, "state": "ready" }));
        }
        if answer.status != 404 {
            return None;
        }
        if answer.body.is_some() {
            return Some(json!({ "address": address, "name": host, "state": "closed" }));
        }
        let home = ask(&host, port, "/", &[], SOON).await?;
        home.text.contains("<title>Navi Guide</title>").then(|| json!({ "address": address, "name": host, "state": "old" }))
    })
    .await;
    found.sort_by_key(|p| p["name"].as_str().unwrap_or_default().to_lowercase());
    found
}

#[derive(Debug, PartialEq)]
pub enum Trusted {
    At(Link),
    /// It is there, but no longer lets this PC in.
    Removed,
    Nowhere,
}

/// Finds a PC that trusts this one, also when its address has changed.
pub async fn find_trusted(link: &Link, device: &str, own: &[Ipv4Addr]) -> Trusted {
    let check = |host: String| async move {
        let nonce = random_hex(16);
        let answer = ask(&host, link.port, "/trust", &[("X-Navi-Device", device), ("X-Navi-Nonce", &nonce)], SOON).await?;
        answer.body.as_ref()?;
        let right = answer.word("proof").is_some_and(|p| check::same_secret(p, &trust_proof(&link.token, &nonce)));
        Some(if right { Trusted::At(Link { host, ..link.clone() }) } else { Trusted::Removed })
    };
    let last = check(link.host.clone()).await;
    if let Some(Trusted::At(_)) = last {
        return last.unwrap();
    }
    let others = scan(own, check).await;
    others.into_iter().find(|t| matches!(t, Trusted::At(_))).or(last).unwrap_or(Trusted::Nowhere)
}

/// decodeURIComponent
pub fn decode(text: &str) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    while let Some(b) = bytes.next() {
        if b != b'%' {
            out.push(b);
            continue;
        }
        let digit = |b: Option<u8>| (b? as char).to_digit(16);
        out.push((digit(bytes.next())? * 16 + digit(bytes.next())?) as u8);
    }
    String::from_utf8(out).ok()
}

/// encodeURIComponent
pub fn encode(text: &str) -> String {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b);
    text.bytes().map(|b| if plain(b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// device: this PC's own id, so that the player's PC can trust it. -> { link, name, trusted } or { error }
pub async fn pair(address: &str, code: &str, device: Option<&str>) -> Value {
    let error = |text: &str| json!({ "error": text });
    let Some((host, port)) = parse_address(address) else {
        return error("That address does not look right. It should be like 192.168.1.20.");
    };
    let digits: String = code.chars().filter(char::is_ascii_digit).collect();
    if digits.len() != 6 {
        return error("Type all six numbers.");
    }
    let name = encode(&host_name());
    let mut headers = vec![("X-Navi-Code", digits.as_str()), ("X-Navi-Name", &name)];
    headers.extend(device.map(|d| ("X-Navi-Device", d)));
    let Some(answer) = ask(&host, port, "/pair", &headers, Duration::from_secs(5)).await else {
        return error("That PC did not answer. Is Navi open there, and allowed through its firewall?");
    };
    if answer.status == 403 {
        return error("Those numbers are not right. Check them on their PC.");
    }
    match answer.word("token").filter(|t| answer.status == 200 && check::hex(t, 32)) {
        None => error("That PC is not showing any numbers. Open Navi there, choose Helpers, then Add another helper."),
        Some(token) => json!({
            "link": Link { host: host.clone(), port, token: token.to_owned() }.to_string(),
            "name": check::cut16(answer.word("name").unwrap_or(&host), 64),
            "trusted": answer.body.as_ref().is_some_and(|b| b["trusted"] == true),
        }),
    }
}
