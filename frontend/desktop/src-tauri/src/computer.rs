//! Lets a personal agent use other apps on this PC (D-019).
//!
//! The model gets a numbered list of the controls in one window, read through Windows UI Automation,
//! and answers with "click 12" or "type into 4". For apps that list nothing, it can ask for a picture
//! of that window and point at a spot in it. This module is the safety boundary, so every rule lives
//! here and not in the page or the prompt:
//! - nothing happens without a grant, given in a native dialog, that ends by itself or with Esc;
//! - PexVeth, terminals, code editors, password managers and Windows security tools are off limits;
//! - password fields are never read or filled;
//! - Enter, and controls that look like "Send", "Pay" or "Delete", ask in a native dialog each time;
//! - the user can also have every step ask, or name the only apps it may use (computer_rules.rs);
//! - the first picture of each window asks too, and none is taken while a password field is in it;
//! - a spot in a picture has no name to check, so every click on one asks.

use std::collections::HashMap;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use windows_core::{w, BOOL, HSTRING, PCWSTR, PWSTR};

use crate::computer_rules::{control_asks, enter_needs_confirmation, is_protected, Limits};
use crate::win::*;

pub const GRANT_MINUTES: u64 = 10;
const MAX_ITEMS: usize = 180;
const MAX_LISTING_CHARS: usize = 9_000;
const MAX_TYPE_CHARS: usize = 4_000;
const SETTLE: Duration = Duration::from_millis(450);

#[derive(Debug, thiserror::Error)]
pub enum ComputerError {
    #[error("the user has not allowed control of this computer, or stopped it")]
    Stopped,
    #[error("{0}")]
    Refused(String),
    #[error("{0}")]
    Failed(String),
}
use ComputerError::{Failed, Refused, Stopped};
type Res<T> = Result<T, ComputerError>;

impl From<windows_core::Error> for ComputerError {
    fn from(e: windows_core::Error) -> Self {
        Failed(format!("Windows reported: {}", e.message()))
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Action {
    Look,
    Click { element: usize },
    DoubleClick { element: usize },
    RightClick { element: usize },
    Type { element: usize, text: String },
    Key { key: String },
    Scroll { direction: String, amount: Option<i32> },
    Open { app: String },
    Switch { window: String },
    /// A picture of the window.
    See,
    /// Click a spot in the last picture; 0 to 1000 from its left and top.
    Point { x: f64, y: f64 },
    /// Drag from one spot to another in the last picture; 0 to 1000.
    Drag { from_x: f64, from_y: f64, to_x: f64, to_y: f64 },
    /// Click a spot in the last picture and type text there.
    TypeAt { x: f64, y: f64, text: String },
}

/// What an action led to: the window's controls now, and its picture if one was asked for.
#[derive(Debug)]
pub struct Outcome {
    pub text: String,
    pub picture: Option<Vec<u8>>,
}

/// What the controller needs from the app: move the on-screen companion, and ask the user.
pub struct Hooks {
    pub point_at: Box<dyn Fn(i32, i32) + Send>,
    pub confirm: Box<dyn Fn(&str) -> bool + Send>,
}

struct Grant {
    id: u64,
    until: Instant,
    limits: Limits,
}
type SharedGrant = Arc<Mutex<Option<Grant>>>;
type Job = (Action, mpsc::Sender<Res<Outcome>>);

/// Owns the grant, and the one thread that talks to UI Automation (its objects stay on it).
pub struct Computer {
    grant: SharedGrant,
    jobs: Mutex<mpsc::Sender<Job>>,
}

fn active(grant: &SharedGrant) -> bool {
    grant.lock().is_ok_and(|g| g.as_ref().is_some_and(|g| g.until > Instant::now()))
}

impl Computer {
    pub fn new(hooks: Hooks) -> Self {
        let grant: SharedGrant = Arc::default();
        let (jobs, inbox) = mpsc::channel::<Job>();
        let shared = Arc::clone(&grant);
        std::thread::spawn(move || {
            let mut worker = Worker { grant: shared, hooks, automation: None, target: None, items: vec![], private: false, pictures: HashMap::new() };
            for (action, reply) in inbox {
                let _ = reply.send(worker.perform(action));
            }
        });
        Self { grant, jobs: Mutex::new(jobs) }
    }

    /// Starts a grant. Esc anywhere, `stop`, or the time limit ends it; `ended` then runs once.
    pub fn allow(&self, limits: Limits, ended: impl Fn() + Send + 'static) {
        let Ok(mut slot) = self.grant.lock() else { return };
        let id = slot.as_ref().map_or(1, |g| g.id + 1);
        *slot = Some(Grant { id, until: Instant::now() + Duration::from_secs(GRANT_MINUTES * 60), limits });
        drop(slot);
        let grant = Arc::clone(&self.grant);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(40));
            let Ok(mut slot) = grant.lock() else { return };
            match slot.as_ref() {
                // A newer grant has its own watcher.
                Some(g) if g.id != id => return,
                Some(g) if g.until > Instant::now() && unsafe { GetAsyncKeyState(i32::from(VK_ESCAPE.0)) } >= 0 => {}
                _ => {
                    *slot = None;
                    drop(slot);
                    return ended();
                }
            }
        });
    }

    pub fn stop(&self) {
        if let Ok(mut g) = self.grant.lock() {
            *g = None;
        }
    }

    pub fn active(&self) -> bool {
        active(&self.grant)
    }

    /// Blocks until done. Returns what happened and the window's controls afterwards.
    pub fn act(&self, action: Action) -> Res<Outcome> {
        let (reply, result) = mpsc::channel();
        let jobs = self.jobs.lock().map_err(|_| Stopped)?.clone();
        jobs.send((action, reply)).map_err(|_| Failed("computer control is not running".into()))?;
        result.recv().map_err(|_| Failed("computer control stopped unexpectedly".into()))?
    }
}

