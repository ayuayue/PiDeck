//! NSH 会话只隐藏旧 Electron 专属全局技能的自动触发，不改全局配置，老版与终端 pi 不受影响。
use std::path::Path;
use std::process::Command;

pub(super) fn apply(cmd: &mut Command, state: &Path, wsl: bool) -> Result<(), String> {
    let entry = crate::todo::extension(state, "skill-scope", include_str!("skill_scope.mjs"))
        .map_err(|e| format!("无法准备 NSH 技能范围隔离：{e}"))?;
    cmd.arg("-e");
    if wsl {
        cmd.arg(super::windows_path_to_wsl(&entry.to_string_lossy()));
    } else {
        cmd.arg(&entry);
    }
    // 与 legacy_mcp 相同：扩展未加载时 pi 报未知参数，避免静默失去隔离。
    cmd.arg("--nsh-skill-scope");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn scoped_injection_preserves_args_and_global_config() {
        let root = std::env::temp_dir().join(format!("nsh skill scope {}", getrandom::u64().unwrap()));
        for wsl in [false, true] {
            let mut cmd = Command::new("pi");
            cmd.args(["--mode", "rpc", "--approve"]);
            apply(&mut cmd, &root, wsl).unwrap();
            let args: Vec<_> = cmd.get_args().map(|s| s.to_string_lossy()).collect();
            assert_eq!(args[..4], ["--mode", "rpc", "--approve", "-e"]);
            assert!(args[4].ends_with("nsh-skill-scope.js"));
            if wsl {
                assert!(args[4].starts_with('/'));
            }
            assert_eq!(args[5], "--nsh-skill-scope");
            assert_eq!(cmd.get_envs().count(), 0);
        }
        fs::remove_dir_all(root).unwrap();
    }
}
