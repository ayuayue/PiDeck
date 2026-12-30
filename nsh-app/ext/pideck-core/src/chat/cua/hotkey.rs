//! A thread hotkey belongs to the thread that registered it, not to any one session.
use std::sync::Mutex;

struct State {
    users: usize,
    owner: Option<u32>,
}

const IDLE: State = State {
    users: 0,
    owner: None,
};

pub(super) struct Lease(&'static Mutex<State>);

impl Lease {
    pub(super) fn acquire() -> Result<Self, String> {
        static SHARED: Mutex<State> = Mutex::new(IDLE);
        Self::acquire_in(&SHARED, || platform::start(&SHARED))
    }

    fn acquire_in(
        shared: &'static Mutex<State>,
        start: impl FnOnce() -> Result<u32, String>,
    ) -> Result<Self, String> {
        let mut state = shared.lock().unwrap();
        if state.owner.is_none() {
            state.owner = Some(start()?);
        }
        state.users += 1;
        Ok(Self(shared))
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut state = self.0.lock().unwrap();
        state.users -= 1;
        if state.users == 0 {
            // Drop can run inside emergency_stop or with a session locked. Never join here.
            platform::wake(state.owner.unwrap());
        }
    }
}

// A wake is only a request to recheck. Reacquisition either keeps the live owner or
// waits for UnregisterHotKey under this same lock; it never races a retiring thread.
#[cfg(any(windows, test))]
fn dispatch(
    shared: &Mutex<State>,
    pressed: bool,
    unregister: impl FnOnce(),
    stop: impl FnOnce(),
) -> bool {
    let mut state = shared.lock().unwrap();
    if state.users == 0 {
        unregister();
        state.owner = None;
        return false;
    }
    drop(state);
    if pressed {
        stop();
    }
    true
}

#[cfg(all(windows, not(test)))]
mod platform {
    use super::{State, dispatch};
    use std::ptr::null_mut;
    use std::sync::{Mutex, mpsc};
    type Hwnd = *mut std::ffi::c_void;
    #[repr(C)]
    struct Msg {
        hwnd: Hwnd,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        point: [i32; 2],
        private: u32,
    }
    impl Default for Msg {
        fn default() -> Self {
            Self {
                hwnd: std::ptr::null_mut(),
                message: 0,
                w_param: 0,
                l_param: 0,
                time: 0,
                point: [0; 2],
                private: 0,
            }
        }
    }
    const WM_HOTKEY: u32 = 0x0312;
    const WM_NULL: u32 = 0;
    const PM_NOREMOVE: u32 = 0;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn RegisterHotKey(hwnd: Hwnd, id: i32, modifiers: u32, vk: u32) -> i32;
        fn UnregisterHotKey(hwnd: Hwnd, id: i32) -> i32;
        fn GetMessageW(msg: *mut Msg, hwnd: Hwnd, min: u32, max: u32) -> i32;
        fn PeekMessageW(msg: *mut Msg, hwnd: Hwnd, min: u32, max: u32, remove: u32) -> i32;
        fn PostThreadMessageW(thread: u32, message: u32, w: usize, l: isize) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentThreadId() -> u32;
    }

    const ID: i32 = 1;
    const MOD_ALT: u32 = 0x0001;
    const MOD_CONTROL: u32 = 0x0002;
    const MOD_SHIFT: u32 = 0x0004;
    const MOD_NOREPEAT: u32 = 0x4000;
    const VK_F10: u32 = 0x79;

    pub(super) fn start(shared: &'static Mutex<State>) -> Result<u32, String> {
        let (ready, result) = mpsc::sync_channel(0);
        std::thread::Builder::new()
            .name("cua-hotkey".into())
            .spawn(move || {
                let mut msg = Msg::default();
                let modifiers = MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT;
                // SAFETY: create our own message queue before publishing its thread ID.
                unsafe { PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE) };
                if unsafe { RegisterHotKey(null_mut(), ID, modifiers, VK_F10) } == 0 {
                    let error = std::io::Error::last_os_error();
                    let _ = ready.send(Err(format!(
                        "无法注册紧急停止快捷键 Ctrl+Alt+Shift+F10：{error}"
                    )));
                    return;
                }
                // SAFETY: registration and cleanup both run on this thread with no HWND.
                let unregister = || unsafe {
                    UnregisterHotKey(null_mut(), ID);
                };
                if ready.send(Ok(unsafe { GetCurrentThreadId() })).is_err() {
                    unregister();
                    return;
                }
                loop {
                    // SAFETY: msg is writable, with no window or message range filter.
                    let received = unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) };
                    // Fail closed if the message loop itself breaks. WM_QUIT alone
                    // must not silently disarm sessions that still have leases.
                    let pressed =
                        received > 0 && msg.message == WM_HOTKEY && msg.w_param == ID as usize;
                    if !dispatch(
                        shared,
                        pressed || received < 0,
                        unregister,
                        super::super::emergency_stop,
                    ) {
                        break;
                    }
                }
            })
            .map_err(|e| format!("无法启动紧急停止快捷键线程：{e}"))?;
        result.recv().map_err(|_| "紧急停止快捷键线程已退出")?
    }

    pub(super) fn wake(owner: u32) {
        // SAFETY: no pointer payload. A full queue also causes the owner to recheck users.
        unsafe { PostThreadMessageW(owner, WM_NULL, 0, 0) };
    }
}