// ---- Rules (the rest are in computer_rules.rs) ----

/// Keys an agent may press. No Windows key, Alt, Delete, Space or function keys: they can launch
/// programs, close windows, or press a button without its name being checked.
fn parse_key(key: &str) -> Option<(Vec<VIRTUAL_KEY>, bool)> {
    let nav = |k| Some((vec![k], true));
    let ctrl = |k| Some((vec![VK_CONTROL, k], false));
    match key.to_lowercase().replace(' ', "").as_str() {
        "enter" => Some((vec![VK_RETURN], false)),
        "backspace" => Some((vec![VK_BACK], false)),
        "tab" => nav(VK_TAB),
        "shift+tab" => Some((vec![VK_SHIFT, VK_TAB], true)),
        "up" => nav(VK_UP),
        "down" => nav(VK_DOWN),
        "left" => nav(VK_LEFT),
        "right" => nav(VK_RIGHT),
        "pageup" => nav(VK_PRIOR),
        "pagedown" => nav(VK_NEXT),
        "home" => nav(VK_HOME),
        "end" => nav(VK_END),
        "ctrl+a" => ctrl(VK_A),
        "ctrl+c" => ctrl(VK_C),
        "ctrl+v" => ctrl(VK_V),
        "ctrl+z" => ctrl(VK_Z),
        "ctrl+s" => ctrl(VK_S),
        "ctrl+f" => ctrl(VK_F),
        "ctrl+l" => ctrl(VK_L),
        "ctrl+t" => ctrl(VK_T),
        _ => None,
    }
}

fn check_text(text: &str) -> Res<()> {
    if text.chars().count() > MAX_TYPE_CHARS || text.contains('\0') {
        return Err(Refused(format!("text must be at most {MAX_TYPE_CHARS} characters")));
    }
    let head = text.trim_start().to_lowercase();
    if ["javascript:", "data:", "file:", "vbscript:"].iter().any(|p| head.starts_with(p)) {
        return Err(Refused("that kind of address is not allowed".into()));
    }
    Ok(())
}

fn one_line(text: &str, max: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    flat.chars().take(max).chain(['…']).collect()
}

#[allow(non_upper_case_globals)] // Windows' own names
fn kind_of(t: UIA_CONTROLTYPE_ID) -> Option<&'static str> {
    Some(match t {
        UIA_ButtonControlTypeId | UIA_SplitButtonControlTypeId => "button",
        UIA_CheckBoxControlTypeId => "checkbox",
        UIA_ComboBoxControlTypeId => "dropdown",
        UIA_EditControlTypeId => "field",
        UIA_DocumentControlTypeId => "document",
        UIA_HyperlinkControlTypeId => "link",
        UIA_ListItemControlTypeId | UIA_DataItemControlTypeId | UIA_TreeItemControlTypeId => "item",
        UIA_MenuItemControlTypeId => "menu item",
        UIA_RadioButtonControlTypeId => "option",
        UIA_TabItemControlTypeId => "tab",
        UIA_TextControlTypeId => "text",
        _ => return None,
    })
}

// ---- Windows ----

struct Window {
    hwnd: HWND,
    title: String,
    exe: String,
}

fn exe_name(pid: u32) -> String {
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(process);
        if !ok {
            return String::new();
        }
    }
    let path = String::from_utf16_lossy(&buf[..len as usize]);
    std::path::Path::new(&path).file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn pid_of(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

fn title_of(hwnd: HWND) -> String {
    let mut buf = [0u16; 512];
    let n = unsafe { GetWindowTextW(hwnd, &mut buf) };
    one_line(&String::from_utf16_lossy(&buf[..n.max(0) as usize]), 100)
}

/// Windows hides suspended Store apps by "cloaking" them; they still count as visible.
fn on_screen(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    unsafe {
        let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, std::ptr::addr_of_mut!(cloaked).cast(), 4);
        IsWindowVisible(hwnd).as_bool() && cloaked == 0
    }
}

fn top_level() -> Vec<HWND> {
    unsafe extern "system" fn each(hwnd: HWND, list: LPARAM) -> BOOL {
        unsafe { (*(list.0 as *mut Vec<HWND>)).push(hwnd) };
        true.into()
    }
    let mut all: Vec<HWND> = vec![];
    let _ = unsafe { EnumWindows(Some(each), LPARAM(std::ptr::addr_of_mut!(all) as isize)) };
    all.retain(|h| on_screen(*h));
    all
}

/// Windows the agent may work in. An unreadable process name means a more privileged app: skipped.
fn usable_windows(limits: &Limits) -> Vec<Window> {
    let me = std::process::id();
    top_level()
        .into_iter()
        .filter(|h| pid_of(*h) != me)
        .map(|hwnd| Window { hwnd, title: title_of(hwnd), exe: exe_name(pid_of(hwnd)) })
        .filter(|w| !w.title.is_empty() && w.title != "Program Manager" && !w.exe.is_empty() && !is_protected(&w.exe) && limits.allows(&w.exe))
        .collect()
}

/// Programs with a window open now, for the user to choose from: executable name and a window title.
pub fn open_apps() -> Vec<(String, String)> {
    let mut apps: Vec<(String, String)> = vec![];
    for w in usable_windows(&Limits::default()) {
        if !apps.iter().any(|(exe, _)| *exe == w.exe) {
            apps.push((w.exe, w.title));
        }
    }
    apps.sort();
    apps
}

fn key_input(vk: VIRTUAL_KEY, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

const MOUSEEVENTF_RIGHTDOWN: MOUSE_EVENT_FLAGS = MOUSE_EVENT_FLAGS(8);
const MOUSEEVENTF_RIGHTUP: MOUSE_EVENT_FLAGS = MOUSE_EVENT_FLAGS(16);
const MOUSEEVENTF_WHEEL: MOUSE_EVENT_FLAGS = MOUSE_EVENT_FLAGS(0x0800);
const MOUSEEVENTF_HWHEEL: MOUSE_EVENT_FLAGS = MOUSE_EVENT_FLAGS(0x1000);

fn mouse_input(flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dwFlags: flags, ..Default::default() } } }
}

