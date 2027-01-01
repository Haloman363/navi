//! Starts and stops the Moonlight that is already installed, through its command line. No streaming code here.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::mpsc;

const FLATPAK: &str = "com.moonlight_stream.Moonlight";
const SIZES: [&str; 4] = ["1280x720", "1920x1080", "2560x1440", "3840x2160"]; // '' is whatever Moonlight is set to
const RATES: [&str; 3] = ["30", "60", "120"];

/// The program and its first arguments, such as flatpak run ...
pub type Words = Vec<String>;

/// Without a console window, and without the libraries of Navi's own AppImage, which are not for other programs.
pub fn command(words: &[String]) -> Command {
    let mut command = Command::new(&words[0]);
    command.args(&words[1..]);
    for name in ["LD_LIBRARY_PATH", "GTK_PATH", "GDK_PIXBUF_MODULE_FILE", "GIO_MODULE_DIR", "GTK_EXE_PREFIX", "GTK_DATA_PREFIX", "GTK_IM_MODULE_FILE", "GDK_BACKEND"] {
        command.env_remove(name);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    command
}

async fn run(words: &[String], timeout: Duration) -> Option<(bool, String, String)> {
    let output = command(words).stdin(Stdio::null()).kill_on_drop(true).output();
    let output = tokio::time::timeout(timeout, output).await.ok()?.ok()?;
    let text = |raw: &[u8]| String::from_utf8_lossy(raw).into_owned();
    Some((output.status.success(), text(&output.stdout), text(&output.stderr)))
}

fn words(list: &[&str]) -> Words {
    list.iter().map(|w| w.to_string()).collect()
}

pub async fn find(chosen: Option<&str>) -> Option<Words> {
    if let Some(chosen) = chosen.filter(|c| !c.is_empty() && Path::new(c).exists()) {
        return Some(words(&[chosen]));
    }
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).filter(|d| d.is_absolute()).collect();
    let names: &[&str] = if cfg!(windows) { &["Moonlight.exe"] } else { &["moonlight", "moonlight-qt"] };
    if cfg!(windows) {
        let base = |name: &str| std::env::var_os(name).map(PathBuf::from);
        let places = [base("ProgramFiles"), base("LOCALAPPDATA").map(|p| p.join("Programs"))];
        dirs.extend(places.into_iter().flatten().map(|p| p.join("Moonlight Game Streaming")));
    }
    for file in dirs.iter().flat_map(|dir| names.iter().map(move |name| dir.join(name))) {
        if file.is_file() {
            return Some(vec![file.to_string_lossy().into_owned()]);
        }
    }
    let installed = !cfg!(windows) && run(&words(&["flatpak", "info", FLATPAK]), Duration::from_secs(10)).await.is_some_and(|r| r.0);
    installed.then(|| words(&["flatpak", "run", FLATPAK]))
}

/// Moonlight's own words when it gives up, without the time and the log level.
pub fn reason(log: &str) -> String {
    let telling = |l: &&str| l.contains("Qt Critical:") || l.starts_with("Failed to connect") || l.contains("has not been paired");
    let Some(line) = log.lines().rfind(telling) else { return String::new() };
    let words = line.rsplit_once("Qt Critical:").map_or(line, |(_, words)| words);
    words.trim().chars().take(200).collect()
}

/// Moonlight's window can only be followed under X11 (front.rs), so there it may not use Wayland.
fn in_x11(moonlight: &[String]) -> (Words, Vec<(&'static str, &'static str)>) {
    let settings = [("QT_QPA_PLATFORM", "xcb"), ("SDL_VIDEODRIVER", "x11"), ("SDL_VIDEO_DRIVER", "x11")];
    if cfg!(windows) {
        return (moonlight.to_vec(), Vec::new());
    }
    if moonlight.get(1).is_none_or(|w| w != "run") {
        return (moonlight.to_vec(), settings.to_vec());
    }
    let mut all = vec![moonlight[0].clone()];
    all.extend(words(&["run", "--socket=x11", "--nosocket=wayland"]));
    all.extend(settings.iter().map(|(name, value)| format!("--env={name}={value}")));
    all.extend_from_slice(&moonlight[2..]);
    (all, Vec::new())
}