#[cfg(any(not(windows), test))]
mod platform {
    use super::{Mutex, State};

    pub(super) fn start(_: &'static Mutex<State>) -> Result<u32, String> {
        #[cfg(test)]
        return Ok(1); // Tests drive dispatch directly, never the desktop message queue.
        #[cfg(not(test))]
        Err("紧急停止快捷键仅支持 Windows".into())
    }

    pub(super) fn wake(_: u32) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_registration_is_visible_and_retryable() {
        static STATE: Mutex<State> = Mutex::new(IDLE);
        let failed = Lease::acquire_in(&STATE, || Err("occupied".into()));
        assert_eq!(failed.err().as_deref(), Some("occupied"));
        let lease = Lease::acquire_in(&STATE, || Ok(42)).unwrap();
        assert_eq!(STATE.lock().unwrap().owner, Some(42));
        std::thread::spawn(move || drop(lease)).join().unwrap();
        assert!(!dispatch(&STATE, false, || {}, || panic!()));
    }

    #[test]
    fn stop_can_drop_all_leases_and_a_stale_wake_cannot_retire_a_new_user() {
        static STATE: Mutex<State> = Mutex::new(IDLE);
        let first = Lease::acquire_in(&STATE, || Ok(1)).unwrap();
        let share = || Lease::acquire_in(&STATE, || panic!("duplicate registration")).unwrap();
        let second = share();
        drop(first);
        assert!(dispatch(&STATE, false, || panic!(), || panic!()));
        let third = share();
        assert!(dispatch(
            &STATE,
            true,
            || panic!(),
            || {
                assert!(STATE.try_lock().is_ok(), "stop must run outside the lock");
                drop((second, third));
            }
        ));
        assert_eq!(STATE.lock().unwrap().users, 0);
        let next = share();
        assert!(dispatch(&STATE, false, || panic!(), || panic!()));
        drop(next);
        let mut unregistered = false;
        assert!(!dispatch(
            &STATE,
            true,
            || {
                assert!(
                    STATE.try_lock().is_err(),
                    "acquire must wait for unregister"
                );
                unregistered = true;
            },
            || panic!()
        ));
        assert!(unregistered);
        let renewed = Lease::acquire_in(&STATE, || Ok(2)).unwrap();
        assert_eq!(STATE.lock().unwrap().owner, Some(2));
        drop(renewed);
    }
}