fn mouse_wheel_input(flags: MOUSE_EVENT_FLAGS, delta: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { mouseData: delta as u32, dwFlags: flags, ..Default::default() } },
    }
}

fn send(inputs: &[INPUT]) -> Res<()> {
    let sent = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() { Ok(()) } else { Err(Failed("Windows blocked the input".into())) }
}

fn press(keys: &[VIRTUAL_KEY]) -> Res<()> {
    let down = keys.iter().map(|k| key_input(*k, 0, KEYBD_EVENT_FLAGS(0)));
    let up = keys.iter().rev().map(|k| key_input(*k, 0, KEYEVENTF_KEYUP));
    send(&down.chain(up).collect::<Vec<_>>())
}

// ---- Worker ----

struct Item {
    element: IUIAutomationElement,
    name: String,
    kind: &'static str,
    rect: RECT,
}

impl Item {
    fn asks(&self) -> bool {
        let id = unsafe { self.element.CurrentAutomationId() }.map(|i| i.to_string()).unwrap_or_default();
        control_asks(self.kind, &self.name, &id)
    }
}

struct Worker {
    grant: SharedGrant,
    hooks: Hooks,
    automation: Option<IUIAutomation>,
    target: Option<HWND>,
    items: Vec<Item>,
    /// The last listing met a password field or another protected part, so no picture may be taken.
    private: bool,
    /// Windows whose picture the user allowed, by grant, with where each was when last pictured.
    pictures: HashMap<(u64, isize), RECT>,
}

impl Worker {
    fn perform(&mut self, action: Action) -> Res<Outcome> {
        self.check()?;
        let see = matches!(action, Action::See);
        let done = match action {
            Action::Look | Action::See => String::new(),
            Action::Point { x, y } => self.point(x, y)?,
            Action::Drag { from_x, from_y, to_x, to_y } => self.drag(from_x, from_y, to_x, to_y)?,
            Action::TypeAt { x, y, text } => self.type_at(x, y, &text)?,
            Action::Switch { window } => self.switch(&window)?,
            Action::Open { app } => self.open(&app)?,
            Action::Click { element } => self.click(element)?,
            Action::DoubleClick { element } => self.double_click(element)?,
            Action::RightClick { element } => self.right_click(element)?,
            Action::Type { element, text } => self.type_text(element, &text)?,
            Action::Key { key } => self.key(&key)?,
            Action::Scroll { direction, amount } => self.scroll(&direction, amount.unwrap_or(3))?,
        };
        if !done.is_empty() {
            std::thread::sleep(SETTLE);
        }
        self.check()?;
        let listing = self.look()?;
        let picture = if see { Some(self.picture()?) } else { None };
        let note = if see { "A picture of this window is attached.\n" } else { "" };
        Ok(Outcome { text: format!("{done}{note}{listing}"), picture })
    }

    fn limits(&self) -> Limits {
        // No grant: nothing is allowed.
        self.grant.lock().ok().and_then(|g| g.as_ref().map(|g| g.limits.clone())).unwrap_or(Limits { ask_every_step: true, only: Some(vec![]) })
    }

    /// Asks before an ordinary step if the user wants every step to ask, or if this one is risky.
    /// Returns whether it asked, since the screen may have changed meanwhile.
    fn ask_if(&self, risky: bool, what: &str) -> Res<bool> {
        let needed = risky || self.limits().ask_every_step;
        if needed {
            self.ask(what)?;
        }
        Ok(needed)
    }

    fn grant_id(&self) -> Res<u64> {
        self.grant.lock().ok().and_then(|g| g.as_ref().map(|g| g.id)).ok_or(Stopped)
    }

    /// Call right after `look`, which finds out whether the window holds anything private.
    fn picture(&mut self) -> Res<Vec<u8>> {
        let target = self.target()?;
        if self.private {
            return Err(Refused("this window has a password field or another private part, so no picture of it may be taken".into()));
        }
        let key = (self.grant_id()?, target.0 as isize);
        if !self.pictures.contains_key(&key) {
            self.ask(&format!("send pictures of \"{}\" to the AI model it uses", title_of(target)))?;
        }
        let mut rect = RECT::default();
        unsafe { GetWindowRect(target, &mut rect)? };
        self.check()?;
        let png = crate::picture::of_window(target).ok_or_else(|| Failed("Windows could not draw that window".into()))?;
        self.pictures.insert(key, rect);
        Ok(png)
    }

    fn picture_spot(&self, target: HWND, x: f64, y: f64) -> Res<(i32, i32)> {
        if !(0.0..=1000.0).contains(&x) || !(0.0..=1000.0).contains(&y) {
            return Err(Refused("x and y go from 0 to 1000".into()));
        }
        let seen = *self.pictures.get(&(self.grant_id()?, target.0 as isize)).ok_or_else(|| Refused("use see first".into()))?;
        let mut now = RECT::default();
        unsafe { GetWindowRect(target, &mut now)? };
        if (seen.left, seen.top, seen.right, seen.bottom) != (now.left, now.top, now.right, now.bottom) {
            return Err(Refused("the window has moved; use see again".into()));
        }
        let at = |from: i32, to: i32, v: f64| from + (f64::from(to - from - 1) * v / 1000.0).round() as i32;
        Ok((at(now.left, now.right, x), at(now.top, now.bottom, y)))
    }

    fn point(&mut self, x: f64, y: f64) -> Res<String> {
        let target = self.target()?;
        let (px, py) = self.picture_spot(target, x, y)?;
        (self.hooks.point_at)(px, py);
        self.ask(&format!("click the spot it is standing on, in \"{}\"", title_of(target)))?;
        self.mouse_click(px, py)?;
        Ok("Clicked that spot.\n".into())
    }