/// -> { apps } or { error, unpaired }
pub async fn list_apps(moonlight: &[String], host: &str) -> Value {
    let all = [moonlight, &words(&["list", host])].concat();
    let (ok, out, err) = run(&all, Duration::from_secs(25)).await.unwrap_or_default();
    let apps: Vec<&str> = out.lines().map(str::trim).filter(|l| !l.is_empty()).take(200).collect();
    if ok && !apps.is_empty() {
        return json!({ "apps": apps });
    }
    if err.contains("has not been paired") {
        return json!({ "unpaired": true, "error": "Moonlight is not paired with this PC yet." });
    }
    let why = reason(&err);
    json!({ "error": if why.is_empty() { "Moonlight could not reach this PC. Is Sunshine running there?" } else { &why } })
}

pub struct Look<'a> {
    pub size: &'a str,
    pub rate: &'a str,
    pub windowed: bool,
}

fn stream_args(host: &str, app: &str, look: &Look) -> Words {
    let mut args = words(&[
        "stream", host, app,
        "--display-mode", if look.windowed { "windowed" } else { "borderless" },
        "--capture-system-keys", "never", // or Navi's own shortcut would go to the player
        "--absolute-mouse", // in Control, the pointer can still leave for the drawing tools
        "--no-mute-on-focus-loss", // the drawing tools have the focus
        "--no-quit-after", // the game belongs to the player
    ]);
    if SIZES.contains(&look.size) {
        args.extend(words(&["--resolution", look.size]));
    }
    if RATES.contains(&look.rate) {
        args.extend(words(&["--fps", look.rate]));
    }
    args
}

/// In a Flatpak, the process we started is only a wrapper; Moonlight itself is below it.
#[cfg(target_os = "linux")]
fn last_descendants(pid: u32) -> Vec<u32> {
    let mut parents = Vec::new();
    for entry in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Some(id) = entry.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else { continue };
        let parent = stat.rsplit_once(") ").and_then(|(_, rest)| rest.split(' ').nth(1)?.parse::<u32>().ok());
        parents.extend(parent.map(|p| (p, id)));
    }
    fn leaves(pid: u32, parents: &[(u32, u32)], out: &mut Vec<u32>) {
        let before = out.len();
        parents.iter().filter(|(p, _)| *p == pid).for_each(|(_, id)| leaves(*id, parents, out));
        if out.len() == before {
            out.push(pid);
        }
    }
    let mut out = Vec::new();
    leaves(pid, &parents, &mut out);
    out
}

async fn ask_to_close(pid: u32) {
    #[cfg(target_os = "linux")]
    for id in last_descendants(pid) {
        unsafe { libc::kill(id as i32, libc::SIGTERM) };
    }
    #[cfg(windows)]
    let _ = command(&words(&["taskkill", "/PID", &pid.to_string()])).output().await;
}

#[derive(Debug, PartialEq)]
pub enum Event {
    /// The picture arrives, this big.
    Ready(u32, u32),
    /// Moonlight has closed, for whatever cause.
    End(String),
}

pub struct Stream {
    pub pid: u32,
    stop: mpsc::UnboundedSender<()>,
}

impl Stream {
    /// Asks Moonlight to close, so the player's PC hears of it, and insists after a while.
    pub fn stop(&self) {
        let _ = self.stop.send(());
    }
}

/// "Video stream is 1280x800x60" in Moonlight's log, once the first picture is there.
fn picture(log: &str) -> Option<(u32, u32)> {
    log.contains("Received first video packet").then_some(())?;
    let mut sides = log.split("Video stream is ").nth(1)?.split('x').map(|n| n.parse().ok());
    Some((sides.next()??, sides.next()??))
}

