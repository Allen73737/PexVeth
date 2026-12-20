//! The agent on the desktop: a small transparent window with its animated character. When idle it
//! walks along the taskbar, climbs the side of the screen, dances and naps; let go of it in mid-air
//! and it falls. When the agent works, it goes to whatever it is about to click. Its window can
//! open into a small box for asking a question.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::win::GetAsyncKeyState;

pub const LABEL: &str = "companion";
const SMALL: LogicalSize<f64> = LogicalSize::new(190.0, 210.0);
/// With the question box open.
const LARGE: LogicalSize<f64> = LogicalSize::new(360.0, 500.0);
const FRAME: Duration = Duration::from_millis(16);
const LEFT_BUTTON: i32 = 1;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Look {
    name: String,
    icon: String,
    color: String,
    mood: String,
    /// A short speech bubble; empty hides it.
    text: String,
    /// The last reply, shown in the question box.
    #[serde(default)]
    answer: String,
    /// False when the user prefers reduced motion.
    wander: bool,
    /// Whether the question box is open. Set here, never by the caller.
    #[serde(default)]
    panel: bool,
}

impl Look {
    pub fn name(&self) -> &str {
        &self.name
    }
}

#[derive(Default)]
pub struct Companion {
    look: Mutex<Look>,
    panel: AtomicBool,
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

    /// Nothing to do, so it may amuse itself.
    fn free(&self) -> bool {
        let look = self.look();
        look.wander && look.mood == "idle" && look.text.is_empty() && !self.panel.load(Ordering::Relaxed)
    }
}

/// Creates the window if needed, and updates what it shows.
pub fn show(app: &AppHandle, mut look: Look) -> tauri::Result<()> {
    let companion = app.state::<Companion>();
    let existing = window(app);
    if existing.is_none() {
        companion.panel.store(false, Ordering::Relaxed);
    }
    look.panel = companion.panel.load(Ordering::Relaxed);
    if let Ok(mut current) = companion.look.lock() {
        *current = look.clone();
    }
    if existing.is_some() {
        return app.emit_to(LABEL, "companion", look);
    }
    let w = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("companion.html".into()))
        .title("PexVeth companion")
        .inner_size(SMALL.width, SMALL.height)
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
    std::thread::spawn(move || live(&app));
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

/// Opens or closes the question box. The character's feet stay where they are.
pub fn panel(app: &AppHandle, open: bool) -> tauri::Result<()> {
    let Some(w) = window(app) else { return Ok(()) };
    let companion = app.state::<Companion>();
    if companion.panel.swap(open, Ordering::Relaxed) != open {
        companion.moves.fetch_add(1, Ordering::Relaxed);
        let (at, old) = (w.outer_position()?, w.outer_size()?);
        let new: PhysicalSize<u32> = (if open { LARGE } else { SMALL }).to_physical(w.scale_factor()?);
        let mut x = at.x + (old.width as i32 - new.width as i32) / 2;
        let mut y = at.y + old.height as i32 - new.height as i32;
        w.set_size(new)?;
        if let Some((left, right, floor)) = ground_for(&w, new) {
            x = x.clamp(left, right.max(left));
            y = y.min(floor);
            if let Some(m) = w.current_monitor()? {
                y = y.max(m.work_area().position.y);
            }
        }
        w.set_position(PhysicalPosition::new(x, y))?;
        w.set_focusable(open)?;
    }
    if open {
        w.set_focus()?;
    }
    let mut look = companion.look();
    look.panel = open;
    if let Ok(mut current) = companion.look.lock() {
        current.panel = open;
    }
    app.emit_to(LABEL, "companion", look)
}

/// The global shortcut: opens or closes the question box, or asks PexVeth to send an agent out first.
pub fn summon(app: &AppHandle) {
    let result = if window(app).is_some() {
        panel(app, !app.state::<Companion>().panel.load(Ordering::Relaxed))
    } else {
        app.emit_to("main", "companion-summon", ())
    };
    if let Err(err) = result {
        eprintln!("companion: {err}");
    }
}

/// Leftmost and rightmost position, and the height, for a window of this size standing on the taskbar.
fn ground_for(w: &WebviewWindow, size: PhysicalSize<u32>) -> Option<(i32, i32, i32)> {
    let monitor = w.current_monitor().ok().flatten().or(w.primary_monitor().ok().flatten())?;
    let area = *monitor.work_area();
    let (left, top) = (area.position.x, area.position.y);
    Some((left, left + area.size.width as i32 - size.width as i32, top + area.size.height as i32 - size.height as i32))
}