    fn drag(&mut self, from_x: f64, from_y: f64, to_x: f64, to_y: f64) -> Res<String> {
        let target = self.target()?;
        let (sx, sy) = self.picture_spot(target, from_x, from_y)?;
        let (ex, ey) = self.picture_spot(target, to_x, to_y)?;
        (self.hooks.point_at)(sx, sy);
        self.ask(&format!("drag across \"{}\"", title_of(target)))?;
        self.bring_to_front(target)?;
        if pid_of(unsafe { WindowFromPoint(POINT { x: sx, y: sy }) }) != pid_of(target)
            || pid_of(unsafe { WindowFromPoint(POINT { x: ex, y: ey }) }) != pid_of(target)
        {
            return Err(Refused("another window covers part of that drag".into()));
        }
        self.check()?;
        unsafe { SetCursorPos(sx, sy)? };
        send(&[mouse_input(MOUSEEVENTF_LEFTDOWN)])?;
        std::thread::sleep(Duration::from_millis(60));
        self.check()?;
        (self.hooks.point_at)(ex, ey);
        unsafe { SetCursorPos(ex, ey)? };
        std::thread::sleep(Duration::from_millis(60));
        send(&[mouse_input(MOUSEEVENTF_LEFTUP)])?;
        Ok("Dragged between those spots.\n".into())
    }

    fn type_at(&mut self, x: f64, y: f64, text: &str) -> Res<String> {
        check_text(text)?;
        let target = self.target()?;
        self.no_typing_in_explorer(target)?;
        let (px, py) = self.picture_spot(target, x, y)?;
        (self.hooks.point_at)(px, py);
        self.ask(&format!("click and type at that spot in \"{}\"", title_of(target)))?;
        self.mouse_click(px, py)?;
        std::thread::sleep(Duration::from_millis(80));
        self.send_unicode_text(target, text)?;
        Ok("Typed at that spot.\n".into())
    }

    /// Called again right before every effect, so Esc works in the middle of an action.
    fn check(&self) -> Res<()> {
        if active(&self.grant) { Ok(()) } else { Err(Stopped) }
    }

    fn ask(&self, what: &str) -> Res<()> {
        // Once stopped, no more questions.
        self.check()?;
        if !(self.hooks.confirm)(what) {
            return Err(Refused(format!("the user said no to: {what}. Do not try it again")));
        }
        self.check()
    }

