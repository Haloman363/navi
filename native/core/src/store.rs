//! Navi's files. They keep the names and the contents they had before, so nothing is lost in an update.
use serde_json::{Map, Value};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::{fs, io};

use crate::check;

/// A directory, or nothing at all for a server that remembers nothing.
#[derive(Clone, Default)]
pub struct Store(pub Option<PathBuf>);

fn write_private(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(data)
}

pub fn random_hex(bytes: usize) -> String {
    let mut raw = vec![0; bytes];
    getrandom::fill(&mut raw).expect("the system has no random numbers");
    raw.iter().map(|b| format!("{b:02x}")).collect()
}

impl Store {
    pub fn load(&self, name: &str) -> Option<Value> {
        let text = fs::read(self.0.as_ref()?.join(name)).ok()?;
        serde_json::from_slice(&text).ok()
    }

    pub fn object(&self, name: &str) -> Map<String, Value> {
        match self.load(name) {
            Some(Value::Object(map)) => map,
            _ => Map::new(),
        }
    }

    /// A full or read-only disk must not take the app down mid-game.
    pub fn save(&self, name: &str, value: &Value) {
        let Some(dir) = &self.0 else { return };
        let write = || {
            fs::create_dir_all(dir)?;
            let temporary = dir.join(format!("{name}.{}.tmp", std::process::id()));
            write_private(&temporary, format!("{value:#}").as_bytes())?;
            fs::rename(&temporary, dir.join(name))
        };
        if let Err(err) = write() {
            eprintln!("Could not save {name}: {err}");
        }
    }

    pub fn token(&self) -> io::Result<String> {
        let Some(dir) = &self.0 else { return Ok(random_hex(16)) };
        fs::create_dir_all(dir)?;
        let path = dir.join("token");
        match fs::read_to_string(&path) {
            Ok(text) if check::hex(text.trim(), 32) => return Ok(text.trim().to_owned()),
            Err(err) if err.kind() != ErrorKind::NotFound && err.kind() != ErrorKind::InvalidData => return Err(err),
            _ => {}
        }
        let fresh = random_hex(16);
        write_private(&path, format!("{fresh}\n").as_bytes())?;
        Ok(fresh)
    }

    /// The notes took work to write: a damaged file is put aside, never overwritten.
    pub fn notes(&self) -> io::Result<Map<String, Value>> {
        let Some(dir) = &self.0 else { return Ok(Map::new()) };
        let path = dir.join("notes.json");
        let raw = match fs::read(&path) {
            Ok(raw) => raw,
            Err(err) if err.kind() == ErrorKind::NotFound => return Ok(Map::new()),
            Err(err) => return Err(err),
        };
        let read = || {
            let Ok(Value::Object(all)) = serde_json::from_slice(&raw) else { return None };
            all.into_iter()
                .map(|(game, items)| {
                    check::game_name(Some(&Value::String(game.clone())))?;
                    Some((game, check::notes_items(Some(&items))?))
                })
                .collect::<Option<Map<_, _>>>()
        };
        Ok(read().unwrap_or_else(|| {
            let _ = fs::rename(&path, dir.join("notes.json.bad"));
            Map::new()
        }))
    }
}