fn ground(w: &WebviewWindow) -> Option<(i32, i32, i32)> {
    ground_for(w, w.outer_size().ok()?)
}

/// Goes next to a point and returns on arrival, so the click lands when the character does.
pub fn point_at(app: &AppHandle, x: i32, y: i32) {
    let Some(w) = window(app) else { return };
    if let Ok(size) = w.outer_size() {
        glide(app, &w, (x - size.width as i32 / 2, y - size.height as i32 - 6), Duration::from_millis(420));
    }
}

fn act(w: &WebviewWindow, what: &str) {
    let _ = w.emit_to(LABEL, "companion-act", what);
}

/// Moves frame by frame until `at` returns None. False if something interrupted it: a newer move, or
/// the user picking the character up.
fn animate(app: &AppHandle, w: &WebviewWindow, mut at: impl FnMut(f64) -> Option<(i32, i32)>) -> bool {
    let companion = app.state::<Companion>();
    let mine = companion.moves.fetch_add(1, Ordering::Relaxed) + 1;
    let start = Instant::now();
    while let Some((x, y)) = at(start.elapsed().as_secs_f64()) {
        if companion.moves.load(Ordering::Relaxed) != mine || held(w) || w.set_position(PhysicalPosition::new(x, y)).is_err() {
            return false;
        }
        std::thread::sleep(FRAME);
    }
    true
}

fn glide(app: &AppHandle, w: &WebviewWindow, to: (i32, i32), time: Duration) -> bool {
    let Ok(from) = w.outer_position() else { return false };
    let _ = w.emit_to(LABEL, "companion-walk", (to.0 - from.x).signum());
    let mut arrived = false;
    let done = animate(app, w, |s| {
        if arrived {
            return None;
        }
        let t = (s / time.as_secs_f64()).min(1.0);
        arrived = t >= 1.0;
        let eased = t * t * (3.0 - 2.0 * t);
        let at = |a: i32, b: i32| a + (f64::from(b - a) * eased).round() as i32;
        Some((at(from.x, to.0), at(from.y, to.1)))
    });
    let _ = w.emit_to(LABEL, "companion-walk", 0);
    done
}

/// A body falling from `y` with a little bounce: its height after `s` seconds, or None once it rests on
/// `floor`.
fn fall_height(y: f64, floor: f64, s: f64) -> Option<f64> {
    const GRAVITY: f64 = 3_000.0;
    const BOUNCE: f64 = 0.35;
    let drop = (floor - y).max(0.0);
    let landed = (2.0 * drop / GRAVITY).sqrt();
    if s < landed {
        return Some(y + GRAVITY * s * s / 2.0);
    }
    let up = GRAVITY * landed * BOUNCE;
    let t = s - landed;
    (t < 2.0 * up / GRAVITY).then(|| floor - (up * t - GRAVITY * t * t / 2.0))
}

/// Falls to the taskbar, drifting sideways by `drift` pixels a second.
fn fall(app: &AppHandle, w: &WebviewWindow, drift: f64) -> bool {
    let (Ok(from), Some((left, right, floor))) = (w.outer_position(), ground(w)) else { return false };
    act(w, "fall");
    let mut last = false;
    let done = animate(app, w, |s| {
        if last {
            return None;
        }
        let y = fall_height(f64::from(from.y), f64::from(floor), s);
        last = y.is_none();
        let x = (f64::from(from.x) + drift * s).round() as i32;
        Some((x.clamp(left, right.max(left)), y.map_or(floor, |y| y.round() as i32)))
    });
    act(w, if done { "land" } else { "" });
    done
}

/// Walks to the nearest side of the screen, climbs up it and jumps off.
fn climb(app: &AppHandle, w: &WebviewWindow) {
    let (Ok(at), Some((left, right, floor))) = (w.outer_position(), ground(w)) else { return };
    let on_left = at.x - left < right - at.x;
    // The window has empty space beside the character, so it has to lean out of the screen a little.
    let gap = w.outer_size().map_or(0, |s| s.width as i32 / 6);
    let wall = if on_left { left - gap } else { right + gap };
    if !stroll_to(app, w, (wall, floor)) {
        return;
    }
    act(w, if on_left { "climb-left" } else { "climb-right" });
    let height = 220 + random(320) as i32;
    if glide(app, w, (wall, (floor - height).max(0)), Duration::from_millis(height as u64 * 9)) && rest(app, w, Duration::from_millis(1_400)) {
        fall(app, w, if on_left { 420.0 } else { -420.0 });
    } else {
        act(w, "");
    }
}

