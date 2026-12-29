use std::path::PathBuf;

/// 用户主目录（Windows 用 USERPROFILE，其它平台用 HOME）。
pub fn home_dir() -> PathBuf {
    if let Ok(home) = std::env::var("USERPROFILE") {
        if !home.trim().is_empty() {
            return PathBuf::from(home);
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home);
        }
    }
    PathBuf::from(".")
}

/// pi 的配置目录：`PI_CODING_AGENT_DIR` > `~/.pi/agent`。
pub fn pi_agent_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("PI_CODING_AGENT_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    home_dir().join(".pi").join("agent")
}

/// pi 的会话存储根目录。
pub fn pi_sessions_dir() -> PathBuf {
    pi_agent_dir().join("sessions")
}

/// 与 pi 的 getDefaultSessionDirPath 一致：只替换路径分隔符和冒号，保留项目名本身。
pub fn session_dir_name_for_path(path: &str) -> String {
    let trimmed = path.trim_end_matches(['\\', '/']);
    // 盘符根目录解析后仍带分隔符（D:\），不能与相对路径 D: 混用。
    let cwd = if trimmed.len() == 2 && trimmed.ends_with(':') && path.len() > trimmed.len() {
        &path[..3]
    } else {
        trimmed
    };
    let cwd = cwd.strip_prefix(['/', '\\']).unwrap_or(cwd);
    format!("--{}--", cwd.replace(['/', '\\', ':'], "-"))
}

/// 新版工作区与设置使用独立的父目录，不写入 Electron 的同名 PiDeck 目录。
pub fn nsh_state_dir() -> PathBuf {
    state_dir_with(|key| std::env::var(key).ok())
}

fn state_dir_with(get: impl Fn(&str) -> Option<String>) -> PathBuf {
    let dir = |key| get(key).filter(|s| !s.trim().is_empty()).map(PathBuf::from);
    if let Some(path) = dir("PIDECK_NSH_STATE_DIR") {
        return path;
    }

    #[cfg(target_os = "windows")]
    let base = dir("LOCALAPPDATA").unwrap_or_else(|| home_dir().join("AppData").join("Local"));
    #[cfg(target_os = "macos")]
    let base = home_dir().join("Library").join("Application Support").join("ayuayue");
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = dir("XDG_DATA_HOME")
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| home_dir().join(".local").join("share"));
    #[cfg(not(any(unix, target_os = "windows")))]
    let base = home_dir().join(".local").join("share");

    // 只在本地基座编译时标记，直接启动或热更重启都无需给用户环境写变量。
    #[cfg(target_os = "windows")]
    if option_env!("PIDECK_NSH_LOCAL_BASE") == Some("1") {
        return base.join("PiDeck-NSH-Dev");
    }
    base.join("PiDeck")
}

/// 定位 PiDeck 现有用户数据目录（Electron 版写下的数据），只读复用。
///
/// 优先级：`PIDECK_DATA_DIR` 环境变量 > 正式版数据目录 > Dev 数据目录。
pub fn data_root() -> (PathBuf, &'static str) {
    if let Ok(dir) = std::env::var("PIDECK_DATA_DIR") {
        let path = PathBuf::from(dir);
        if !path.as_os_str().is_empty() {
            return (path, "env");
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let base = PathBuf::from(appdata);
            let stable = base.join("PiDeck");
            if stable.join("projects.json").exists() || stable.join("session-catalog.json").exists() {
                return (stable, "stable");
            }
            let dev = base.join("PiDeck-dev");
            if dev.join("projects.json").exists() || dev.join("session-catalog.json").exists() {
                return (dev, "dev");
            }
            return (stable, "default");
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            let base = PathBuf::from(home).join("Library/Application Support");
            let stable = base.join("PiDeck");
            if stable.join("projects.json").exists() || stable.join("session-catalog.json").exists() {
                return (stable, "stable");
            }
            let dev = base.join("PiDeck-dev");
            if dev.join("projects.json").exists() || dev.join("session-catalog.json").exists() {
                return (dev, "dev");
            }
            return (stable, "default");
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(home) = std::env::var("HOME") {
            let base = PathBuf::from(home).join(".config");
            let stable = base.join("PiDeck");
            if stable.join("projects.json").exists() || stable.join("session-catalog.json").exists() {
                return (stable, "stable");
            }
            let dev = base.join("PiDeck-dev");
            if dev.join("projects.json").exists() || dev.join("session-catalog.json").exists() {
                return (dev, "dev");
            }
            return (stable, "default");
        }
    }

    (PathBuf::from("."), "fallback")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_dir_matches_pi_cwd_encoding() {
        assert_eq!(
            session_dir_name_for_path(r"D:\project\java\T6-2.0.7.3"),
            "--D--project-java-T6-2.0.7.3--"
        );
        assert_eq!(
            session_dir_name_for_path("/work/周报 v2/project_a/"),
            "--work-周报 v2-project_a--"
        );
        assert_eq!(session_dir_name_for_path(r"D:\"), "--D----");
        assert_ne!(session_dir_name_for_path("/work/a.b"), session_dir_name_for_path("/work/a-b"));
    }

    #[test]
    fn state_dir_respects_explicit_override() {
        let path = state_dir_with(|key| (key == "PIDECK_NSH_STATE_DIR").then(|| "portable".into()));
        assert_eq!(path, PathBuf::from("portable"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn state_dir_uses_local_not_electron_roaming() {
        let folder = if option_env!("PIDECK_NSH_LOCAL_BASE") == Some("1") {
            "PiDeck-NSH-Dev"
        } else {
            "PiDeck"
        };
        let path = state_dir_with(|key| match key {
            "LOCALAPPDATA" => Some(r"C:\AppData\Local".into()),
            "APPDATA" => Some(r"C:\AppData\Roaming".into()),
            _ => None,
        });
        assert_eq!(path, PathBuf::from(r"C:\AppData\Local").join(folder));
        assert_eq!(
            state_dir_with(|_| None),
            home_dir().join("AppData").join("Local").join(folder)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn state_dir_has_vendor_parent() {
        assert_eq!(
            state_dir_with(|_| None),
            home_dir().join("Library/Application Support/ayuayue/PiDeck")
        );
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn state_dir_uses_xdg_data_not_electron_config() {
        let path = state_dir_with(|key| (key == "XDG_DATA_HOME").then(|| "/data".into()));
        assert_eq!(path, PathBuf::from("/data/PiDeck"));
        assert_eq!(state_dir_with(|_| None), home_dir().join(".local/share/PiDeck"));
    }
}