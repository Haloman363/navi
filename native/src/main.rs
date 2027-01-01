#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod app;
mod pad;
mod platform;

use app::{App, Msg, Start};
use serde_json::{json, Value};
use tauri::{Manager, RunEvent, State, WebviewWindow};
use tokio::sync::{mpsc, oneshot};

type Post = mpsc::UnboundedSender<Msg>;

/// Navi's own window asks for something. Names with a colon are the app's own next steps.
#[tauri::command]
async fn home(win: WebviewWindow, post: State<'_, Post>, action: String, arg: Value) -> Result<Value, ()> {
    if win.label() != "home" || action.contains(':') {
        return Err(());
    }
    let (reply, answer) = oneshot::channel();
    post.send(Msg::Home(action, arg, Some(reply))).map_err(drop)?;
    Ok(answer.await.unwrap_or_else(|_| json!({})))
}

/// The drawing page comes from the player's PC, so it gets these few buttons and nothing else.
#[tauri::command]
fn tool(win: WebviewWindow, post: State<'_, Post>, action: String, arg: Value) {
    let _ = post.send(Msg::Tool(win.label().to_owned(), action, arg));
}

fn main() {
    platform::prepare();
    let args: Vec<String> = std::env::args().collect();
    let guide = args.iter().position(|a| a == "--guide");
    let start = Start {
        quiet: args.iter().any(|a| a == "--quiet"), // started together with the PC
        guide: guide.is_some(),
        link: guide.and_then(|n| args.get(n + 1)).filter(|a| !a.starts_with("--")).cloned(),
    };
    let (post, inbox) = mpsc::unbounded_channel::<Msg>();
    let mut builder = tauri::Builder::default();
    if !start.guide {
        // With --guide, Navi may be running already, as the player's side.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let _ = app.state::<Post>().send(Msg::Again);
        }));
    }
    let (menu, done) = (post.clone(), post.clone());
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(post.clone())
        .invoke_handler(tauri::generate_handler![home, tool])
        .on_menu_event(move |_, event| drop(menu.send(Msg::Menu(event.id().0.clone()))))
        .setup(move |app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(App::run(handle, post, inbox, start));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Navi could not start");
    app.run(move |_, event| {
        // Navi can go on in the tray when its last window closes; app.rs decides.
        if let RunEvent::ExitRequested { code: None, api, .. } = event {
            api.prevent_exit();
            let _ = done.send(Msg::NoWindows);
        }
    });
}
