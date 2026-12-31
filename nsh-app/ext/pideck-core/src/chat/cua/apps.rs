//! Local settings picker only. No driver, titles, or changes to a session's permissions.
#[cfg(not(all(windows, target_arch = "x86_64")))]
pub fn computer_apps() -> Result<Vec<String>, String> {
    Err("仅 Windows x64 支持选择运行中应用".into())
}

#[cfg(all(windows, target_arch = "x86_64"))]
pub use native::computer_apps;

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
            EnumWindows, GWL_EXSTYLE, GetWindowLongW, GetWindowThreadProcessId, IsWindowVisible,
            WS_EX_TOOLWINDOW,
        },
    };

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
