//! The player's answers from a controller: View and a direction. Sleeps until a button is pressed.
use gilrs::{Button, Gamepad, GilrsBuilder};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

pub struct Pad(Arc<AtomicBool>);

impl Drop for Pad {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

fn answer(pad: &Gamepad) -> Option<&'static str> {
    let all = [(Button::DPadUp, "ok"), (Button::DPadRight, "again"), (Button::DPadDown, "where"), (Button::DPadLeft, "help")];
    pad.is_pressed(Button::Select).then(|| all.iter().find(|(b, _)| pad.is_pressed(*b)).map(|(_, kind)| *kind))?
}

pub fn listen(on_answer: impl Fn(&'static str) + Send + 'static) -> Pad {
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    let _ = std::thread::Builder::new().name("pad".into()).spawn(move || {
        let Ok(mut pads) = GilrsBuilder::new().build() else { return };
        let mut held = std::collections::HashMap::new();
        while !stopped.load(Ordering::Relaxed) {
            let Some(event) = pads.next_event_blocking(Some(Duration::from_millis(500))) else { continue };
            let now = pads.connected_gamepad(event.id).and_then(|pad| answer(&pad));
            let before = held.insert(event.id, now).flatten();
            if let Some(kind) = now.filter(|_| now != before) {
                on_answer(kind);
            }
        }
    });
    Pad(stop)
}
