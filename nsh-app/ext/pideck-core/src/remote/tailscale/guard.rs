//! 前台子进程的宿主级清理。NSH 可直接退出进程，不能只靠静态变量内 Serve 的 Drop。

use std::process::Child;

const GUARD_ERROR: &str = "无法为 Tailscale Serve 启用退出清理，已取消连接。";

pub(super) fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(unix)]
pub(super) use unix::Guard;
#[cfg(windows)]
pub(crate) use windows::Guard;

#[cfg(windows)]
mod windows {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};

    #[repr(C)]
    #[derive(Default)]
    struct BasicLimits {
        process_time: i64,
        job_time: i64,
        flags: u32,
        min_working_set: usize,
        max_working_set: usize,
        active_process_limit: u32,
        affinity: usize,
        priority: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ExtendedLimits {
        basic: BasicLimits,
        io_counters: [u64; 6],
        memory_limits_and_peaks: [usize; 4],
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attrs: *mut c_void, name: *const u16) -> RawHandle;
        fn SetInformationJobObject(
            job: RawHandle,
            class: u32,
            info: *const c_void,
            size: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: RawHandle, process: RawHandle) -> i32;
    }

    fn job(child: &Child) -> Option<OwnedHandle> {
        const EXTENDED_LIMIT_INFORMATION: u32 = 9;
        const KILL_ON_JOB_CLOSE: u32 = 0x2000;
        // SAFETY: 匿名、不可继承的 Job；仅本进程持有句柄，宿主异常退出也由内核回收。
        let raw = unsafe { CreateJobObjectW(std::ptr::null_mut(), std::ptr::null()) };
        if raw.is_null() {
            return None;
        }
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut info = ExtendedLimits::default();
        info.basic.flags = KILL_ON_JOB_CLOSE;
        let size = size_of::<ExtendedLimits>() as u32;
        unsafe {
            if SetInformationJobObject(
                raw,
                EXTENDED_LIMIT_INFORMATION,
                (&raw const info).cast(),
                size,
            ) == 0
                || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
            {
                return None;
            }
        }
        Some(handle)
    }

    pub(crate) struct Guard {
        child: Child,
        _job: Option<OwnedHandle>,
    }

    impl Guard {
        pub(crate) fn attach(mut child: Child) -> Result<Self, String> {
            let job = job(&child);
            // 子进程可能在绑定前已退出，此时没有存活进程需要托管。
            if job.is_none() && !matches!(child.try_wait(), Ok(Some(_))) {
                stop(&mut child);
                return Err(GUARD_ERROR.into());
            }
            Ok(Self { child, _job: job })
        }

        pub(crate) fn exited(&mut self) -> Result<bool, String> {
            self.child
                .try_wait()
                .map(|s| s.is_some())
                .map_err(|_| GUARD_ERROR.into())
        }
    }

    impl Drop for Guard {
        fn drop(&mut self) {
            stop(&mut self.child);
        }
    }
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::sync::{Mutex, OnceLock};

    // 18443 是本机独占端口。保存 Child 而非裸 PID，避免已回收的 PID 被复用后误杀。
    static ACTIVE: Mutex<Option<Child>> = Mutex::new(None);
    static REGISTERED: OnceLock<bool> = OnceLock::new();

    unsafe extern "C" {
        fn atexit(callback: extern "C" fn()) -> i32;
    }

    extern "C" fn cleanup() {
        let mut slot = ACTIVE.lock().unwrap_or_else(|err| err.into_inner());
        if let Some(mut child) = slot.take() {
            stop(&mut child);
        }
    }

    pub(crate) struct Guard;

    impl Guard {
        pub(crate) fn attach(mut child: Child) -> Result<Self, String> {
            let mut slot = ACTIVE.lock().unwrap_or_else(|err| err.into_inner());
            // SAFETY: 无参数回调，生命周期覆盖整个模块；只登记一次，重复清理为空操作。
            if slot.is_some() || !REGISTERED.get_or_init(|| unsafe { atexit(cleanup) == 0 }) {
                stop(&mut child);
                return Err(GUARD_ERROR.into());
            }
            *slot = Some(child);
            Ok(Self)
        }

        pub(crate) fn exited(&mut self) -> Result<bool, String> {
            let mut slot = ACTIVE.lock().map_err(|_| GUARD_ERROR)?;
            slot.as_mut()
                .ok_or(GUARD_ERROR)?
                .try_wait()
                .map(|s| s.is_some())
                .map_err(|_| GUARD_ERROR.into())
        }
    }

    impl Drop for Guard {
        fn drop(&mut self) {
            cleanup();
        }
    }
}
