//! The overlay thread owns all native resources. Sessions hold only a counted lease.
use super::{OverlayPalette, geometry::Frame};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Row {
    pub(super) runtime_id: u64,
    pub(super) generation: u64,
    pub(super) pause_id: u64,
    pub(super) paused: bool,
    pub(super) status: &'static str,
    pub(super) hotkey: bool,
    pub(super) palette: OverlayPalette,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Target {
    pub(super) hwnd: isize,
    pub(super) pid: u32,
    pub(super) title: String,
    pub(super) point: Option<(f64, f64)>,
    pub(super) frame: Option<Frame>,
}

pub(super) struct Lease {
    #[cfg(windows)]
    native: bool,
}

pub(super) fn acquire() -> Result<Lease, String> {
    #[cfg(test)]
    return Ok(Lease {
        #[cfg(windows)]
        native: false,
    });
    #[cfg(all(not(test), not(windows)))]
    return Err("电脑操作悬浮栏仅支持 Windows".into());
    #[cfg(all(not(test), windows))]
    native::acquire()
}

#[cfg(windows)]
pub(super) use native::cloaked;

#[cfg(windows)]
mod native {
    use super::super::{disable_runtime, overlay_snapshot, overlay_state::pause_runtime};
    use super::{Frame, Lease, Row, Target};
    use std::cell::RefCell;
    use std::ptr::{null, null_mut};
    use std::sync::{Mutex, mpsc};
    use std::thread;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::{
        Foundation::{HINSTANCE, HWND, POINT, RECT},
        Graphics::{Dwm::*, Gdi::*},
        System::LibraryLoader::GetModuleHandleW,
        UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    };
    use windows_sys::w;

    struct Owner {
        users: usize,
        live: bool,
        epoch: u64,
    }

    static OWNER: Mutex<Owner> = Mutex::new(Owner {
        users: 0,
        live: false,
        epoch: 0,
    });
    const PERIOD: Duration = Duration::from_millis(60);

    pub(super) fn acquire() -> Result<Lease, String> {
        let mut owner = OWNER.lock().unwrap();
        if !owner.live {
            let (ready, result) = mpsc::sync_channel(0);
            thread::Builder::new()
                .name("cua-overlay".into())
                .spawn(move || match Windows::create() {
                    Ok(windows) => {
                        if ready.send(Ok(())).is_ok() {
                            windows.run();
                        }
                    }
                    Err(error) => {
                        let _ = ready.send(Err(error));
                    }
                })
                .map_err(|e| format!("无法启动电脑操作悬浮栏：{e}"))?;
            result.recv().map_err(|_| "电脑操作悬浮栏线程已退出")??;
            owner.live = true;
        }
        owner.users += 1;
        Ok(Lease { native: true })
    }

    impl Drop for Lease {
        fn drop(&mut self) {
            if self.native {
                // May run with a session locked. Never join or wait for a snapshot here.
                let mut owner = OWNER.lock().unwrap();
                owner.users -= 1;
                if owner.users == 0 {
                    owner.epoch = owner.epoch.wrapping_add(1);
                }
            }
        }
    }

    const CLASS: *const u16 = w!("PiDeck.Cua.Overlay");
    const BAR: usize = 0;
    const MARK: usize = 5; // 1..5 are the four frame strips.
    const STYLE: u32 = WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_TOOLWINDOW;
    const PASS_THROUGH: u32 = WS_EX_LAYERED | WS_EX_TRANSPARENT;

    struct Windows {
        instance: HINSTANCE,
        handles: [HWND; 6],
        shown: Option<Highlight>,
    }

    impl Drop for Windows {
        fn drop(&mut self) {
            // Also cleans up partially created sets before reporting startup failure.
            unsafe {
                for hwnd in self.handles {
                    if !hwnd.is_null() {
                        DestroyWindow(hwnd);
                    }
                }
                UnregisterClassW(CLASS, self.instance);
            }
        }
    }

    fn last_error() -> String {
        format!(
            "无法创建电脑操作悬浮栏：{}",
            std::io::Error::last_os_error()
        )
    }

    impl Windows {
        fn create() -> Result<Self, String> {
            // Only this dedicated thread changes DPI context. All geometry below is physical.
            unsafe {
                if SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
                    .is_null()
                {
                    return Err(last_error());
                }
                let instance = GetModuleHandleW(null());
                let class = WNDCLASSW {
                    hInstance: instance,
                    lpszClassName: CLASS,
                    lpfnWndProc: Some(window_proc),
                    hCursor: LoadCursorW(null_mut(), IDC_ARROW),
                    ..Default::default()
                };
                if instance.is_null() || RegisterClassW(&class) == 0 {
                    return Err(last_error());
                }
                let mut windows = Self {
                    instance,
                    handles: [null_mut(); 6],
                    shown: None,
                };
                for (i, hwnd) in windows.handles.iter_mut().enumerate() {
                    let extra = if i == BAR { 0 } else { PASS_THROUGH };
                    *hwnd = CreateWindowExW(
                        STYLE | extra,
                        CLASS,
                        w!("电脑操作"),
                        WS_POPUP,
                        0,
                        0,
                        1,
                        1,
                        null_mut(),
                        null_mut(),
                        instance,
                        null(),
                    );
                    if hwnd.is_null()
                        || (i != BAR && SetLayeredWindowAttributes(*hwnd, 0, 255, LWA_ALPHA) == 0)
                    {
                        return Err(last_error());
                    }
                }
                Ok(windows)
            }
        }

        fn run(mut self) {
            let mut epoch = 0;
            loop {
                let mut owner = OWNER.lock().unwrap();
                if owner.users == 0 {
                    // Serialize class teardown with startup. A concurrent acquire either
                    // reuses this thread or sees a completely unregistered class.
                    drop(self);
                    owner.live = false;
                    return;
                }
                let reset = epoch != owner.epoch;
                epoch = owner.epoch;
                drop(owner);
                if reset {
                    self.refresh(Some((Vec::new(), None)));
                }
                // A non-activating popup can miss mouse messages outside its client area.
                if VIEW.with_borrow(|v| v.drag.is_some()) {
                    unsafe {
                        let mut point = POINT::default();
                        let key = if GetSystemMetrics(SM_SWAPBUTTON) == 0 {
                            VK_LBUTTON
                        } else {
                            VK_RBUTTON
                        };
                        if GetAsyncKeyState(key as i32) < 0 && GetCursorPos(&mut point) != 0 {
                            drag_to(self.handles[BAR], point);
                        } else {
                            cancel_pointer(self.handles[BAR]);
                        }
                    }
                }
                let snapshot = overlay_snapshot();
                if OWNER.lock().unwrap().epoch != epoch {
                    continue;
                }
                self.refresh(snapshot);
                // A deadline rather than a low-priority WM_TIMER keeps validation running
                // even under sustained input. No HWND or thread ID crosses threads.
                let deadline = Instant::now() + PERIOD;
                let mut msg = MSG::default();
                while let Some(left) = deadline.checked_duration_since(Instant::now()) {
                    unsafe {
                        if PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                            DispatchMessageW(&msg);
                        } else {
                            MsgWaitForMultipleObjectsEx(
                                0,
                                null(),
                                left.as_millis() as u32 + 1,
                                QS_ALLINPUT,
                                MWMO_INPUTAVAILABLE,
                            );
                        }
                    }
                }
            }
        }

        fn refresh(&mut self, snapshot: Option<(Vec<Row>, Option<Target>)>) {
            let Some((rows, target)) = snapshot else {
                self.hide_highlight();
                return;
            };
            let next = target.as_ref().and_then(|target| {
                let palette = rows.iter().find(|r| r.status == "待批准")?.palette;
                highlight(target, palette.info, &self.handles)
            });
            let changed = next != self.shown;
            if changed {
                self.hide_highlight();
            }
            self.update_bar(rows);
            if changed && let Some(next) = next {
                self.show_highlight(next);
            }
        }

        fn hide_highlight(&mut self) {
            if self.shown.take().is_some() {
                for &hwnd in &self.handles[1..] {
                    unsafe {
                        ShowWindow(hwnd, SW_HIDE);
                    }
                }
            }
        }

        fn show_highlight(&mut self, next: Highlight) {
            // Position every strip while hidden. Never reveal the old rectangle on a
            // target change, or a partial frame when positioning fails.
            for (&hwnd, bounds) in self.handles[1..MARK].iter().zip(next.edges) {
                if !bounds.place(hwnd) {
                    return;
                }
            }
            if let Some(dot) = next.dot {
                let hwnd = self.handles[MARK];
                if !dot.bounds.place(hwnd) {
                    return;
                }
                unsafe {
                    let region = CreateEllipticRgn(
                        dot.left,
                        dot.top,
                        dot.left + dot.diameter,
                        dot.top + dot.diameter,
                    );
                    if region.is_null() {
                        return;
                    }
                    if SetWindowRgn(hwnd, region, 0) == 0 {
                        DeleteObject(region);
                        return;
                    } // The window now owns the region.
                }
            }
            VIEW.with_borrow_mut(|view| view.color = next.color);
            let end = if next.dot.is_some() { MARK + 1 } else { MARK };
            for &hwnd in &self.handles[1..end] {
                show(hwnd);
            }
            self.shown = Some(next);
            if VIEW.with_borrow(|v| v.bar.is_some()) {
                unsafe {
                    SetWindowPos(
                        self.handles[BAR],
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                    );
                }
            }
        }

        fn update_bar(&mut self, rows: Vec<Row>) {
            let bar = self.handles[BAR];
            if rows.is_empty() {
                if VIEW.with_borrow(|v| v.bar.is_some()) {
                    cancel_pointer(bar);
                    unsafe {
                        ShowWindow(bar, SW_HIDE);
                    }
                }
                VIEW.with_borrow_mut(|v| *v = View::default());
                return;
            }
            let (previous, manual) = VIEW.with_borrow(|v| (v.bar, v.manual));
            let origin = previous
                .filter(|_| manual)
                .map(|b| POINT { x: b.x, y: b.y });
            let Some(work) = work_area(origin.unwrap_or_default()) else {
                return;
            };
            let dpi = unsafe { GetDpiForWindow(bar) };
            if dpi == 0 {
                return;
            }
            let layout = Layout { dpi };
            let height = layout
                .px(ROW * rows.len().min(PAGE) as i32 + if rows.len() > PAGE { ROW } else { 0 });
            let width = layout.px(WIDTH);
            let bounds = Bounds {
                x: origin.map_or(work.left + (work.right - work.left - width) / 2, |p| p.x),
                y: origin.map_or(work.top + layout.px(12), |p| p.y),
                width,
                height,
            }
            .within(work);
            let moved = previous != Some(bounds);
            if moved && !bounds.place(bar) {
                return;
            }
            let changed = VIEW.with_borrow_mut(|view| {
                view.bar = Some(bounds);
                if view.rows == rows && view.layout == layout {
                    return false;
                }
                view.page = view.page.min((rows.len() - 1) / PAGE);
                view.layout = layout;
                view.rows = rows;
                true
            });
            if moved || changed {
                show(bar);
            }
        }
    }

    fn work_area(point: POINT) -> Option<RECT> {
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        unsafe {
            let monitor = MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST);
            (GetMonitorInfoW(monitor, &mut info) != 0).then_some(info.rcWork)
        }
    }

    fn show(hwnd: HWND) {
        unsafe {
            InvalidateRect(hwnd, null(), 0);
            if IsWindowVisible(hwnd) == 0 {
                ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
            UpdateWindow(hwnd);
        }
    }

    #[derive(Clone, Copy, PartialEq)]
    struct Bounds {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    }

    impl Bounds {
        fn within(self, work: RECT) -> Self {
            let right = work.right - self.width;
            Self {
                // Keep Stop reachable even on a work area narrower than the bar.
                x: self.x.clamp(work.left.min(right), right),
                y: self
                    .y
                    .clamp(work.top, (work.bottom - self.height).max(work.top)),
                ..self
            }
        }

        fn place(self, hwnd: HWND) -> bool {
            unsafe {
                SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    self.x,
                    self.y,
                    self.width,
                    self.height,
                    SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                ) != 0
            }
        }
    }

    #[derive(Clone, Copy, PartialEq)]
    struct Marker {
        bounds: Bounds,
        left: i32,
        top: i32,
        diameter: i32,
    }

    #[derive(PartialEq)]
    struct Highlight {
        edges: [Bounds; 4],
        dot: Option<Marker>,
        color: u32,
    }

    pub(in crate::chat::cua) fn cloaked(hwnd: HWND) -> Option<bool> {
        let mut flags = 0u32;
        let hr = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED as u32,
                (&raw mut flags).cast(),
                size_of::<u32>() as u32,
            )
        };
        (hr >= 0).then_some(flags != 0)
    }

    // Conservative: suppress the entire frame if any other visible top-level window
    // above the target intersects it. Bound the walk in case the Z order is changing.
    fn uncovered(target: HWND, frame: &Frame, ours: &[HWND]) -> bool {
        unsafe {
            let mut hwnd = GetTopWindow(null_mut());
            for _ in 0..1024 {
                if hwnd.is_null() {
                    return false;
                }
                if hwnd == target {
                    return true;
                }
                if !ours.contains(&hwnd) && IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0 {
                    let mut rect = RECT::default();
                    if GetWindowRect(hwnd, &mut rect) == 0 {
                        return false;
                    }
                    if rect.left < frame.right
                        && rect.right > frame.left
                        && rect.top < frame.bottom
                        && rect.bottom > frame.top
                        && cloaked(hwnd) != Some(true)
                    {
                        return false;
                    }
                }
                hwnd = GetWindow(hwnd, GW_HWNDNEXT);
            }
        }
        false
    }

    fn highlight(target: &Target, color: u32, ours: &[HWND]) -> Option<Highlight> {
        let hwnd = target.hwnd as HWND;
        let mut pid = 0;
        let mut title = [0u16; 512];
        unsafe {
            if IsWindow(hwnd) == 0
                || GetWindowThreadProcessId(hwnd, &mut pid) == 0
                || pid != target.pid
                || IsWindowVisible(hwnd) == 0
                || IsIconic(hwnd) != 0
                || cloaked(hwnd)?
            {
                return None;
            }
            let n = GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32) as usize;
            // The driver also truncates at 511. Never accept a matching prefix.
            if n == 0
                || n >= title.len() - 1
                || !title[..n].iter().copied().eq(target.title.encode_utf16())
            {
                return None;
            }
        }
        let frame = Frame::native(hwnd)?;
        if target.frame.is_some_and(|expected| expected != frame) {
            return None;
        }
        let dpi = frame.dpi;
        let width = frame.right.checked_sub(frame.left)?;
        let height = frame.bottom.checked_sub(frame.top)?;
        let layout = Layout { dpi };
        let t = layout.px(3);
        if width <= t * 2 || height <= t * 2 || !uncovered(hwnd, &frame, ours) {
            return None;
        }
        let horizontal = Bounds {
            x: frame.left,
            y: frame.top,
            width,
            height: t,
        };
        let vertical = Bounds {
            x: frame.left,
            y: frame.top + t,
            width: t,
            height: height - 2 * t,
        };
        let dot = target.point.and_then(|(x, y)| {
            let (x, y) = frame.point(x, y)?;
            // Clip the popup at the frame, never shift the actual click center inward.
            let r = layout.px(6);
            let left = x.checked_sub(r)?;
            let top = y.checked_sub(r)?;
            let bx = left.max(frame.left);
            let by = top.max(frame.top);
            Some(Marker {
                bounds: Bounds {
                    x: bx,
                    y: by,
                    width: x.checked_add(r)?.min(frame.right) - bx,
                    height: y.checked_add(r)?.min(frame.bottom) - by,
                },
                left: left - bx,
                top: top - by,
                diameter: 2 * r,
            })
        });
        Some(Highlight {
            color,
            dot,
            edges: [
                horizontal,
                Bounds {
                    y: frame.bottom - t,
                    ..horizontal
                },
                vertical,
                Bounds {
                    x: frame.right - t,
                    ..vertical
                },
            ],
        })
    }

    const WIDTH: i32 = 428;
    const ROW: i32 = 40;
    const PAGE: usize = 8;

    #[derive(Clone, Copy, Default, PartialEq)]
    struct Layout {
        dpi: u32,
    }

    impl Layout {
        fn px(self, value: i32) -> i32 {
            (value * self.dpi as i32 + 48) / 96
        }

        fn rect(self, row: usize, left: i32, right: i32, inset: i32) -> RECT {
            let y = row as i32 * ROW;
            RECT {
                left: self.px(left),
                right: self.px(right),
                top: self.px(y + inset),
                bottom: self.px(y + ROW - inset),
            }
        }

        fn pause(self, row: usize) -> RECT {
            self.rect(row, WIDTH - 128, WIDTH - 72, 6)
        }

        fn stop(self, row: usize) -> RECT {
            self.rect(row, WIDTH - 64, WIDTH - 8, 6)
        }
    }

    #[derive(Clone, Copy, PartialEq)]
    enum Action {
        Stop(u64, u64),
        Pause(u64, u64, bool),
        Next,
    }

    #[derive(Default)]
    struct View {
        rows: Vec<Row>,
        page: usize,
        layout: Layout,
        bar: Option<Bounds>,
        manual: bool,
        drag: Option<POINT>,
        pressed: Option<Action>,
        color: u32,
    }

    thread_local! { static VIEW: RefCell<View> = RefCell::default(); }

    impl View {
        fn visible(&self) -> impl Iterator<Item = &Row> {
            self.rows.iter().skip(self.page * PAGE).take(PAGE)
        }

        fn draggable(&self, p: POINT) -> bool {
            p.x >= 0
                && p.x < self.layout.pause(0).left
                && p.y >= 0
                && p.y < self.layout.px(self.rows.len().min(PAGE) as i32 * ROW)
        }

        fn hit(&self, lparam: isize) -> Option<Action> {
            let POINT { x, y } = client_point(lparam);
            let inside = |r: RECT| x >= r.left && x < r.right && y >= r.top && y < r.bottom;
            for (i, row) in self.visible().enumerate() {
                if inside(self.layout.pause(i)) {
                    return Some(Action::Pause(row.runtime_id, row.pause_id, !row.paused));
                }
                if inside(self.layout.stop(i)) {
                    return Some(Action::Stop(row.runtime_id, row.generation));
                }
            }
            (self.rows.len() > PAGE && inside(self.layout.rect(PAGE, 0, WIDTH, 0)))
                .then_some(Action::Next)
        }

        fn paint(&self, dc: HDC, client: RECT) {
            let Some(first) = self.rows.first() else {
                return;
            };
            let l = self.layout;
            fill(dc, client, first.palette.paper);
            unsafe {
                let font = CreateFontW(
                    -l.px(13),
                    0,
                    0,
                    0,
                    FW_MEDIUM as i32,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET as u32,
                    0,
                    0,
                    ANTIALIASED_QUALITY as u32,
                    0,
                    w!("Microsoft YaHei UI"),
                );
                let old = SelectObject(dc, font);
                SetBkMode(dc, TRANSPARENT as i32);
                for (i, row) in self.visible().enumerate() {
                    let p = row.palette;
                    let rect = l.rect(i, 0, WIDTH, 0);
                    fill(dc, rect, p.paper);
                    fill(
                        dc,
                        RECT {
                            bottom: rect.top + 1,
                            ..rect
                        },
                        p.line,
                    );
                    let color = if row.status == "执行中" {
                        p.running
                    } else {
                        p.info
                    };
                    fill(dc, l.rect(i, 8, 12, 12), color);
                    text(
                        dc,
                        l.rect(i, 20, 112, 0),
                        p.ink,
                        &format!("会话 #{}", row.runtime_id),
                    );
                    text(dc, l.rect(i, 112, 168, 0), p.ink, row.status);
                    let (hint, ink) = if row.hotkey {
                        ("Ctrl+Alt+Shift+F10", p.ink)
                    } else {
                        ("快捷键不可用", p.danger)
                    };
                    text(dc, l.rect(i, 168, WIDTH - 132, 0), ink, hint);
                    let pause = l.pause(i);
                    fill(dc, pause, p.line);
                    text(dc, pause, p.ink, if row.paused { "继续" } else { "暂停" });
                    let stop = l.stop(i);
                    fill(dc, stop, p.danger);
                    text(dc, stop, p.paper, "停止");
                }
                if self.rows.len() > PAGE {
                    text(
                        dc,
                        l.rect(PAGE, 0, WIDTH, 0),
                        first.palette.info,
                        &format!(
                            "下一页  {}/{}",
                            self.page + 1,
                            self.rows.len().div_ceil(PAGE)
                        ),
                    );
                }
                SetDCBrushColor(dc, first.palette.line);
                FrameRect(dc, &client, GetStockObject(DC_BRUSH));
                if !font.is_null() {
                    SelectObject(dc, old);
                    DeleteObject(font);
                }
            }
        }
    }

    fn fill(dc: HDC, rect: RECT, color: u32) {
        unsafe {
            SetDCBrushColor(dc, color);
            FillRect(dc, &rect, GetStockObject(DC_BRUSH));
        }
    }

    fn text(dc: HDC, mut rect: RECT, color: u32, value: &str) {
        let wide: Vec<_> = value.encode_utf16().collect();
        unsafe {
            SetTextColor(dc, color);
            DrawTextW(
                dc,
                wide.as_ptr(),
                wide.len() as i32,
                &mut rect,
                DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX | DT_END_ELLIPSIS,
            );
        }
    }

    fn client_point(l: isize) -> POINT {
        POINT {
            x: l as i16 as i32,
            y: (l >> 16) as i16 as i32,
        }
    }

    fn cancel_pointer(hwnd: HWND) {
        VIEW.with_borrow_mut(|v| {
            v.drag = None;
            v.pressed = None;
        });
        unsafe {
            if GetCapture() == hwnd {
                ReleaseCapture();
            }
        }
    }

    fn drag_to(hwnd: HWND, point: POINT) {
        let Some((bar, offset)) = VIEW.with_borrow(|v| v.bar.zip(v.drag)) else {
            return;
        };
        let Some(work) = work_area(point) else {
            return;
        };
        let next = Bounds {
            x: point.x - offset.x,
            y: point.y - offset.y,
            ..bar
        }
        .within(work);
        // SetWindowPos can synchronously re-enter window_proc. Never hold VIEW across it.
        if next != bar && next.place(hwnd) {
            VIEW.with_borrow_mut(|v| {
                v.bar = Some(next);
                v.manual = true;
            });
        }
    }

    unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, w: usize, l: isize) -> isize {
        let transparent =
            unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TRANSPARENT != 0 };
        match msg {
            WM_MOUSEACTIVATE => MA_NOACTIVATE as isize,
            WM_NCHITTEST if transparent => HTTRANSPARENT as isize,
            WM_CLOSE => 0, // Only the lease owner destroys these popups.
            WM_ERASEBKGND => 1,
            WM_PAINT => unsafe {
                let mut paint = PAINTSTRUCT::default();
                let dc = BeginPaint(hwnd, &mut paint);
                if !dc.is_null() {
                    let mut client = RECT::default();
                    GetClientRect(hwnd, &mut client);
                    VIEW.with_borrow(|v| {
                        if transparent {
                            fill(dc, client, v.color);
                        } else {
                            v.paint(dc, client);
                        }
                    });
                }
                EndPaint(hwnd, &paint);
                0
            },
            WM_SETCURSOR if !transparent && l as u16 == HTCLIENT as u16 => unsafe {
                let mut p = POINT::default();
                if GetCursorPos(&mut p) != 0
                    && ScreenToClient(hwnd, &mut p) != 0
                    && VIEW.with_borrow(|v| v.draggable(p))
                {
                    SetCursor(LoadCursorW(null_mut(), IDC_SIZEALL));
                    return 1;
                }
                DefWindowProcW(hwnd, msg, w, l)
            },
            WM_CANCELMODE | WM_CAPTURECHANGED if !transparent => {
                cancel_pointer(hwnd);
                0
            }
            WM_LBUTTONDOWN if !transparent => {
                let p = client_point(l);
                let dragging = VIEW.with_borrow_mut(|v| {
                    v.pressed = v.hit(l);
                    v.drag = v.draggable(p).then_some(p);
                    v.drag.is_some()
                });
                if dragging {
                    unsafe {
                        SetCapture(hwnd);
                    }
                }
                0
            }
            WM_MOUSEMOVE if !transparent && VIEW.with_borrow(|v| v.drag.is_some()) => {
                let mut point = client_point(l);
                if w & 1 == 0 || unsafe { ClientToScreen(hwnd, &mut point) } == 0 {
                    cancel_pointer(hwnd);
                } else {
                    drag_to(hwnd, point);
                }
                0
            }
            WM_LBUTTONUP if !transparent => {
                let clicked = VIEW.with_borrow(|v| v.pressed.filter(|a| Some(*a) == v.hit(l)));
                cancel_pointer(hwnd);
                match clicked {
                    Some(Action::Pause(id, key, pause)) => {
                        let _ = thread::Builder::new()
                            .name("cua-pause".into())
                            .spawn(move || pause_runtime(id, key, pause));
                    }
                    Some(Action::Stop(id, generation)) => {
                        let _ = thread::Builder::new()
                            .name("cua-stop".into())
                            .spawn(move || {
                                disable_runtime(id, generation);
                            });
                    }
                    Some(Action::Next) => {
                        VIEW.with_borrow_mut(|v| {
                            v.page = (v.page + 1) % v.rows.len().div_ceil(PAGE)
                        });
                        show(hwnd);
                    }
                    None => {}
                }
                0
            }
            _ => unsafe { DefWindowProcW(hwnd, msg, w, l) },
        }
    }

    #[test]
    fn bar_stays_in_work_area() {
        let work = RECT {
            left: -1600,
            top: -120,
            right: 0,
            bottom: 900,
        };
        let bar = Bounds {
            x: -1800,
            y: -180,
            width: 535,
            height: 50,
        };
        let top = bar.within(work);
        assert_eq!((top.x, top.y), (-1600, -120));
        let bottom = Bounds {
            x: -20,
            y: 890,
            ..bar
        }
        .within(work);
        assert_eq!((bottom.x, bottom.y), (-535, 850));
        assert_eq!(
            Bounds {
                height: 100,
                ..bottom
            }
            .within(work)
            .y,
            800
        );
    }

    #[cfg(test)]
    #[test]
    #[ignore = "requires an isolated Windows desktop"]
    fn native_smoke() {
        // Ordinary tests never start the real owner. Exercise the actual popup class,
        // paint path and fail-closed snapshot behavior with a synthetic window here.
        let mut windows = Windows::create().unwrap();
        let row = Row {
            runtime_id: 42,
            generation: 7,
            pause_id: 7,
            paused: false,
            status: "待批准",
            hotkey: true,
            palette: super::OverlayPalette::default(),
        };
        unsafe {
            let target = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                w!("STATIC"),
                w!("悬浮栏测试"),
                WS_POPUP,
                80,
                160,
                480,
                320,
                null_mut(),
                null_mut(),
                windows.instance,
                null(),
            );
            assert!(!target.is_null());
            ShowWindow(target, SW_SHOWNOACTIVATE);
            let focus = GetForegroundWindow();
            let mut identity = Target {
                hwnd: target as isize,
                pid: std::process::id(),
                title: "悬浮栏测试".into(),
                point: Some((64.0, 48.0)),
                frame: Some(Frame::native(target).unwrap()),
            };
            windows.refresh(Some((vec![row], Some(identity.clone()))));
            assert!(windows.handles.iter().all(|&h| IsWindowVisible(h) != 0));
            assert_eq!(focus, GetForegroundWindow());
            let frame = windows.shown.as_ref().unwrap();
            let dot = frame.dot.unwrap();
            let scale = f64::from(GetDpiForWindow(target).max(96)) / 96.0;
            assert_eq!(
                dot.bounds.x + dot.diameter / 2,
                frame.edges[0].x + (64.0 * scale).round() as i32
            );
            assert_eq!(
                dot.bounds.y + dot.diameter / 2,
                frame.edges[0].y + (48.0 * scale).round() as i32
            );
            let bar = windows.handles[BAR];
            assert_eq!(
                SendMessageW(bar, WM_MOUSEACTIVATE, 0, 0),
                MA_NOACTIVATE as isize
            );
            assert_eq!(
                SendMessageW(windows.handles[MARK], WM_NCHITTEST, 0, 0),
                HTTRANSPARENT as isize
            );
            let pause = VIEW.with_borrow(|v| v.layout.pause(0));
            let center =
                ((pause.bottom + pause.top) / 2 << 16 | (pause.left + pause.right) / 2) as isize;
            assert!(VIEW.with_borrow(|v| v.hit(center) == Some(Action::Pause(42, 7, true))));
            let rect = || {
                let mut r = RECT::default();
                assert_ne!(GetWindowRect(bar, &mut r), 0);
                (r.left, r.top)
            };
            let start = rect();
            let grip = (12 << 16) | 24;
            SendMessageW(bar, WM_LBUTTONDOWN, 1, grip);
            assert_eq!(GetCapture(), bar);
            SendMessageW(bar, WM_MOUSEMOVE, 1, (48 << 16) | 40);
            assert_eq!(rect(), (start.0 + 16, start.1 + 36));
            // Releasing over a button must not click it.
            assert!(VIEW.with_borrow(|v| v.pressed.is_none()));
            SendMessageW(bar, WM_LBUTTONUP, 0, center);
            assert_ne!(GetCapture(), bar);
            assert_eq!(focus, GetForegroundWindow());
            SendMessageW(bar, WM_LBUTTONDOWN, 1, grip);
            SendMessageW(bar, WM_CANCELMODE, 0, 0);
            SendMessageW(bar, WM_MOUSEMOVE, 1, center);
            assert_eq!(rect(), (start.0 + 16, start.1 + 36));
            let paused = Row {
                paused: true,
                pause_id: 9,
                status: "已暂停",
                ..row
            };
            windows.refresh(Some((vec![paused], None)));
            assert_eq!(rect(), (start.0 + 16, start.1 + 36));
            assert!(VIEW.with_borrow(|v| v.hit(center) == Some(Action::Pause(42, 9, false))));
            assert!(windows.shown.is_none());
            let stop = VIEW.with_borrow(|v| v.layout.stop(0));
            let pos = ((stop.top + 1) << 16 | (stop.left + 1)) as isize;
            SendMessageW(bar, WM_LBUTTONDOWN, 1, pos);
            assert!(
                VIEW.with_borrow(|v| v.pressed == Some(Action::Stop(42, 7)) && v.drag.is_none())
            );
            let reopened = Row {
                generation: 8,
                ..row
            };
            windows.refresh(Some((vec![reopened], Some(identity.clone()))));
            assert!(VIEW.with_borrow(|v| v.pressed != v.hit(pos)));
            SendMessageW(bar, WM_LBUTTONUP, 0, pos);
            windows.refresh(None);
            assert_ne!(IsWindowVisible(bar), 0);
            assert!(
                windows.handles[1..]
                    .iter()
                    .all(|&h| IsWindowVisible(h) == 0)
            );
            assert_ne!(
                SetWindowPos(
                    target,
                    null_mut(),
                    -40,
                    160,
                    480,
                    320,
                    SWP_NOACTIVATE | SWP_NOZORDER
                ),
                0
            );
            windows.refresh(Some((vec![row], Some(identity.clone()))));
            assert!(windows.shown.is_none());
            identity.frame = Frame::native(target);
            windows.refresh(Some((vec![row], Some(identity.clone()))));
            let dot = windows.shown.as_ref().unwrap().dot.unwrap();
            assert_eq!(
                dot.bounds.x + dot.diameter / 2,
                -40 + (64.0 * scale).round() as i32
            );
            identity.title.push('!');
            windows.refresh(Some((vec![row], Some(identity))));
            assert!(windows.shown.is_none());
            windows.refresh(Some((vec![row; PAGE + 1], None)));
            VIEW.with_borrow(|v| {
                let footer = (v.layout.px(ROW * PAGE as i32 + 10) << 16 | 24) as isize;
                assert!(!v.draggable(client_point(footer)));
                assert!(v.hit(footer) == Some(Action::Next));
            });
            windows.refresh(Some((vec![], None)));
            windows.refresh(Some((vec![row], None)));
            assert_eq!(rect(), start);
            DestroyWindow(target);
        }
        drop(windows);
        let a = acquire().unwrap();
        let b = acquire().unwrap();
        drop((a, b));
        drop(acquire().unwrap());
        let deadline = Instant::now() + Duration::from_secs(2);
        while OWNER.lock().unwrap().live {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(10));
        }
    }
}
