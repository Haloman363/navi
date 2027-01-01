//! The server without a window, driven by lines of JSON. The tests in test/ use it through test/native.js.
//! With pair, findPlayers, findTrusted or parseAddress first, it does just that.
//! Otherwise, standard input: { n, call, arg }. Answers { n, result } go to the file named first, events to standard output.
use navi_core::{find, server::*, store::Store};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::oneshot;

fn tell(value: Value) {
    println!("{value}");
}

async fn look(what: &str, arg: &Value) -> Option<Value> {
    let word = |name: &str| arg[name].as_str();
    let own: Vec<std::net::Ipv4Addr> = serde_json::from_value(arg["own"].clone()).unwrap_or_default();
    Some(match what {
        "parseAddress" => match find::parse_address(arg.as_str().unwrap_or_default()) {
            Some((host, port)) => json!({ "host": host, "port": port }),
            None => Value::Null,
        },
        "pair" => find::pair(word("address")?, word("code")?, word("device")).await,
        "findPlayers" => find::find_players(arg["port"].as_u64()? as u16, &own).await.into(),
        "findTrusted" => match find::find_trusted(&find::Link::parse(word("link")?).unwrap(), word("device")?, &own).await {
            find::Trusted::At(link) => json!({ "link": link.to_string() }),
            find::Trusted::Removed => json!({ "removed": true }),
            find::Trusted::Nowhere => json!({}),
        },
        _ => return None,
    })
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let first = args.next().unwrap();
    let options: Value = serde_json::from_str(&args.next().unwrap()).unwrap();
    if let Some(found) = look(&first, &options).await {
        return tell(found);
    }
    let mut answers = std::fs::OpenOptions::new().write(true).open(first).unwrap();
    let asked: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>> = Arc::default();
    let count = Arc::new(Mutex::new(0u64));
    let ask = {
        let asked = asked.clone();
        move |what: &str, arg: Value| {
            let id = { let mut n = count.lock().unwrap(); *n += 1; *n };
            let (tx, rx) = oneshot::channel();
            asked.lock().unwrap().insert(id, tx);
            tell(json!({ "ask": what, "id": id, "arg": arg }));
            async move { rx.await.unwrap_or_default() }
        }
    };
    let millis = |v: &Value| Duration::from_millis(v.as_u64().unwrap());
    let has = |name: &str| options[name] == true;
    let mut o = Options {
        store: Store(options["dataDir"].as_str().map(Into::into)),
        token: options["token"].as_str().map(Into::into),
        address: format!("{}:{}", options["host"].as_str().unwrap(), options["port"]).parse().unwrap(),
        second_screen: has("secondScreen"),
        ..Options::default()
    };
    if let Some(gaps) = options["teachGaps"].as_array() {
        o.teach_gaps = gaps.iter().map(millis).collect();
        o.teach_quiet = millis(&options["teachQuiet"]);
    }
    if has("getFrame") {
        let ask = ask.clone();
        o.get_frame = Some(Arc::new(move || {
            let answer = ask("getFrame", Value::Null);
            Box::pin(async move { serde_json::from_value(answer.await).ok() })
        }));
    }
    if has("saveMoment") {
        o.save_moment = Some(Arc::new(move |text, game| {
            let answer = ask("saveMoment", json!({ "text": text, "game": game }));
            Box::pin(async move { answer.await == true })
        }));
    }
    let (server, mut events) = match Server::start(o).await {
        Ok(started) => started,
        Err(err) => {
            let code = if err.kind() == std::io::ErrorKind::AddrInUse { "EADDRINUSE" } else { "OTHER" };
            return tell(json!({ "failed": code }));
        }
    };
    tell(json!({ "port": server.port(), "token": server.token() }));
    tokio::spawn(async move {
        while let Some(event) = events.recv().await {
            match event {
                Event::Visible(on) => tell(json!({ "event": "visible", "arg": on })),
                Event::Pairing(why) => tell(json!({ "event": "pairing", "arg": why })),
                _ => {}
            }
        }
    });
    let (lines, mut incoming) = tokio::sync::mpsc::unbounded_channel();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            let _ = lines.send(line);
        }
    });
    while let Some(line) = incoming.recv().await {
        let m: Value = serde_json::from_str(&line).unwrap();
        let arg = &m["arg"];
        let word = arg.as_str().unwrap_or_default();
        let mut result = Value::Null;
        match m["call"].as_str().unwrap() {
            "answer" => drop(asked.lock().unwrap().remove(&arg["id"].as_u64().unwrap()).map(|tx| tx.send(arg["value"].clone()))),
            "close" => server.close().await,
            "setPaused" => server.set_paused(arg == true),
            "setBlocked" => server.set_blocked(arg.as_str()),
            "setSettings" => server.set_settings(arg.as_object().unwrap()),
            "setSeenGame" => server.set_seen_game(arg["id"].as_str().unwrap(), arg["title"].as_str().unwrap()),
            "reply" => server.reply(word),
            "openPairing" => result = server.open_pairing().into(),
            "closePairing" => server.close_pairing(),
            "removeTrusted" => server.remove_trusted(word),
            "trusted" => result = server.trusted().into(),
            "settings" => result = server.settings().into(),
            "paused" => result = server.paused().into(),
            other => panic!("{other}?"),
        }
        writeln!(answers, "{}", json!({ "n": m["n"], "result": result })).unwrap();
    }
}