    fn automation(&mut self) -> Res<IUIAutomation> {
        if let Some(a) = &self.automation {
            return Ok(a.clone());
        }
        let a: IUIAutomation = unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?
        };
        self.automation = Some(a.clone());
        Ok(a)
    }

    /// The window being worked in: the chosen one, or whatever usable window is in front.
    fn current(&mut self) -> Option<HWND> {
        let usable = usable_windows(&self.limits());
        let known = |h: HWND| usable.iter().any(|w| w.hwnd == h);
        let front = unsafe { GetForegroundWindow() };
        self.target = self.target.filter(|h| known(*h)).or(Some(front).filter(|h| known(*h)));
        self.target
    }

    fn look(&mut self) -> Res<String> {
        self.items.clear();
        self.private = false;
        let target = self.current();
        let windows = usable_windows(&self.limits());
        let mut out = String::new();
        if let Some(hwnd) = target {
            let title = windows.iter().find(|w| w.hwnd == hwnd).map(|w| format!("\"{}\" ({})", w.title, w.exe)).unwrap_or_default();
            out += &format!("Window: {title}\n");
            self.read(hwnd, &mut out)?;
        } else {
            out += "No app is selected. Use open or switch first.\n";
        }
        out += "\nOther windows:";
        for w in windows.iter().filter(|w| Some(w.hwnd) != target).take(12) {
            out += &format!("\n- {}", w.title);
        }
        Ok(out)
    }

    fn read(&mut self, target: HWND, out: &mut String) -> Res<()> {
        self.read_where(target, out, &is_protected)
    }

    #[cfg(test)]
    fn read_unprotected(&mut self, target: HWND, out: &mut String) {
        self.read_where(target, out, &|_| false).unwrap();
    }

    fn read_where(&mut self, target: HWND, out: &mut String, is_protected: &dyn Fn(&str) -> bool) -> Res<()> {
        let automation = self.automation()?;
        let pid = pid_of(target);
        // Menus and dropdowns are separate windows of the same app.
        let popups = top_level().into_iter().filter(|h| *h != target && pid_of(*h) == pid).filter(|h| unsafe { GetWindow(*h, GW_OWNER) }.is_ok_and(|o| o == target) || title_of(*h).is_empty());
        let roots: Vec<HWND> = [target].into_iter().chain(popups.take(3)).collect();
        let mut protected: HashMap<i32, bool> = HashMap::new();
        unsafe {
            let cache = automation.CreateCacheRequest()?;
            for p in [UIA_NamePropertyId, UIA_ControlTypePropertyId, UIA_BoundingRectanglePropertyId, UIA_IsEnabledPropertyId, UIA_IsPasswordPropertyId, UIA_ProcessIdPropertyId, UIA_IsOffscreenPropertyId, UIA_ValueValuePropertyId] {
                cache.AddProperty(p)?;
            }
            cache.AddPattern(UIA_ValuePatternId)?;
            let controls = automation.ControlViewCondition()?;
            for root in roots {
                let Ok(found) = automation.ElementFromHandle(root).and_then(|e| e.FindAllBuildCache(TreeScope_Descendants, &controls, &cache)) else { continue };
                for i in 0..found.Length()?.min(3_000) {
                    if self.items.len() >= MAX_ITEMS || out.len() >= MAX_LISTING_CHARS {
                        *out += "(More is not shown. Scroll with key pagedown.)\n";
                        // What was not read could be a password field.
                        self.private = true;
                        return Ok(());
                    }
                    let e = found.GetElement(i)?;
                    let Some(kind) = kind_of(e.CachedControlType()?) else { continue };
                    if e.CachedIsOffscreen().is_ok_and(|o| o.as_bool()) {
                        continue;
                    }
                    let owner = e.CachedProcessId().unwrap_or(0);
                    // Settings and other protected apps can sit inside a generic frame window.
                    if *protected.entry(owner).or_insert_with(|| is_protected(&exe_name(owner as u32))) {
                        self.private = true;
                        continue;
                    }
                    let name = one_line(&e.CachedName()?.to_string(), 120);
                    let editable = matches!(kind, "field" | "document" | "dropdown");
                    if name.is_empty() && !editable {
                        continue;
                    }
                    // Labels repeat the name of the control they sit in.
                    if kind == "text" && self.items.last().is_some_and(|p| p.name == name) {
                        continue;
                    }
                    let value = if !editable {
                        String::new()
                    } else if e.CachedIsPassword()?.as_bool() {
                        self.private = true;
                        " (password, off limits)".into()
                    } else {
                        let v = one_line(&e.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|p| p.CachedValue()).map(|v| v.to_string()).unwrap_or_default(), 300);
                        if v.is_empty() { v } else { format!(" = \"{v}\"") }
                    };
                    let off = if e.CachedIsEnabled()?.as_bool() { "" } else { " (disabled)" };
                    let rect = e.CachedBoundingRectangle()?;
                    self.items.push(Item { element: e, name: name.clone(), kind, rect });
                    *out += &format!("[{}] {kind} \"{name}\"{value}{off}\n", self.items.len());
                }
            }
        }
        Ok(())
    }

    /// The numbered control from the last listing, if it is still what it was.
    fn item(&self, number: usize) -> Res<&Item> {
        let item = number.checked_sub(1).and_then(|i| self.items.get(i)).ok_or_else(|| Refused(format!("there is no element {number}; look again")))?;
        let now = unsafe { item.element.CurrentName() }.map(|n| one_line(&n.to_string(), 120));
        if now.ok().as_ref() != Some(&item.name) {
            return Err(Refused("the screen has changed; look again".into()));
        }
        Ok(item)
    }

    fn target(&self) -> Res<HWND> {
        self.target.filter(|h| unsafe { IsWindow(Some(*h)) }.as_bool()).ok_or_else(|| Refused("no app is selected; use open or switch first".into()))
    }

    fn click(&mut self, number: usize) -> Res<String> {
        let item = self.item(number)?;
        let label = format!("{} \"{}\"", item.kind, item.name);
        let where_ = title_of(self.target()?);
        if self.ask_if(item.asks(), &format!("click {label} in {where_}"))? {
            self.item(number)?;
        }
        let (x, y) = ((item.rect.left + item.rect.right) / 2, (item.rect.top + item.rect.bottom) / 2);
        (self.hooks.point_at)(x, y);
        self.check()?;
        unsafe {
            let e = &item.element;
            // Pressing the control itself is exact and leaves the user's mouse alone.
            let pressed = if matches!(item.kind, "field" | "document") {
                Some(e.SetFocus())
            } else if let Ok(p) = e.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
                Some(p.Invoke())
            } else if let Ok(p) = e.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
                Some(p.Select())
            } else if let Ok(p) = e.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
                Some(p.Toggle())
            } else if let Ok(p) = e.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId) {
                Some(p.Expand())
            } else {
                None
            };
            match pressed {
                Some(r) => r?,
                None => self.mouse_click(x, y)?,
            }
        }
        Ok(format!("Clicked {label}.\n"))
    }

    fn double_click(&mut self, number: usize) -> Res<String> {
        let item = self.item(number)?;
        let label = format!("{} \"{}\"", item.kind, item.name);
        let where_ = title_of(self.target()?);
        if self.ask_if(item.asks(), &format!("double-click {label} in {where_}"))? {
            self.item(number)?;
        }
        let (x, y) = ((item.rect.left + item.rect.right) / 2, (item.rect.top + item.rect.bottom) / 2);
        (self.hooks.point_at)(x, y);
        self.mouse_click(x, y)?;
        std::thread::sleep(Duration::from_millis(40));
        self.mouse_click(x, y)?;
        Ok(format!("Double-clicked {label}.\n"))
    }

    fn right_click(&mut self, number: usize) -> Res<String> {
        let item = self.item(number)?;
        let label = format!("{} \"{}\"", item.kind, item.name);
        let where_ = title_of(self.target()?);
        if self.ask_if(item.asks(), &format!("right-click {label} in {where_}"))? {
            self.item(number)?;
        }
        let (x, y) = ((item.rect.left + item.rect.right) / 2, (item.rect.top + item.rect.bottom) / 2);
        (self.hooks.point_at)(x, y);
        let target = self.target()?;
        self.bring_to_front(target)?;
        if pid_of(unsafe { WindowFromPoint(POINT { x, y }) }) != pid_of(target) {
            return Err(Refused("another window covers that control".into()));
        }
        self.check()?;
        unsafe { SetCursorPos(x, y)? };
        send(&[mouse_input(MOUSEEVENTF_RIGHTDOWN), mouse_input(MOUSEEVENTF_RIGHTUP)])?;
        Ok(format!("Right-clicked {label}.\n"))
    }

    fn scroll(&mut self, direction: &str, amount: i32) -> Res<String> {
        let dir = direction.trim().to_lowercase();
        let ticks = amount.clamp(1, 10) * 120;
        let (flags, delta) = match dir.as_str() {
            "up" => (MOUSEEVENTF_WHEEL, ticks),
            "down" => (MOUSEEVENTF_WHEEL, -ticks),
            "left" => (MOUSEEVENTF_HWHEEL, -ticks),
            "right" => (MOUSEEVENTF_HWHEEL, ticks),
            _ => return Err(Refused("scroll direction must be up, down, left, or right".into())),
        };
        let target = self.target()?;
        let mut rect = RECT::default();
        unsafe { GetWindowRect(target, &mut rect)? };
        let (cx, cy) = ((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
        (self.hooks.point_at)(cx, cy);
        self.bring_to_front(target)?;
        if pid_of(unsafe { WindowFromPoint(POINT { x: cx, y: cy }) }) != pid_of(target) {
            return Err(Refused("another window covers that window".into()));
        }
        self.check()?;
        unsafe { SetCursorPos(cx, cy)? };
        send(&[mouse_wheel_input(flags, delta)])?;
        Ok(format!("Scrolled {dir}.\n"))
    }

    fn mouse_click(&self, x: i32, y: i32) -> Res<()> {
        let target = self.target()?;
        self.bring_to_front(target)?;
        // Something else may cover that spot; never click into another app.
        if pid_of(unsafe { WindowFromPoint(POINT { x, y }) }) != pid_of(target) {
            return Err(Refused("another window covers that control".into()));
        }
        self.check()?;
        unsafe { SetCursorPos(x, y)? };
        send(&[mouse_input(MOUSEEVENTF_LEFTDOWN), mouse_input(MOUSEEVENTF_LEFTUP)])
    }

    fn type_text(&mut self, number: usize, text: &str) -> Res<String> {
        check_text(text)?;
        let target = self.target()?;
        self.no_typing_in_explorer(target)?;
        let item = self.item(number)?;
        if !matches!(item.kind, "field" | "document" | "dropdown") {
            return Err(Refused(format!("element {number} is a {}, not something to type into", item.kind)));
        }
        // If Windows can't say, treat it as a password field.
        if unsafe { item.element.CurrentIsPassword() }.map_or(true, |p| p.as_bool()) {
            return Err(Refused("that is a password field. Ask the user to fill it in themselves".into()));
        }
        (self.hooks.point_at)((item.rect.left + item.rect.right) / 2, (item.rect.top + item.rect.bottom) / 2);
        if self.ask_if(false, &format!("type \"{}\" into \"{}\"", one_line(text, 200), item.name))? {
            self.item(number)?;
        }
        self.check()?;
        unsafe {
            let direct = item.element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId);
            let set = direct.is_ok_and(|p| p.CurrentIsReadOnly().is_ok_and(|r| !r.as_bool()) && p.SetValue(&text.into()).is_ok());
            if set {
                return Ok(format!("Set \"{}\" to the new text.\n", item.name));
            }
            self.bring_to_front(target)?;
            item.element.SetFocus()?;
        }
        self.send_unicode_text(target, text)?;
        Ok(format!("Typed into \"{}\".\n", item.name))
    }

    fn send_unicode_text(&self, target: HWND, text: &str) -> Res<()> {
        for (i, line) in text.split('\n').enumerate() {
            if i > 0 {
                // Plain Enter would send the message in many apps.
                press(&[VK_SHIFT, VK_RETURN])?;
            }
            for chunk in line.trim_end_matches('\r').encode_utf16().collect::<Vec<_>>().chunks(16) {
                self.check()?;
                if unsafe { GetForegroundWindow() } != target {
                    return Err(Failed("another window came to the front while typing".into()));
                }
                let keys = chunk.iter().flat_map(|c| [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP].map(|f| key_input(VIRTUAL_KEY(0), *c, f)));
                send(&keys.collect::<Vec<_>>())?;
                std::thread::sleep(Duration::from_millis(12));
            }
        }
        Ok(())
    }

    fn key(&mut self, key: &str) -> Res<String> {
        let (keys, navigation) = parse_key(key).ok_or_else(|| Refused(format!("the key \"{}\" is not allowed", one_line(key, 20))))?;
        let target = self.target()?;
        if !navigation {
            self.no_typing_in_explorer(target)?;
        }
        let mut risky = false;
        if keys == [VK_RETURN] {
            let (name, value) = unsafe {
                let focused = self.automation()?.GetFocusedElement()?;
                let value = focused.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|p| p.CurrentValue()).map(|v| v.to_string()).unwrap_or_default();
                (focused.CurrentName().map(|n| n.to_string()).unwrap_or_default(), value)
            };
            risky = enter_needs_confirmation(&name, &value);
        }
        self.ask_if(risky, &format!("press {} in {}", if keys == [VK_RETURN] { "Enter" } else { key }, title_of(target)))?;
        self.bring_to_front(target)?;
        self.check()?;
        press(&keys)?;
        Ok(format!("Pressed {key}.\n"))
    }

    /// Explorer's address bar and Start search can run any program.
    fn no_typing_in_explorer(&self, target: HWND) -> Res<()> {
        let exe = exe_name(pid_of(target));
        if ["explorer", "searchhost", "startmenuexperiencehost", "shellexperiencehost"].contains(&exe.as_str()) {
            return Err(Refused("typing is not allowed in File Explorer or the Start menu; use open for apps".into()));
        }
        Ok(())
    }

    fn bring_to_front(&self, hwnd: HWND) -> Res<()> {
        unsafe {
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
            if GetForegroundWindow() != hwnd {
                // Windows lets a process change the front window only right after it sent input.
                let _ = send(&[mouse_input(MOUSE_EVENT_FLAGS(0))]);
                let _ = SetForegroundWindow(hwnd);
                std::thread::sleep(Duration::from_millis(120));
            }
            if GetForegroundWindow() == hwnd { Ok(()) } else { Err(Failed("that window could not be brought to the front".into())) }
        }
    }

    fn switch(&mut self, query: &str) -> Res<String> {
        let q = query.trim().to_lowercase();
        let found = usable_windows(&self.limits()).into_iter().find(|w| !q.is_empty() && w.title.to_lowercase().contains(&q));
        let w = found.ok_or_else(|| Refused(format!("no window matches \"{}\"", one_line(query, 60))))?;
        self.target = Some(w.hwnd);
        self.bring_to_front(w.hwnd)?;
        Ok(format!("Switched to \"{}\".\n", w.title))
    }

    fn add_app(&self, exe: &str) {
        if let Ok(mut g) = self.grant.lock() {
            if let Some(list) = g.as_mut().and_then(|g| g.limits.only.as_mut()) {
                if !exe.is_empty() {
                    list.push(exe.into());
                }
            }
        }
    }

    fn open(&mut self, app: &str) -> Res<String> {
        let (name, id) = find_app(app)?;
        let limits = self.limits();
        // With a list of apps, the user is asked about any other. A yes adds what opens to the list.
        let new_app = !limits.allows(&name);
        self.ask_if(new_app, &format!("open {name}"))?;
        let before = unsafe { GetForegroundWindow() };
        let already = top_level();
        self.check()?;
        let path = HSTRING::from(format!("shell:AppsFolder\\{id}"));
        let started = unsafe { ShellExecuteW(None, w!("open"), &path, PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
        if started.0 as isize <= 32 {
            return Err(Failed(format!("{name} did not start")));
        }
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(250));
            self.check()?;
            let front = unsafe { GetForegroundWindow() };
            if new_app && front != before && !already.contains(&front) {
                self.add_app(&exe_name(pid_of(front)));
            }
            if front != before && usable_windows(&self.limits()).iter().any(|w| w.hwnd == front) {
                self.target = Some(front);
                break;
            }
        }
        Ok(format!("Opened {name}.\n"))
    }
}

