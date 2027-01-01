//! Saves screenshots with captions in a folder, plus one page to look through them.
use serde_json::{json, Value};
use std::io::ErrorKind;
use std::path::Path;
use std::{fs, io};

use crate::find::encode;

fn escape(text: &str) -> String {
    text.chars().map(|c| if "&<>\"'".contains(c) { format!("&#{};", c as u32) } else { c.to_string() }).collect()
}

fn page(entries: &[Value]) -> String {
    let word = |e: &Value, name: &str| e[name].as_str().unwrap_or_default().to_owned();
    let items: Vec<String> = entries
        .iter()
        .rev()
        .map(|e| {
            let (file, text) = (encode(&word(e, "file")), escape(&word(e, "text")));
            let title = if text.is_empty() { text } else { format!("<strong>{text}</strong>") };
            let below: Vec<String> = ["game", "when"].iter().map(|n| escape(&word(e, n))).filter(|s| !s.is_empty()).collect();
            format!("<figure><a href=\"{file}\"><img src=\"{file}\" loading=\"lazy\" alt=\"\"></a>\n<figcaption>{title}<span>{}</span></figcaption></figure>", below.join(" · "))
        })
        .collect();
    format!("{}{}\n</main></body></html>\n", include_str!("journal.html"), items.join("\n"))
}

fn read_entries(dir: &Path) -> io::Result<Vec<Value>> {
    let file = dir.join("journal.json");
    let raw = match fs::read(&file) {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        raw => raw?,
    };
    if let Ok(mut list) = serde_json::from_slice::<Vec<Value>>(&raw) {
        list.retain(|e| e["file"].is_string());
        return Ok(list);
    }
    // Keep the damaged list and start another. The pictures are untouched.
    fs::rename(&file, dir.join("journal.json.bad"))?;
    Ok(Vec::new())
}

/// now: "2026-01-02 03.04.05", the local time. Returns the name of the picture.
pub fn add(dir: &Path, jpeg: &[u8], text: &str, game: &str, now: &str) -> io::Result<String> {
    fs::create_dir_all(dir)?;
    let mut file = format!("{now}.jpg");
    let mut n = 2;
    while dir.join(&file).exists() {
        file = format!("{now} ({n}).jpg");
        n += 1;
    }
    let mut entries = read_entries(dir)?;
    fs::write(dir.join(&file), jpeg)?;
    let when = now.get(..16).unwrap_or(now).replace('.', ":");
    entries.push(json!({ "file": file, "text": text, "game": game, "when": when }));
    let temporary = dir.join("journal.json.tmp");
    fs::write(&temporary, format!("{:#}", json!(entries)))?;
    fs::rename(&temporary, dir.join("journal.json"))?;
    fs::write(dir.join("index.html"), page(&entries))?;
    Ok(file)
}

pub fn now() -> String {
    chrono::Local::now().format("%Y-%m-%d %H.%M.%S").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_every_picture_and_escapes_captions() {
        let dir = std::env::temp_dir().join(format!("navi-journal-{}", std::process::id()));
        let now = "2026-01-02 03.04.05";
        assert_eq!(add(&dir, b"one", "<b>Boss</b> \"down\"", "A & B", now).unwrap(), "2026-01-02 03.04.05.jpg");
        assert_eq!(add(&dir, b"two", "", "", now).unwrap(), "2026-01-02 03.04.05 (2).jpg");
        assert_eq!(fs::read(dir.join("2026-01-02 03.04.05.jpg")).unwrap(), b"one");
        let html = fs::read_to_string(dir.join("index.html")).unwrap();
        assert!(!html.contains("<b>Boss") && html.contains("A &#38; B · 2026-01-02 03:04") && html.contains("(2).jpg"));
        fs::write(dir.join("journal.json"), "{oops").unwrap();
        add(&dir, b"three", "", "", now).unwrap();
        assert!(dir.join("journal.json.bad").exists());
        assert_eq!(read_entries(&dir).unwrap().len(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
