//! Local Windows metadata for the settings picker and driver window checks.
use serde_json::Value;

pub(super) fn available(pid: &Value, window: &Value) -> bool {
    #[cfg(all(windows, target_arch = "x86_64", not(test)))]
    {
        let Some(pid) = pid.as_u64().and_then(|v| u32::try_from(v).ok()) else {
            return false;
        };
        window["window"]
            .as_u64()
            .is_some_and(|id| native::available(pid, id))
    }
    #[cfg(any(test, not(all(windows, target_arch = "x86_64"))))]
    {
        // Protocol fixtures use synthetic handles, never the user's desktop.
        let _ = pid;
        window["disabled"] != true
    }
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub fn computer_apps() -> Result<Vec<String>, String> {
    Err("仅 Windows x64 支持选择运行中应用".into())
}

#[cfg(all(windows, target_arch = "x86_64"))]
pub use native::computer_apps;

#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) fn minimized(id: u64) -> bool {
    unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsIconic(id as _) != 0 }
}

#[cfg(all(windows, target_arch = "x86_64"))]
mod native {
    use super::super::{overlay::cloaked, policy::executable};
    use std::collections::BTreeSet;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HWND, LPARAM},
        System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
        },
        UI::WindowsAndMessaging::{
            EnumWindows, GWL_EXSTYLE, GWL_STYLE, GetClassNameW, GetWindowLongW,
            GetWindowThreadProcessId, IsWindowVisible, WS_DISABLED, WS_EX_TOOLWINDOW,
        },
    };

    // v3 lists input indicators and the disabled owner behind a modal as ordinary windows.
    pub(super) fn available(pid: u32, id: u64) -> bool {
        let hwnd = id as HWND;
        let mut owner = 0;
        let mut class = [0u16; 256];
        unsafe {
            if GetWindowThreadProcessId(hwnd, &mut owner) == 0 || owner != pid {
                return false;
            }
            let len = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32);
            if len <= 0 || GetWindowLongW(hwnd, GWL_STYLE) as u32 & WS_DISABLED != 0 {
                return false;
            }
            !matches!(
                String::from_utf16_lossy(&class[..len as usize]).as_str(),
                "UAC_InputIndicatorOverlayWnd" | "UAC Input Indicator"
            )
        }
    }

    unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> i32 {
        let mut pid = 0;
        // EnumWindows invokes this synchronously with the set borrowed by computer_apps.
        unsafe {
            if IsWindowVisible(hwnd) != 0
                && GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW == 0
                && GetWindowThreadProcessId(hwnd, &mut pid) != 0
                && pid != 0
                && pid != std::process::id()
                && cloaked(hwnd) == Some(false)
            {
                (*(data as *mut BTreeSet<u32>)).insert(pid);
            }
        }
        1
    }

    fn process_name(pid: u32) -> Option<String> {
        let mut path = vec![0u16; 32768];
        let mut len = path.len() as u32;
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len);
            CloseHandle(process);
            if ok == 0 {
                return None;
            }
        }
        let name = path[..len as usize].rsplit(|&c| c == b'\\' as u16).next()?;
        executable(&String::from_utf16(name).ok()?)
    }

    pub fn computer_apps() -> Result<Vec<String>, String> {
        let mut pids = BTreeSet::<u32>::new();
        if unsafe { EnumWindows(Some(collect), (&raw mut pids) as LPARAM) } == 0 {
            return Err("无法列出运行中应用".into());
        }
        let names: BTreeSet<_> = pids
            .into_iter()
            .filter_map(process_name)
            .filter(|name| !name.contains("pideck"))
            .collect();
        Ok(names.into_iter().collect())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_the_enabled_window_of_the_expected_process_is_available() {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, WS_MINIMIZE,
            };
            let pid = std::process::id();
            for style in [0, WS_DISABLED, WS_MINIMIZE] {
                let hwnd = unsafe {
                    CreateWindowExW(
                        0,
                        windows_sys::w!("STATIC"),
                        std::ptr::null(),
                        style,
                        0,
                        0,
                        1,
                        1,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        std::ptr::null(),
                    )
                };
                assert!(!hwnd.is_null());
                let id = hwnd as u64;
                let is_minimized = super::super::minimized(id);
                let own = available(pid, id);
                let other = available(pid + 1, id);
                unsafe {
                    DestroyWindow(hwnd);
                }
                assert_eq!(is_minimized, style == WS_MINIMIZE);
                assert_eq!(own, style != WS_DISABLED);
                assert!(!other && !available(pid, id));
            }
        }

        #[test]
        fn picker_returns_only_normalized_executable_names() {
            let path = std::env::current_exe().unwrap();
            let own = path.file_name().unwrap().to_str().unwrap().to_lowercase();
            assert_eq!(
                process_name(std::process::id()).as_deref(),
                Some(own.as_str())
            );
            assert!(process_name(0).is_none());
            let apps = computer_apps().unwrap();
            assert!(apps.windows(2).all(|pair| pair[0] < pair[1]));
            assert!(apps.iter().all(|name| !name.contains("pideck") && executable(name).as_ref() == Some(name)));
        }
    }
}
