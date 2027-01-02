//! 新建、恢复和后台会话一律隔离 Electron 记忆，与 NSH 内置记忆的开关无关。
use std::path::Path;
use std::process::Command;

pub(super) fn isolate(cmd: &mut Command, state: &Path, wsl: bool) -> Result<(), String> {
    let guard = crate::todo::extension(state, "legacy-mcp", include_str!("legacy_mcp.mjs"))
        .map_err(|e| format!("无法准备旧版记忆隔离：{e}"))?;
    // Pi 将服务器名中的 '-' 转成 '_'。只排除该命名空间，不改变全局/项目配置、
    // 工具默认集或其他扩展。扩展未加载时 Pi 应报未知参数，不能重试无隔离启动。
    cmd.args(["--exclude-tools", "mcp__pideck_agent_memory__*", "-e"]);
    if wsl {
        cmd.arg(super::windows_path_to_wsl(&guard.to_string_lossy()));
    } else {
        cmd.arg(guard);
    }
    cmd.arg("--nsh-isolate-legacy-memory");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn scoped_exclusion_preserves_existing_launch_and_requires_guard() {
        let root = std::env::temp_dir().join(format!("nsh guard {}", getrandom::u64().unwrap()));
        for wsl in [false, true] {
            let mut cmd = Command::new("pi");
            cmd.args(["--session", "resume.jsonl", "-e", "other.js"]);
            isolate(&mut cmd, &root, wsl).unwrap();
            let args: Vec<_> = cmd.get_args().map(|s| s.to_string_lossy()).collect();
            assert_eq!(
                args[..7],
                [
                    "--session",
                    "resume.jsonl",
                    "-e",
                    "other.js",
                    "--exclude-tools",
                    "mcp__pideck_agent_memory__*",
                    "-e"
                ]
            );
            assert!(args[7].ends_with("nsh-legacy-mcp.js"));
            if wsl {
                assert!(args[7].starts_with('/'));
            }
            assert_eq!(args[8..], ["--nsh-isolate-legacy-memory"]);
            assert_eq!(cmd.get_envs().count(), 0);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_guard_stops_launch() {
        let root = std::env::temp_dir().join(format!("nsh-guard-{}", getrandom::u64().unwrap()));
        let mut cmd = Command::new("pi");
        isolate(&mut cmd, &root, false).unwrap();
        fs::write(cmd.get_args().nth(3).unwrap(), b"damaged").unwrap();
        assert!(isolate(&mut Command::new("pi"), &root, false).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
