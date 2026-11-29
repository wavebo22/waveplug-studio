// 画布拆层: AI 拆层's parts drawn straight on Photoshop's canvas, and edited there — no panel.
// The plugin sends every part's box on screen (src/ui/aiDecompose.ts, src/ui/app.ts decomposeBoard)
// and gets back what the user does with them: the part hovered, the one clicked (it gets eight
// handles), a box dragged (moved or resized, applied when the button is let go — no Enter), a
// right click (tick / untick it), a double click (Photoshop's selection of it).
//
// Drawing: one per-pixel-alpha layered window over the canvas view, click-through (like the hover
// frame, frame.rs): boxes in their colours with a number-and-name tile, the hovered one lit, the
// active one with handles. Input: a low-level mouse hook on this window's thread — a press inside
// a part (or on a handle) is taken from Photoshop and handled here, every other press, the wheel
// and every move reach Photoshop as before. Only while the board is up and Photoshop is the
// window in front (win.rs photoshop_present); away, everything hides.

use crate::protocol::ScreenRect;
use serde::Deserialize;

/// One part as the plugin sends it (screen px).
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct BoardPart {
    pub id: u32,
    pub rect: ScreenRect,
    #[serde(default)]
    pub label: String,
    /// "#rrggbb"
    #[serde(default)]
    pub color: String,
    /// not ticked (not cut): drawn fainter
    #[serde(default)]
    pub dim: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Board {
    pub parts: Vec<BoardPart>,
    /// the canvas view: nothing is drawn or taken outside it
    pub clip: ScreenRect,
    pub active: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Grip {
    Move,
    N,
    S,
    E,
    W,
    NE,
    NW,
    SE,
    SW,
}

fn inside(r: &ScreenRect, x: f64, y: f64) -> bool {
    x >= r.left && x < r.right && y >= r.top && y < r.bottom
}

/// The handles of `r` (their centres), in the order of `GRIPS`.
fn handles(r: &ScreenRect) -> [(f64, f64, Grip); 8] {
    let (cx, cy) = ((r.left + r.right) / 2.0, (r.top + r.bottom) / 2.0);
    [
        (r.left, r.top, Grip::NW),
        (cx, r.top, Grip::N),
        (r.right, r.top, Grip::NE),
        (r.right, cy, Grip::E),
        (r.right, r.bottom, Grip::SE),
        (cx, r.bottom, Grip::S),
        (r.left, r.bottom, Grip::SW),
        (r.left, cy, Grip::W),
    ]
}

/// What is under (x, y): a handle of the active part (within `grab` px), else the smallest part
/// containing the point (a small box on a big one wins), as Move.
pub fn hit(b: &Board, x: f64, y: f64, grab: f64) -> Option<(u32, Grip)> {
    if !inside(&b.clip, x, y) {
        return None;
    }
    if let Some(a) = b.active.and_then(|id| b.parts.iter().find(|p| p.id == id)) {
        for (hx, hy, g) in handles(&a.rect) {
            if (x - hx).abs() <= grab && (y - hy).abs() <= grab {
                return Some((a.id, g));
            }
        }
    }
    b.parts
        .iter()
        .filter(|p| inside(&p.rect, x, y))
        .min_by(|a, b| area(&a.rect).total_cmp(&area(&b.rect)))
        .map(|p| (p.id, Grip::Move))
}

fn area(r: &ScreenRect) -> f64 {
    (r.right - r.left) * (r.bottom - r.top)
}

/// `from` dragged by (dx, dy) at `grip`: its edges (a corner two) or all of it; never smaller than `min`.
pub fn drag_rect(from: ScreenRect, grip: Grip, dx: f64, dy: f64, min: f64) -> ScreenRect {
    let mut r = from;
    match grip {
        Grip::Move => {
            r.left += dx;
            r.right += dx;
            r.top += dy;
            r.bottom += dy;
            return r;
        }
        Grip::N | Grip::NE | Grip::NW => r.top = (from.top + dy).min(from.bottom - min),
        _ => {}
    }
    match grip {
        Grip::S | Grip::SE | Grip::SW => r.bottom = (from.bottom + dy).max(from.top + min),
        _ => {}
    }
    match grip {
        Grip::W | Grip::NW | Grip::SW => r.left = (from.left + dx).min(from.right - min),
        _ => {}
    }
    match grip {
        Grip::E | Grip::NE | Grip::SE => r.right = (from.right + dx).max(from.left + min),
        _ => {}
    }
    r
}

/// A label's coverage: `w` × `h`, 0–255.
pub struct Glyphs {
    pub w: i32,
    pub h: i32,
    pub alpha: Vec<u8>,
}

/// The board as premultiplied BGRA pixels over `clip` (its window): each part's box (`drag`
/// overrides one part's), its tile with the label (`label` gives its coverage), the hovered part
/// filled faintly, the active one's handles. `k`: the display scale (1 at 100 %).
pub fn render(b: &Board, hover: Option<u32>, drag: Option<(u32, ScreenRect)>, k: i32, label: &mut dyn FnMut(&str) -> Option<Glyphs>) -> ((i32, i32, i32, i32), Vec<u32>) {
    let win = (b.clip.left.floor() as i32, b.clip.top.floor() as i32, b.clip.right.ceil() as i32, b.clip.bottom.ceil() as i32);
    let (w, h) = ((win.2 - win.0).max(1), (win.3 - win.1).max(1));
    let mut px = vec![0u32; (w * h) as usize];
    let put = |px: &mut Vec<u32>, x: i32, y: i32, (r, g, bl): (u8, u8, u8), a: u8| {
        if x < 0 || y < 0 || x >= w || y >= h {
            return;
        }
        let i = (y * w + x) as usize;
        // source over (both premultiplied)
        let d = px[i];
        let (da, dr, dg, db) = ((d >> 24) as u32, ((d >> 16) & 255) as u32, ((d >> 8) & 255) as u32, (d & 255) as u32);
        let sa = a as u32;
        let mul = |c: u8| c as u32 * sa / 255;
        let inv = 255 - sa;
        let na = sa + da * inv / 255;
        let nr = mul(r) + dr * inv / 255;
        let ng = mul(g) + dg * inv / 255;
        let nb = mul(bl) + db * inv / 255;
        px[i] = (na << 24) | (nr << 16) | (ng << 8) | nb;
    };
    let fill = |px: &mut Vec<u32>, l: i32, t: i32, r: i32, bt: i32, c: (u8, u8, u8), a: u8| {
        for y in t.max(0)..bt.min(h) {
            for x in l.max(0)..r.min(w) {
                put(px, x, y, c, a);
            }
        }
    };
    // big ones first: a small box on a big one is drawn over it
    let mut order: Vec<&BoardPart> = b.parts.iter().collect();
    order.sort_by(|a, c| area(&c.rect).total_cmp(&area(&a.rect)));
    for p in order {
        let r = drag.filter(|d| d.0 == p.id).map(|d| d.1).unwrap_or(p.rect);
        let color = crate::frame::parse_color(&p.color).unwrap_or((30, 140, 255));
        let (l, t, rr, bt) = ((r.left.round() as i32) - win.0, (r.top.round() as i32) - win.1, (r.right.round() as i32) - win.0, (r.bottom.round() as i32) - win.1);
        let on = hover == Some(p.id) || b.active == Some(p.id);
        let line = if on { 3 * k } else { 2 * k };
        let a = if p.dim && !on { 120 } else { 230 };
        if hover == Some(p.id) {
            fill(&mut px, l, t, rr, bt, color, 34);
        }
        // the edges, outside the box (the box itself stays clear)
        fill(&mut px, l - line, t - line, rr + line, t, color, a);
        fill(&mut px, l - line, bt, rr + line, bt + line, color, a);
        fill(&mut px, l - line, t, l, bt, color, a);
        fill(&mut px, rr, t, rr + line, bt, color, a);
        // the tile: above the box when there is room, else just inside it
        if let Some(gl) = label(&p.label) {
            let pad = 3 * k;
            let (tw, th) = (gl.w + 2 * pad, gl.h + pad);
            let tx = (l - line).max(0).min(w - tw).max(0);
            let ty = if t - line - th >= 0 { t - line - th } else { t };
            fill(&mut px, tx, ty, tx + tw, ty + th, color, if p.dim && !on { 170 } else { 235 });
            for gy in 0..gl.h {
                for gx in 0..gl.w {
                    let c = gl.alpha[(gy * gl.w + gx) as usize];
                    if c > 0 {
                        put(&mut px, tx + pad + gx, ty + pad / 2 + gy, (255, 255, 255), c);
                    }
                }
            }
        }
        if b.active == Some(p.id) {
            let s = 4 * k;
            let rs = ScreenRect { left: r.left - win.0 as f64, top: r.top - win.1 as f64, right: r.right - win.0 as f64, bottom: r.bottom - win.1 as f64 };
            for (hx, hy, _) in handles(&rs) {
                let (hx, hy) = (hx.round() as i32, hy.round() as i32);
                fill(&mut px, hx - s - k, hy - s - k, hx + s + k, hy + s + k, color, 255);
                fill(&mut px, hx - s, hy - s, hx + s, hy + s, (255, 255, 255), 255);
            }
        }
    }
    (win, px)
}

#[cfg(windows)]
pub use imp::set;

/// Shows the board (None: takes it away).
#[cfg(not(windows))]
pub fn set(_board: Option<Board>) {}

#[cfg(windows)]
mod imp {
    use std::collections::HashMap;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use std::sync::{Mutex, Once};
    use std::thread;

    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, GetDC, GetTextExtentPoint32W, MonitorFromPoint, ReleaseDC, SelectObject,
        SetBkColor, SetBkMode, SetTextColor, TextOutW, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::HiDpi::GetDpiForMonitor;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetDoubleClickTime;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, PostMessageW, RegisterClassW, SetTimer, SetWindowPos,
        SetWindowsHookExW, ShowWindow, UpdateLayeredWindow, MSG, MSLLHOOKSTRUCT, WNDCLASSW,
    };

    use super::{drag_rect, hit, render, Board, Glyphs, Grip};
    use crate::log;
    use crate::protocol::{Event, ScreenRect};

    const WS_POPUP: u32 = 0x8000_0000;
    const WS_EX_TOPMOST: u32 = 0x0000_0008;
    const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const WS_EX_LAYERED: u32 = 0x0008_0000;
    const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
    const WM_APP_BOARD: u32 = 0x8000 + 41;
    const WM_TIMER: u32 = 0x0113;
    const WM_MOUSEACTIVATE: u32 = 0x0021;
    const MA_NOACTIVATE: LRESULT = 3;
    const WM_NCHITTEST: u32 = 0x0084;
    const HTTRANSPARENT: LRESULT = -1;
    const SW_HIDE: i32 = 0;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const SWP_NOOWNERZORDER: u32 = 0x0200;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const HWND_TOPMOST: HWND = -1isize as HWND;
    const ULW_ALPHA: u32 = 2;
    const WH_MOUSE_LL: i32 = 14;
    const M_MOVE: usize = 0x0200;
    const M_LDOWN: usize = 0x0201;
    const M_LUP: usize = 0x0202;
    const M_RDOWN: usize = 0x0204;
    const M_RUP: usize = 0x0205;
    const PRESENCE_TIMER: usize = 1;
    const MONITOR_DEFAULTTONEAREST: u32 = 2;

    static HWND_SELF: AtomicIsize = AtomicIsize::new(0);
    static BOARD: Mutex<Option<Board>> = Mutex::new(None);
    static POSTED: AtomicBool = AtomicBool::new(false);
    static PRESENT: AtomicBool = AtomicBool::new(true);
    static START: Once = Once::new();

    /// what the pointer is doing on the board (the hook's thread only)
    struct Input {
        hover: Option<u32>,
        drag: Option<Drag>,
        /// a right press taken: its release is taken too
        right: bool,
        /// the last press on a part, for telling a double click
        last: Option<(u32, u32)>,
        glyphs: HashMap<String, Option<(i32, i32, Vec<u8>)>>,
    }
    struct Drag {
        id: u32,
        grip: Grip,
        x: f64,
        y: f64,
        from: ScreenRect,
        now: ScreenRect,
        moved: bool,
    }
    static INPUT: Mutex<Option<Input>> = Mutex::new(None);

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    fn scale_at(x: i32, y: i32) -> i32 {
        let (mut dx, mut dy) = (96u32, 96u32);
        unsafe { GetDpiForMonitor(MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST), 0, &mut dx, &mut dy) };
        ((dx as f64 / 96.0).round() as i32).max(1)
    }

    fn post() {
        let h = HWND_SELF.load(Ordering::SeqCst) as HWND;
        if !h.is_null() && !POSTED.swap(true, Ordering::SeqCst) {
            unsafe { PostMessageW(h, WM_APP_BOARD, 0, 0) };
        }
    }

    /// Shows the board (None: takes it away). A part that went away takes its hover and drag along.
    pub fn set(board: Option<Board>) {
        if board.is_none() && HWND_SELF.load(Ordering::SeqCst) == 0 {
            return;
        }
        if let Ok(mut b) = BOARD.lock() {
            if *b == board {
                return;
            }
            *b = board;
        }
        START.call_once(|| {
            thread::spawn(run);
        });
        post();
    }

    fn send(action: &'static str, id: u32, rect: Option<ScreenRect>) {
        crate::server::send(&Event::DecomposeInput {
            action,
            id,
            left: rect.map(|r| r.left),
            top: rect.map(|r| r.top),
            right: rect.map(|r| r.right),
            bottom: rect.map(|r| r.bottom),
        });
    }

    /// A label's coverage, drawn by GDI (white on black, its red channel as the coverage).
    unsafe fn glyphs(text: &str, px: i32) -> Option<(i32, i32, Vec<u8>)> {
        if text.is_empty() {
            return None;
        }
        let dc = CreateCompatibleDC(null_mut());
        let face = wide("Microsoft YaHei UI");
        let font = CreateFontW(-px, 0, 0, 0, 600, 0, 0, 0, 1, 0, 0, 4, 0, face.as_ptr());
        let old_font = SelectObject(dc, font);
        let t: Vec<u16> = text.encode_utf16().collect();
        let mut size = SIZE { cx: 0, cy: 0 };
        GetTextExtentPoint32W(dc, t.as_ptr(), t.len() as i32, &mut size);
        let (w, h) = (size.cx.clamp(1, 1600), size.cy.clamp(1, 200));
        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: 0, biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0 };
        let mut bits: *mut std::ffi::c_void = null_mut();
        let dib = CreateDIBSection(dc, &bmi, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        let mut out = None;
        if !dib.is_null() && !bits.is_null() {
            let old_bmp = SelectObject(dc, dib);
            SetBkMode(dc, 2); // OPAQUE
            SetBkColor(dc, 0);
            SetTextColor(dc, 0x00FF_FFFF);
            TextOutW(dc, 0, 0, t.as_ptr(), t.len() as i32);
            let src = std::slice::from_raw_parts(bits as *const u32, (w * h) as usize);
            out = Some((w, h, src.iter().map(|p| ((p >> 16) & 255) as u8).collect()));
            SelectObject(dc, old_bmp);
            DeleteObject(dib);
        }
        SelectObject(dc, old_font);
        DeleteObject(font);
        DeleteDC(dc);
        out
    }

    unsafe fn blit(h: HWND, win: (i32, i32, i32, i32), px: &[u32]) {
        let (w, ht) = (win.2 - win.0, win.3 - win.1);
        let screen = GetDC(null_mut());
        let mem = CreateCompatibleDC(screen);
        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -ht, biPlanes: 1, biBitCount: 32, biCompression: 0, biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0 };
        let mut bits: *mut std::ffi::c_void = null_mut();
        let dib = CreateDIBSection(mem, &bmi, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if dib.is_null() || bits.is_null() {
            log::line(format!("decompose board: no bitmap {w}x{ht}"));
            DeleteDC(mem);
            ReleaseDC(null_mut(), screen);
            return;
        }
        std::ptr::copy_nonoverlapping(px.as_ptr(), bits as *mut u32, px.len());
        let old = SelectObject(mem, dib);
        let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
        let at = POINT { x: win.0, y: win.1 };
        let size = SIZE { cx: w, cy: ht };
        let zero = POINT { x: 0, y: 0 };
        UpdateLayeredWindow(h, screen, &at, &size, mem, &zero, 0, &blend, ULW_ALPHA);
        SelectObject(mem, old);
        DeleteObject(dib);
        DeleteDC(mem);
        ReleaseDC(null_mut(), screen);
        SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER | SWP_NOMOVE | SWP_NOSIZE);
    }

    unsafe fn draw(h: HWND) {
        POSTED.store(false, Ordering::SeqCst);
        let board = BOARD.lock().ok().and_then(|b| b.clone());
        let Some(b) = board.filter(|b| !b.parts.is_empty() && PRESENT.load(Ordering::SeqCst)) else {
            ShowWindow(h, SW_HIDE);
            return;
        };
        let k = scale_at(((b.clip.left + b.clip.right) / 2.0) as i32, ((b.clip.top + b.clip.bottom) / 2.0) as i32);
        let mut guard = INPUT.lock().unwrap_or_else(|e| e.into_inner());
        let input = guard.get_or_insert_with(|| Input { hover: None, drag: None, right: false, last: None, glyphs: HashMap::new() });
        let (hover, drag) = (input.hover, input.drag.as_ref().map(|d| (d.id, d.now)));
        let cache = &mut input.glyphs;
        let mut label = |s: &str| -> Option<Glyphs> {
            let key = format!("{k}:{s}");
            let g = cache.entry(key).or_insert_with(|| glyphs(s, 12 * k)).clone();
            g.map(|(w, h, alpha)| Glyphs { w, h, alpha })
        };
        let (win, px) = render(&b, hover, drag, k, &mut label);
        drop(guard);
        blit(h, win, &px);
    }

    unsafe extern "system" fn mouse_hook(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
        if code < 0 || !PRESENT.load(Ordering::SeqCst) {
            return CallNextHookEx(null_mut(), code, w, l);
        }
        let info = &*(l as *const MSLLHOOKSTRUCT);
        let (x, y) = (info.pt.x as f64, info.pt.y as f64);
        let board = BOARD.lock().ok().and_then(|b| b.clone());
        let Some(b) = board.filter(|b| !b.parts.is_empty()) else {
            return CallNextHookEx(null_mut(), code, w, l);
        };
        let mut guard = INPUT.lock().unwrap_or_else(|e| e.into_inner());
        let input = guard.get_or_insert_with(|| Input { hover: None, drag: None, right: false, last: None, glyphs: HashMap::new() });
        let k = scale_at(info.pt.x, info.pt.y) as f64;
        let mut take = false;
        match w {
            M_MOVE => {
                if let Some(d) = input.drag.as_mut() {
                    d.now = drag_rect(d.from, d.grip, x - d.x, y - d.y, 6.0 * k);
                    d.moved = d.moved || (x - d.x).abs() + (y - d.y).abs() > 2.0;
                    post();
                } else {
                    let over = hit(&b, x, y, 6.0 * k).map(|h| h.0);
                    if over != input.hover {
                        input.hover = over;
                        send("hover", over.unwrap_or(0), None);
                        post();
                    }
                }
            }
            M_LDOWN => {
                if let Some((id, grip)) = hit(&b, x, y, 6.0 * k) {
                    take = true;
                    let now_ms = info.time;
                    let double = matches!(input.last, Some((last, t)) if last == id && now_ms.wrapping_sub(t) <= GetDoubleClickTime());
                    input.last = Some((id, now_ms));
                    if double {
                        input.drag = None;
                        send("dblclick", id, None);
                    } else {
                        if b.active != Some(id) {
                            send("select", id, None);
                        }
                        // the active part (or the one just clicked) can be dragged at once
                        let from = b.parts.iter().find(|p| p.id == id).map(|p| p.rect);
                        if let Some(from) = from {
                            input.drag = Some(Drag { id, grip, x, y, from, now: from, moved: false });
                        }
                    }
                }
            }
            M_LUP => {
                if let Some(d) = input.drag.take() {
                    take = true;
                    if d.moved {
                        send("edit", d.id, Some(d.now));
                    }
                    post();
                }
            }
            M_RDOWN => {
                if let Some((id, _)) = hit(&b, x, y, 6.0 * k) {
                    take = true;
                    input.right = true;
                    send("toggle", id, None);
                }
            }
            M_RUP => {
                if input.right {
                    input.right = false;
                    take = true;
                }
            }
            _ => {}
        }
        drop(guard);
        if take {
            1
        } else {
            CallNextHookEx(null_mut(), code, w, l)
        }
    }

    unsafe extern "system" fn proc(h: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        match msg {
            WM_APP_BOARD => {
                draw(h);
                0
            }
            WM_TIMER if w == PRESENCE_TIMER => {
                let now = crate::win::photoshop_present();
                if PRESENT.swap(now, Ordering::SeqCst) != now {
                    draw(h);
                }
                0
            }
            WM_MOUSEACTIVATE => MA_NOACTIVATE,
            WM_NCHITTEST => HTTRANSPARENT,
            _ => DefWindowProcW(h, msg, w, l),
        }
    }

    fn run() {
        unsafe {
            let inst = GetModuleHandleW(null());
            let class = wide("WavePlugDecomposeBoard");
            let wc = WNDCLASSW { style: 0, lpfnWndProc: Some(proc), cbClsExtra: 0, cbWndExtra: 0, hInstance: inst, hIcon: null_mut(), hCursor: null_mut(), hbrBackground: null_mut(), lpszMenuName: null(), lpszClassName: class.as_ptr() };
            RegisterClassW(&wc);
            let title = wide("WavePlug 画布拆层");
            let h = CreateWindowExW(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST, class.as_ptr(), title.as_ptr(), WS_POPUP, 0, 0, 1, 1, null_mut(), null_mut(), inst, null());
            if h.is_null() {
                log::line("decompose board: window not created");
                return;
            }
            HWND_SELF.store(h as isize, Ordering::SeqCst);
            PRESENT.store(crate::win::photoshop_present(), Ordering::SeqCst);
            SetTimer(h, PRESENCE_TIMER, 250, None);
            let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), inst, 0);
            if hook.is_null() {
                log::line("decompose board: no mouse hook");
            }
            log::line("decompose board: ready");
            draw(h);
            let mut m: MSG = std::mem::zeroed();
            while GetMessageW(&mut m, null_mut(), 0, 0) > 0 {
                DispatchMessageW(&m);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(left: f64, top: f64, right: f64, bottom: f64) -> ScreenRect {
        ScreenRect { left, top, right, bottom }
    }
    fn board() -> Board {
        Board {
            parts: vec![
                BoardPart { id: 1, rect: r(100.0, 100.0, 500.0, 500.0), label: "1 插画".into(), color: "#e6194b".into(), dim: false },
                BoardPart { id: 2, rect: r(200.0, 200.0, 260.0, 240.0), label: "2 印章".into(), color: "#0082c8".into(), dim: true },
            ],
            clip: r(0.0, 0.0, 800.0, 600.0),
            active: Some(1),
        }
    }

    #[test]
    fn the_smallest_part_under_the_pointer_wins_and_the_active_one_s_handles_first() {
        let b = board();
        assert_eq!(hit(&b, 210.0, 210.0, 6.0), Some((2, Grip::Move)));
        assert_eq!(hit(&b, 150.0, 150.0, 6.0), Some((1, Grip::Move)));
        assert_eq!(hit(&b, 103.0, 98.0, 6.0), Some((1, Grip::NW)));
        assert_eq!(hit(&b, 500.0, 300.0, 6.0), Some((1, Grip::E)));
        assert_eq!(hit(&b, 700.0, 50.0, 6.0), None);
        assert_eq!(hit(&b, 900.0, 300.0, 6.0), None, "outside the canvas view");
    }

    #[test]
    fn dragging_moves_one_edge_a_corner_or_all_and_keeps_a_minimum() {
        let f = r(100.0, 100.0, 200.0, 200.0);
        assert_eq!(drag_rect(f, Grip::Move, 10.0, -5.0, 6.0), r(110.0, 95.0, 210.0, 195.0));
        assert_eq!(drag_rect(f, Grip::E, 30.0, 99.0, 6.0), r(100.0, 100.0, 230.0, 200.0));
        assert_eq!(drag_rect(f, Grip::NW, -10.0, 20.0, 6.0), r(90.0, 120.0, 200.0, 200.0));
        assert_eq!(drag_rect(f, Grip::S, 0.0, -500.0, 6.0), r(100.0, 100.0, 200.0, 106.0));
    }

    #[test]
    fn the_box_and_its_tile_are_drawn_the_inside_stays_clear() {
        let b = board();
        let mut label = |_: &str| Some(Glyphs { w: 10, h: 8, alpha: vec![255; 80] });
        let (win, px) = render(&b, None, None, 1, &mut label);
        assert_eq!(win, (0, 0, 800, 600));
        let at = |x: usize, y: usize| px[y * 800 + x];
        assert!(at(99, 300) >> 24 > 0, "left edge");
        assert_eq!(at(300, 300) >> 24, 0, "inside");
        assert!(at(100, 90) >> 24 > 0, "tile above");
    }
}
