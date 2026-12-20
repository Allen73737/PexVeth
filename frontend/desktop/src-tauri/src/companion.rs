//! The agent on the desktop: a small transparent window with its animated character. It strolls
//! along the bottom of the screen when idle and goes to whatever the agent is about to click.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "companion";
const WIDTH: f64 = 190.0;
const HEIGHT: f64 = 210.0;
const FRAME: Duration = Duration::from_millis(16);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Look {
    name: String,
    icon: String,
    color: String,
    mood: String,
    /// A short speech bubble; empty hides it.
    text: String,
    /// False when the user prefers reduced motion.
    wander: bool,
}

impl Look {
    pub fn name(&self) -> &str {
        &self.name
    }
}

#[derive(Default)]
pub struct Companion {
    look: Mutex<Look>,
    /// Bumped by every move, so a newer one interrupts an older one.
    moves: AtomicU64,
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

impl Companion {
    pub fn look(&self) -> Look {
        self.look.lock().map(|l| l.clone()).unwrap_or_default()
    }
}

/// Creates the window if needed, and updates what it shows.
pub fn show(app: &AppHandle, look: Look) -> tauri::Result<()> {
    if let Ok(mut current) = app.state::<Companion>().look.lock() {
        *current = look.clone();
    }
    if window(app).is_some() {
        return app.emit_to(LABEL, "companion", look);
    }
    let w = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("companion.html".into()))
        .title("PexVeth companion")
        .inner_size(WIDTH, HEIGHT)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .build()?;
    if let Some((left, right, floor)) = ground(&w) {
        w.set_position(PhysicalPosition::new(left + (right - left) * 4 / 5, floor))?;
    }
    let app = app.clone();
    std::thread::spawn(move || wander(&app));
    Ok(())
}

pub fn hide(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.close();
    }
}

/// While the agent controls the PC, clicks must pass through the companion.
pub fn click_through(app: &AppHandle, on: bool) {
    if let Some(w) = window(app) {
        let _ = w.set_ignore_cursor_events(on);
    }
}

/// Leftmost and rightmost position, and the height, for standing on the taskbar.
fn ground(w: &WebviewWindow) -> Option<(i32, i32, i32)> {
    let monitor = w.current_monitor().ok().flatten().or(w.primary_monitor().ok().flatten())?;
    let (area, size) = (*monitor.work_area(), w.outer_size().ok()?);
    let (left, top) = (area.position.x, area.position.y);
    Some((left, left + area.size.width as i32 - size.width as i32, top + area.size.height as i32 - size.height as i32))
}

/// Goes next to a point and returns on arrival, so the click lands when the character does.
pub fn point_at(app: &AppHandle, x: i32, y: i32) {
    let Some(w) = window(app) else { return };
    if let Ok(size) = w.outer_size() {
        glide(app, &w, (x - size.width as i32 / 2, y - size.height as i32 - 6), Duration::from_millis(420));
    }
}

fn glide(app: &AppHandle, w: &WebviewWindow, to: (i32, i32), time: Duration) {
    let companion = app.state::<Companion>();
    let mine = companion.moves.fetch_add(1, Ordering::Relaxed) + 1;
    let Ok(from) = w.outer_position() else { return };
    let _ = w.emit_to(LABEL, "companion-walk", (to.0 - from.x).signum());
    let frames = (time.as_millis() / FRAME.as_millis()).max(1) as u32;
    for i in 1..=frames {
        if companion.moves.load(Ordering::Relaxed) != mine {
            return;
        }
        let t = f64::from(i) / f64::from(frames);
        let eased = t * t * (3.0 - 2.0 * t);
        let at = |a: i32, b: i32| a + (f64::from(b - a) * eased).round() as i32;
        if w.set_position(PhysicalPosition::new(at(from.x, to.0), at(from.y, to.1))).is_err() {
            return;
        }
        std::thread::sleep(FRAME);
    }
    let _ = w.emit_to(LABEL, "companion-walk", 0);
}

fn random(below: u32) -> u32 {
    getrandom::u32().unwrap_or(0) % below.max(1)
}

/// Runs until the window closes.
fn wander(app: &AppHandle) {
    loop {
        std::thread::sleep(Duration::from_millis(u64::from(9_000 + random(9_000))));
        let Some(w) = window(app) else { return };
        let look = app.state::<Companion>().look();
        if !look.wander || look.mood != "idle" {
            continue;
        }
        // Stay put while the pointer is on it, so it can be clicked or dragged.
        let hovered = || -> Option<bool> {
            let (p, at, size) = (w.cursor_position().ok()?, w.outer_position().ok()?, w.outer_size().ok()?);
            let inside = |v: f64, from: i32, len: u32| v >= f64::from(from) && v <= f64::from(from) + f64::from(len);
            Some(inside(p.x, at.x, size.width) && inside(p.y, at.y, size.height))
        };
        if hovered().unwrap_or(false) {
            continue;
        }
        if let (Some((left, right, floor)), Ok(at)) = (ground(&w), w.outer_position()) {
            let x = left + random((right - left).max(1) as u32) as i32;
            let distance = u64::from((x - at.x).unsigned_abs());
            glide(app, &w, (x, floor), Duration::from_millis((distance * 5).clamp(700, 7_000)));
        }
    }
}
