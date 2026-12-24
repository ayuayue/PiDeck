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

/// pi 按 cwd 生成会话目录名：小写、非字母数字一律替换为 `-`，两端各加 `--`。
pub fn session_dir_name_for_path(path: &str) -> String {
    let trimmed = path.trim().trim_end_matches(['\\', '/']);
    let mut out = String::from("--");
    for ch in trimmed.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    out.push_str("--");
    out
}

/// NSH 版自有状态目录（工作区文件、内容索引缓存）。与旧版 PiDeck 数据目录分离，
/// 保证旧数据只读；可用 `PIDECK_NSH_STATE_DIR` 覆盖（测试/便携模式）。
pub fn nsh_state_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("PIDECK_NSH_STATE_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.trim().is_empty() {
                return PathBuf::from(appdata).join("PiDeckNSH");
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                return PathBuf::from(home).join("Library/Application Support/PiDeckNSH");
            }
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
            if !xdg.trim().is_empty() {
                return PathBuf::from(xdg).join("pideck-nsh");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                return PathBuf::from(home).join(".config/pideck-nsh");
            }
        }
    }

    home_dir().join(".pideck-nsh")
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