pub fn start(moonlight: &[String], host: &str, app: &str, look: &Look, tell: impl Fn(Event) + Send + 'static) -> std::io::Result<Stream> {
    let (first, env) = if look.windowed { in_x11(moonlight) } else { (moonlight.to_vec(), Vec::new()) };
    let mut command = command(&[first, stream_args(host, app, look)].concat());
    if !env.is_empty() {
        command.envs(env).env_remove("WAYLAND_DISPLAY");
    }
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn()?;
    let pid = child.id().unwrap_or_default();
    let mut log = child.stderr.take().expect("piped");
    let (stop, mut stopped) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut tail = String::new();
        let mut ready = false;
        let mut kill_at = None;
        let mut buffer = [0; 8192];
        let mut talking = true;
        loop {
            let killer = async {
                match kill_at {
                    Some(at) => tokio::time::sleep_until(at).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                read = log.read(&mut buffer), if talking => {
                    let Ok(len @ 1..) = read else { talking = false; continue };
                    tail += &String::from_utf8_lossy(&buffer[..len]);
                    if !ready {
                        if let Some((w, h)) = picture(&tail) {
                            ready = true;
                            tell(Event::Ready(w, h));
                        }
                    }
                    if tail.len() > 40_000 {
                        let cut = (tail.len() - 20_000..).find(|at| tail.is_char_boundary(*at)).unwrap_or(0);
                        tail.drain(..cut);
                    }
                }
                Some(()) = stopped.recv(), if kill_at.is_none() => {
                    ask_to_close(pid).await;
                    kill_at = Some(tokio::time::Instant::now() + Duration::from_secs(5));
                }
                _ = killer => { let _ = child.start_kill(); kill_at = Some(tokio::time::Instant::now() + Duration::from_secs(60)); }
                _ = child.wait(), if !talking => break,
            }
        }
        tell(Event::End(reason(&tail)));
    });
    Ok(Stream { pid, stop })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: Look = Look { size: "", rate: "", windowed: false };

    #[test]
    fn stream_options() {
        let plain = stream_args("10.0.0.2", "Desktop", &PLAIN);
        assert_eq!(plain[..5], words(&["stream", "10.0.0.2", "Desktop", "--display-mode", "borderless"]));
        assert!(!plain.contains(&"--resolution".to_string()) && !plain.contains(&"--quit-after".to_string()));
        let sharp = stream_args("h", "a", &Look { size: "1920x1080", rate: "60", windowed: true });
        assert_eq!(sharp[4], "windowed");
        assert_eq!(sharp[sharp.len() - 4..], words(&["--resolution", "1920x1080", "--fps", "60"]));
        assert!(!stream_args("h", "a", &Look { size: "--evil", rate: "61", windowed: false }).contains(&"--evil".to_string()));
    }

    #[test]
    fn reasons_are_readable() {
        let log = "00:00:00 - SDL Info (0): x\n00:00:00 - Qt Critical: Computer den has not been paired. Please open Moonlight.\nmore";
        assert_eq!(reason(log), "Computer den has not been paired. Please open Moonlight.");
        assert_eq!(reason("nothing here"), "");
    }

    #[cfg(unix)]
    #[test]
    fn a_windowed_stream_runs_in_x11() {
        let (flatpak, env) = in_x11(&words(&["flatpak", "run", "some.App"]));
        assert_eq!(flatpak[..4], words(&["flatpak", "run", "--socket=x11", "--nosocket=wayland"]));
        assert_eq!(flatpak.last().unwrap(), "some.App");
        assert!(env.is_empty());
        let (own, env) = in_x11(&words(&["/usr/bin/moonlight"]));
        assert_eq!(own, words(&["/usr/bin/moonlight"]));
        assert!(env.contains(&("SDL_VIDEODRIVER", "x11")));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn lists_starts_and_stops_a_program_that_talks_like_moonlight() {
        use std::os::unix::fs::PermissionsExt;
        let fake = std::env::temp_dir().join(format!("navi-moonlight-{}", std::process::id()));
        std::fs::write(&fake, "#!/bin/sh\nif [ \"$1\" = list ]; then [ \"$2\" = new ] && { echo \"Computer new has not been paired.\" >&2; exit 1; }; printf 'Desktop\\nA game\\n'; exit 0; fi\necho \"SDL Info (0): Video stream is 1280x800x60 (format 0x1)\" >&2\necho \"SDL Info (0): Received first video packet after 0 ms\" >&2\nexec sleep 30\n").unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let fake = fake.to_str().unwrap();
        assert_eq!(list_apps(&words(&[fake]), "den").await, json!({ "apps": ["Desktop", "A game"] }));
        assert_eq!(list_apps(&words(&[fake]), "new").await["unpaired"], true);
        let (tx, mut rx) = mpsc::unbounded_channel();
        // "sh -c" stands for the wrapper a Flatpak has around it
        let wrapped = words(&["sh", "-c", &format!("\"{fake}\" \"$@\"; true"), "sh"]);
        let stream = start(&wrapped, "den", "Desktop", &PLAIN, move |e| drop(tx.send(e))).unwrap();
        assert_eq!(rx.recv().await, Some(Event::Ready(1280, 800)));
        stream.stop();
        let end = tokio::time::timeout(Duration::from_secs(4), rx.recv()).await.expect("never ended");
        assert_eq!(end, Some(Event::End(String::new())));
        std::fs::remove_file(fake).unwrap();
    }
}