fn stroll_to(app: &AppHandle, w: &WebviewWindow, to: (i32, i32)) -> bool {
    let distance = w.outer_position().map_or(0, |at| u64::from((to.0 - at.x).unsigned_abs()));
    glide(app, w, to, Duration::from_millis((distance * 5).clamp(500, 7_000)))
}

fn random(below: u32) -> u32 {
    getrandom::u32().unwrap_or(0) % below.max(1)
}

fn hovered(w: &WebviewWindow) -> bool {
    let (Ok(p), Ok(at), Ok(size)) = (w.cursor_position(), w.outer_position(), w.outer_size()) else { return false };
    let inside = |v: f64, from: i32, len: u32| v >= f64::from(from) && v <= f64::from(from) + f64::from(len);
    inside(p.x, at.x, size.width) && inside(p.y, at.y, size.height)
}

/// The user is dragging it.
fn held(w: &WebviewWindow) -> bool {
    // SAFETY: takes a key code and reads no memory.
    unsafe { GetAsyncKeyState(LEFT_BUTTON) < 0 && hovered(w) }
}

/// Waits. False as soon as there is something better to do, or the pointer comes to it.
fn rest(app: &AppHandle, w: &WebviewWindow, time: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < time {
        if !app.state::<Companion>().free() || hovered(w) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    true
}

/// Where the character should look, from -1 to 1 each way.
fn gaze(w: &WebviewWindow) -> Option<(i8, i8)> {
    let (p, at, size) = (w.cursor_position().ok()?, w.outer_position().ok()?, w.outer_size().ok()?);
    let toward = |v: f64, from: i32, len: f64| ((v - f64::from(from) - len) / 400.0).clamp(-1.0, 1.0);
    let tenths = |v: f64| (v * 10.0).round() as i8;
    Some((tenths(toward(p.x, at.x, f64::from(size.width) / 2.0)), tenths(toward(p.y, at.y, f64::from(size.height) * 0.7))))
}

/// Its life, until the window closes.
fn live(app: &AppHandle) {
    let mut looking = (0, 0);
    let mut next = Instant::now() + Duration::from_secs(2);
    while let Some(w) = window(app) {
        std::thread::sleep(Duration::from_millis(120));
        let companion = app.state::<Companion>();
        if !companion.look().wander {
            continue;
        }
        if let Some(g) = gaze(&w).filter(|g| *g != looking) {
            looking = g;
            let _ = w.emit_to(LABEL, "companion-gaze", [f64::from(g.0) / 10.0, f64::from(g.1) / 10.0]);
        }
        if !companion.free() || held(&w) {
            next = Instant::now() + Duration::from_secs(2);
            continue;
        }
        let (Some((left, right, floor)), Ok(at)) = (ground(&w), w.outer_position()) else { continue };
        // Dropped in mid-air, or left there by a click it went to.
        if at.y < floor - 4 {
            fall(app, &w, 0.0);
            continue;
        }
        // Stay put while the pointer is on it, so it can be clicked or dragged.
        if Instant::now() < next || hovered(&w) {
            continue;
        }
        match random(100) {
            0..=54 => {
                let x = left + random((right - left).max(1) as u32) as i32;
                stroll_to(app, &w, (x, floor));
            }
            55..=69 => climb(app, &w),
            70..=84 => {
                act(&w, "dance");
                rest(app, &w, Duration::from_millis(3_600));
                act(&w, "");
            }
            85..=92 => {
                act(&w, "hop");
                rest(app, &w, Duration::from_millis(1_500));
                act(&w, "");
            }
            _ => {
                act(&w, "nap");
                rest(app, &w, Duration::from_secs(9));
                act(&w, "");
            }
        }
        next = Instant::now() + Duration::from_millis(u64::from(1_500 + random(4_500)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn falls_bounces_and_comes_to_rest_on_the_floor() {
        let heights: Vec<f64> = (0..400).map_while(|i| fall_height(100.0, 700.0, f64::from(i) * 0.016)).collect();
        assert_eq!(heights[0], 100.0);
        assert!(heights.len() < 150, "it never came to rest");
        assert!(heights.iter().all(|y| (100.0..=700.5).contains(y)));
        let lowest = heights.iter().position(|y| *y > 690.0).unwrap();
        assert!(heights[lowest..].iter().any(|y| *y < 680.0), "it did not bounce");
        assert_eq!(fall_height(700.0, 700.0, 0.0), None);
    }
}