/// An installed app from the Start menu's own list, so only things the user installed can start.
fn find_app(query: &str) -> Res<(String, String)> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Err(Refused("say which app to open".into()));
    }
    let mut best: Option<(u8, String, String)> = None;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
        let apps: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
        let text = |item: &IShellItem, form: SIGDN| -> Option<String> {
            let raw = item.GetDisplayName(form).ok()?;
            let s = raw.to_string().ok();
            CoTaskMemFree(Some(raw.0.cast()));
            s
        };
        loop {
            let mut slot = [None];
            let mut n = 0;
            if apps.Next(&mut slot, Some(&mut n)).is_err() || n == 0 {
                break;
            }
            let Some(item) = slot[0].take() else { break };
            let (Some(name), Some(id)) = (text(&item, SIGDN_NORMALDISPLAY), text(&item, SIGDN_PARENTRELATIVEPARSING)) else { continue };
            let lower = name.to_lowercase();
            let rank = if lower == q { 0 } else if lower.starts_with(&q) { 1 } else if lower.contains(&q) { 2 } else { continue };
            if best.as_ref().map_or(true, |(r, n, _)| (rank, name.len()) < (*r, n.len())) {
                best = Some((rank, name, id));
            }
        }
    }
    let (_, name, id) = best.ok_or_else(|| Refused(format!("no installed app matches \"{}\"", one_line(query, 60))))?;
    let lower = name.to_lowercase();
    let off_limits = ["terminal", "powershell", "command prompt", "registry", "uninstall", "git bash", "git cmd", "run", "settings", "control panel", "task manager", "password"];
    if off_limits.iter().any(|w| lower.split(|c: char| !c.is_alphanumeric()).collect::<Vec<_>>().join(" ").contains(w)) {
        return Err(Refused(format!("{name} is off limits to agents")));
    }
    Ok((name, id))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn computer(answer: bool) -> (Computer, Arc<Mutex<Vec<String>>>) {
        let asked: Arc<Mutex<Vec<String>>> = Arc::default();
        let log = Arc::clone(&asked);
        let confirm = Box::new(move |q: &str| {
            log.lock().unwrap().push(q.into());
            answer
        });
        (Computer::new(Hooks { point_at: Box::new(|_, _| {}), confirm }), asked)
    }

    #[test]
    fn nothing_works_without_a_grant_and_stop_ends_it() {
        let (c, _) = computer(true);
        assert!(matches!(c.act(Action::Look), Err(Stopped)));
        let (tx, ended) = mpsc::channel();
        c.allow(Limits::default(), move || tx.send(()).unwrap());
        assert!(c.active());
        c.stop();
        assert!(!c.active());
        ended.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(matches!(c.act(Action::Open { app: "notepad".into() }), Err(Stopped)));
    }

    #[test]
    fn limits_keys_and_text() {
        for bad in ["win+r", "alt+f4", "delete", "space", "f5", "ctrl+w", "escape", ""] {
            assert!(parse_key(bad).is_none(), "{bad}");
        }
        assert!(parse_key("Ctrl + A").is_some());
        assert!(check_text("  JavaScript:alert(1)").is_err());
        assert!(check_text(&"x".repeat(MAX_TYPE_CHARS + 1)).is_err());
        assert!(check_text("hello\nworld").is_ok());
    }

    #[test]
    fn actions_parse_from_what_the_model_sends() {
        assert!(matches!(serde_json::from_str(r#"{"action":"click","element":3}"#), Ok(Action::Click { element: 3 })));
        assert!(matches!(serde_json::from_str(r#"{"action":"double_click","element":2}"#), Ok(Action::DoubleClick { element: 2 })));
        assert!(matches!(serde_json::from_str(r#"{"action":"right_click","element":4}"#), Ok(Action::RightClick { element: 4 })));
        assert!(matches!(serde_json::from_str(r#"{"action":"scroll","direction":"down","amount":4}"#), Ok(Action::Scroll { .. })));
        assert!(matches!(serde_json::from_str(r#"{"action":"drag","from_x":100,"from_y":200,"to_x":400,"to_y":200}"#), Ok(Action::Drag { .. })));
        assert!(matches!(serde_json::from_str(r#"{"action":"type_at","x":250,"y":120,"text":"hello"}"#), Ok(Action::TypeAt { .. })));
        assert!(serde_json::from_str::<Action>(r#"{"action":"shell","text":"calc"}"#).is_err());
    }

    /// Drives a real window of our own, in the background: no mouse, keyboard or focus is used.
    #[test]
    fn reads_clicks_and_types_in_a_real_window_but_not_its_password() {
        let script = r#"
            Add-Type -AssemblyName System.Windows.Forms
            Add-Type -ReferencedAssemblies System.Windows.Forms 'public class Quiet : System.Windows.Forms.Form { protected override bool ShowWithoutActivation { get { return true; } } }'
            $f = New-Object Quiet; $f.Text = 'PexVeth Test Form'; $f.ShowInTaskbar = $false
            $f.StartPosition = 'Manual'; $f.Location = '40,40'; $f.Size = '360,240'
            $t = New-Object Windows.Forms.TextBox; $t.AccessibleName = 'Note'; $t.Top = 10
            $p = New-Object Windows.Forms.TextBox; $p.AccessibleName = 'Secret'; $p.UseSystemPasswordChar = $true; $p.Text = 'hunter2'; $p.Top = 40
            $l = New-Object Windows.Forms.Label; $l.Text = 'waiting'; $l.Top = 70
            $b = New-Object Windows.Forms.Button; $b.Text = 'Apply'; $b.Top = 100; $b.Add_Click({ $l.Text = 'applied ' + $t.Text })
            $s = New-Object Windows.Forms.Button; $s.Text = 'Send'; $s.Top = 130; $s.Add_Click({ $l.Text = 'sent' })
            $f.Controls.AddRange(@($t, $p, $l, $b, $s))
            $k = New-Object Windows.Forms.Timer; $k.Interval = 60000; $k.Add_Tick({ $f.Close() }); $k.Start()
            [Windows.Forms.Application]::Run($f)"#;
        let mut child = std::process::Command::new("powershell.exe").args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", script]).spawn().unwrap();
        let pid = child.id();
        let result = std::panic::catch_unwind(|| {
            let deadline = Instant::now() + Duration::from_secs(40);
            let hwnd = loop {
                if let Some(h) = top_level().into_iter().find(|h| pid_of(*h) == pid && title_of(*h) == "PexVeth Test Form") {
                    break h;
                }
                assert!(Instant::now() < deadline, "the test form did not open");
                std::thread::sleep(Duration::from_millis(200));
            };
            // PowerShell windows are off limits, as they should be, so the rules for usable windows are
            // skipped here by driving the worker directly.
            assert!(!usable_windows(&Limits::default()).iter().any(|w| w.hwnd == hwnd));
            let grant: SharedGrant = Arc::new(Mutex::new(Some(Grant { id: 1, until: Instant::now() + Duration::from_secs(60), limits: Limits::default() })));
            let mut w = Worker { grant: Arc::clone(&grant), hooks: Hooks { point_at: Box::new(|_, _| {}), confirm: Box::new(|_| false) }, automation: None, target: Some(hwnd), items: vec![], private: false, pictures: HashMap::new() };
            let read = |w: &mut Worker| {
                w.items.clear();
                let mut out = String::new();
                w.read_unprotected(hwnd, &mut out);
                out
            };
            let find = |w: &Worker, name: &str| w.items.iter().position(|i| i.name == name && i.kind != "text").unwrap() + 1;

            let listing = read(&mut w);
            assert!(listing.contains("button \"Apply\""), "{listing}");
            assert!(listing.contains("password, off limits") && !listing.contains("hunter2"), "{listing}");
            // The window can be drawn, but not while it shows a password field.
            assert!(crate::picture::of_window(hwnd).is_some_and(|p| p.starts_with(b"\x89PNG") && p.len() > 500));
            assert!(w.private && matches!(w.picture(), Err(Refused(_))));
            // Without that field it still asks, and here the answer is always no.
            w.private = false;
            assert!(matches!(w.picture(), Err(Refused(why)) if why.contains("said no")));
            assert!(matches!(w.point(500.0, 500.0), Err(Refused(why)) if why.contains("see first")));
            assert!(matches!(w.point(1000.5, 0.0), Err(Refused(_))));

            let n = find(&w, "Note");
            w.type_text(n, "hello").unwrap();
            let n = find(&w, "Apply");
            w.click(n).unwrap();
            let after = read(&mut w);
            // Not an exact match: a key pressed by whoever is at this PC can land in the form too.
            assert!(after.lines().any(|l| l.contains("applied") && l.contains("hello")), "{after}");

            // With every step asking, and the answer always no, even a harmless button does nothing.
            grant.lock().unwrap().as_mut().unwrap().limits.ask_every_step = true;
            assert!(matches!(w.click(n), Err(Refused(why)) if why.contains("said no")));
            grant.lock().unwrap().as_mut().unwrap().limits.ask_every_step = false;

            let n = find(&w, "Secret");
            assert!(matches!(w.type_text(n, "x"), Err(Refused(_))));
            let n = find(&w, "Send");
            assert!(matches!(w.click(n), Err(Refused(_))));
            assert!(!read(&mut w).contains("\"sent\""));
            *grant.lock().unwrap() = None;
            let n = find(&w, "Apply");
            assert!(matches!(w.click(n), Err(Stopped)));
        });
        let _ = child.kill();
        let _ = child.wait();
        result.unwrap();
    }

    #[test]
    fn without_a_grant_the_limits_allow_nothing() {
        let w = Worker { grant: Arc::default(), hooks: Hooks { point_at: Box::new(|_, _| {}), confirm: Box::new(|_| true) }, automation: None, target: None, items: vec![], private: false, pictures: HashMap::new() };
        assert!(!w.limits().allows("notepad") && w.limits().ask_every_step);
    }

    #[test]
    fn finds_installed_apps_but_not_terminals() {
        assert!(find_app("notepad").is_ok_and(|(name, _)| name.to_lowercase().contains("notepad")));
        assert!(matches!(find_app("windows powershell"), Err(Refused(_))));
        assert!(matches!(find_app("no such app 9f3"), Err(Refused(_))));
    }
}
