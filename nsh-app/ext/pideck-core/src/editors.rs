//! 外部编辑器自动探测与安全启动。
//!
//! 安全约束：前端只传 `editorId` 与目标路径（及可选行/列号），
//! 绝不接受前端传入的任意可执行文件路径或命令字符串；启动目标必须命中受信任的探测结果，
//! 或显式内置的系统打开通道（`system` / `file-manager`）。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

use base64::Engine as _;
use serde::Serialize;
use serde_json::{Value, json};

use crate::settings::resolve_executable;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LineArgStyle {
    /// VS Code / Cursor / Windsurf / Trae：`--goto <path>:<line>[:<col>]`
    VscodeGoto,
    /// Zed / Sublime / Fleet：`<path>:<line>[:<col>]`
    ColonSuffix,
    /// JetBrains / OpenIDEA / Xcode：`--line <line> <path>`
    JetBrainsLine,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedEditor {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub command: String,
    pub source: String,
    #[serde(skip_serializing)]
    line_style: LineArgStyle,
}

#[allow(dead_code)]
struct EditorSpec {
    id: &'static str,
    name: &'static str,
    short_name: &'static str,
    commands: &'static [&'static str],
    win_rel_paths: &'static [&'static str],
    win_gui_exes: &'static [&'static str],
    mac_paths: &'static [&'static str],
    linux_paths: &'static [&'static str],
    jetbrains_prefixes: &'static [&'static str],
    jetbrains_exe: Option<&'static str>,
    jetbrains_toolbox_app: Option<&'static str>,
    jetbrains_mac_exe: Option<&'static str>,
    win_registry_names: &'static [&'static str],
    /// 卸载项只登记了图标或卸载器、没有 InstallLocation 时，从这些兄弟文件名反推安装目录。
    /// 例：Winc 的 DisplayIcon 是 `D:\software\winc\winc.ico`，主程序是同目录的 `winc.exe`。
    win_install_sibling_exes: &'static [&'static str],
    line_style: LineArgStyle,
}

const EDITOR_SPECS: &[EditorSpec] = &[
    EditorSpec {
        id: "vscode",
        name: "Visual Studio Code",
        short_name: "VS Code",
        commands: &["code", "code.cmd"],
        win_rel_paths: &[
            "Programs\\Microsoft VS Code\\Code.exe",
            "Microsoft VS Code\\Code.exe",
            "Programs\\Microsoft VS Code\\bin\\code.cmd",
            "Microsoft VS Code\\bin\\code.cmd",
            "Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe",
            "Programs\\VSCodium\\VSCodium.exe",
        ],
        win_gui_exes: &["Code.exe", "Code - Insiders.exe", "VSCodium.exe"],
        mac_paths: &[
            "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
            "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code",
            "/Applications/VSCodium.app/Contents/Resources/app/bin/codium",
        ],
        linux_paths: &["/usr/bin/code", "/usr/local/bin/code", "/snap/bin/code"],
        jetbrains_prefixes: &[],
        jetbrains_exe: None,
        jetbrains_toolbox_app: None,
        jetbrains_mac_exe: None,
        win_registry_names: &["visual studio code", "microsoft visual studio code"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::VscodeGoto,
    },
    EditorSpec {
        id: "cursor",
        name: "Cursor",
        short_name: "Cursor",
        commands: &["cursor", "cursor.cmd"],
        win_rel_paths: &[
            "Programs\\cursor\\Cursor.exe",
            "Programs\\Cursor\\Cursor.exe",
            "Cursor\\Cursor.exe",
        ],
        win_gui_exes: &["Cursor.exe"],
        mac_paths: &["/Applications/Cursor.app/Contents/Resources/app/bin/cursor"],
        linux_paths: &["/usr/bin/cursor", "/usr/local/bin/cursor"],
        jetbrains_prefixes: &[],
        jetbrains_exe: None,
        jetbrains_toolbox_app: None,
        jetbrains_mac_exe: None,
        win_registry_names: &["cursor"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::VscodeGoto,
    },
    EditorSpec {
        id: "windsurf",
        name: "Windsurf",
        short_name: "Windsurf",
        commands: &["windsurf", "windsurf.cmd"],
        win_rel_paths: &["Programs\\Windsurf\\Windsurf.exe", "Windsurf\\Windsurf.exe"],
        win_gui_exes: &["Windsurf.exe"],
        mac_paths: &["/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf"],
        linux_paths: &["/usr/bin/windsurf", "/usr/local/bin/windsurf"],
        jetbrains_prefixes: &[],
        jetbrains_exe: None,
        jetbrains_toolbox_app: None,
        jetbrains_mac_exe: None,
        win_registry_names: &["windsurf"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::VscodeGoto,
    },
    EditorSpec {
        id: "zed",
        name: "Zed",
        short_name: "Zed",
        commands: &["zed", "zed.cmd"],
        win_rel_paths: &["Programs\\Zed\\Zed.exe", "Zed\\Zed.exe"],
        win_gui_exes: &["Zed.exe"],
        mac_paths: &["/Applications/Zed.app/Contents/MacOS/cli"],
        linux_paths: &["/usr/bin/zed", "/usr/local/bin/zed"],
        jetbrains_prefixes: &[],
        jetbrains_exe: None,
        jetbrains_toolbox_app: None,
        jetbrains_mac_exe: None,
        win_registry_names: &["zed"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::ColonSuffix,
    },
    EditorSpec {
        id: "trae",
        name: "Trae",
        short_name: "Trae",
        commands: &["trae", "trae.cmd"],
        win_rel_paths: &["Programs\\Trae\\Trae.exe", "Trae\\Trae.exe"],
        win_gui_exes: &["Trae.exe"],
        mac_paths: &["/Applications/Trae.app/Contents/Resources/app/bin/trae"],
        linux_paths: &["/usr/bin/trae", "/usr/local/bin/trae"],
        jetbrains_prefixes: &[],
        jetbrains_exe: None,
        jetbrains_toolbox_app: None,
        jetbrains_mac_exe: None,
        win_registry_names: &["trae"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::VscodeGoto,
    },
    EditorSpec {
        id: "openidea",
        name: "OpenIDEA",
        short_name: "OpenIDEA",
        commands: &["openidea"],
        win_rel_paths: &["OpenIDEA\\openidea.exe", "Programs\\OpenIDEA\\openidea.exe"],
        win_gui_exes: &["openidea.exe"],
        mac_paths: &["/Applications/OpenIDEA.app/Contents/MacOS/openidea"],
        linux_paths: &["/usr/bin/openidea", "/usr/local/bin/openidea"],
        jetbrains_prefixes: &["OpenIDEA"],
        jetbrains_exe: Some("openidea.exe"),
        jetbrains_toolbox_app: None,
        jetbrains_mac_exe: Some("openidea"),
        win_registry_names: &["openidea"],
        win_install_sibling_exes: &["openidea.exe"],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "idea",
        name: "IntelliJ IDEA",
        short_name: "IDEA",
        commands: &["idea", "idea64.exe", "idea.bat", "idea.cmd"],
        win_rel_paths: &[],
        win_gui_exes: &["idea64.exe"],
        mac_paths: &["/Applications/IntelliJ IDEA.app/Contents/MacOS/idea"],
        linux_paths: &["/usr/bin/idea", "/usr/local/bin/idea"],
        jetbrains_prefixes: &["IntelliJ IDEA"],
        jetbrains_exe: Some("idea64.exe"),
        jetbrains_toolbox_app: Some("IDEA-U"),
        jetbrains_mac_exe: Some("idea"),
        win_registry_names: &["intellij idea"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "webstorm",
        name: "WebStorm",
        short_name: "WebStorm",
        commands: &["webstorm", "webstorm64.exe", "webstorm.bat", "webstorm.cmd"],
        win_rel_paths: &[],
        win_gui_exes: &["webstorm64.exe"],
        mac_paths: &["/Applications/WebStorm.app/Contents/MacOS/webstorm"],
        linux_paths: &["/usr/bin/webstorm", "/usr/local/bin/webstorm"],
        jetbrains_prefixes: &["WebStorm"],
        jetbrains_exe: Some("webstorm64.exe"),
        jetbrains_toolbox_app: Some("WebStorm"),
        jetbrains_mac_exe: Some("webstorm"),
        win_registry_names: &["webstorm"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "pycharm",
        name: "PyCharm",
        short_name: "PyCharm",
        commands: &["pycharm", "pycharm64.exe", "pycharm.bat", "pycharm.cmd"],
        win_rel_paths: &[],
        win_gui_exes: &["pycharm64.exe"],
        mac_paths: &["/Applications/PyCharm.app/Contents/MacOS/pycharm"],
        linux_paths: &["/usr/bin/pycharm", "/usr/local/bin/pycharm"],
        jetbrains_prefixes: &["PyCharm"],
        jetbrains_exe: Some("pycharm64.exe"),
        jetbrains_toolbox_app: Some("PyCharm-P"),
        jetbrains_mac_exe: Some("pycharm"),
        win_registry_names: &["pycharm"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "goland",
        name: "GoLand",
        short_name: "GoLand",
        commands: &["goland", "goland64.exe", "goland.bat", "goland.cmd"],
        win_rel_paths: &[],
        win_gui_exes: &["goland64.exe"],
        mac_paths: &["/Applications/GoLand.app/Contents/MacOS/goland"],
        linux_paths: &["/usr/bin/goland", "/usr/local/bin/goland"],
        jetbrains_prefixes: &["GoLand"],
        jetbrains_exe: Some("goland64.exe"),
        jetbrains_toolbox_app: Some("Goland"),
        jetbrains_mac_exe: Some("goland"),
        win_registry_names: &["goland"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "rustrover",
        name: "RustRover",
        short_name: "RustRover",
        commands: &[
            "rustrover",
            "rustrover64.exe",
            "rustrover.bat",
            "rustrover.cmd",
        ],
        win_rel_paths: &[],
        win_gui_exes: &["rustrover64.exe"],
        mac_paths: &["/Applications/RustRover.app/Contents/MacOS/rustrover"],
        linux_paths: &["/usr/bin/rustrover", "/usr/local/bin/rustrover"],
        jetbrains_prefixes: &["RustRover"],
        jetbrains_exe: Some("rustrover64.exe"),
        jetbrains_toolbox_app: Some("RustRover"),
        jetbrains_mac_exe: Some("rustrover"),
        win_registry_names: &["rustrover"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "phpstorm",
        name: "PhpStorm",
        short_name: "PhpStorm",
        commands: &["phpstorm", "phpstorm64.exe", "phpstorm.bat", "phpstorm.cmd"],
        win_rel_paths: &[],
        win_gui_exes: &["phpstorm64.exe"],
        mac_paths: &["/Applications/PhpStorm.app/Contents/MacOS/phpstorm"],
        linux_paths: &["/usr/bin/phpstorm", "/usr/local/bin/phpstorm"],
        jetbrains_prefixes: &["PhpStorm"],
        jetbrains_exe: Some("phpstorm64.exe"),
        jetbrains_toolbox_app: Some("PhpStorm"),
        jetbrains_mac_exe: Some("phpstorm"),
        win_registry_names: &["phpstorm"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "clion",
        name: "CLion",
        short_name: "CLion",
        commands: &["clion", "clion64.exe", "clion.bat", "clion.cmd"],
        win_rel_paths: &[],
        win_gui_exes: &["clion64.exe"],
        mac_paths: &["/Applications/CLion.app/Contents/MacOS/clion"],
        linux_paths: &["/usr/bin/clion", "/usr/local/bin/clion"],
        jetbrains_prefixes: &["CLion"],
        jetbrains_exe: Some("clion64.exe"),
        jetbrains_toolbox_app: Some("CLion"),
        jetbrains_mac_exe: Some("clion"),
        win_registry_names: &["clion"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "rider",
        name: "Rider",
        short_name: "Rider",
        commands: &["rider", "rider64.exe", "rider.bat", "rider.cmd"],
        win_rel_paths: &[],
        win_gui_exes: &["rider64.exe"],
        mac_paths: &["/Applications/Rider.app/Contents/MacOS/rider"],
        linux_paths: &["/usr/bin/rider", "/usr/local/bin/rider"],
        jetbrains_prefixes: &["JetBrains Rider", "Rider"],
        jetbrains_exe: Some("rider64.exe"),
        jetbrains_toolbox_app: Some("Rider"),
        jetbrains_mac_exe: Some("rider"),
        win_registry_names: &["jetbrains rider", "rider"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "fleet",
        name: "JetBrains Fleet",
        short_name: "Fleet",
        commands: &["fleet", "fleet.cmd"],
        win_rel_paths: &[
            "Programs\\Fleet\\Fleet.exe",
            "JetBrains\\Toolbox\\apps\\Fleet\\Fleet.exe",
        ],
        win_gui_exes: &["Fleet.exe"],
        mac_paths: &["/Applications/Fleet.app/Contents/MacOS/Fleet"],
        linux_paths: &["/usr/bin/fleet", "/usr/local/bin/fleet"],
        jetbrains_prefixes: &["Fleet"],
        jetbrains_exe: Some("Fleet.exe"),
        jetbrains_toolbox_app: Some("Fleet"),
        jetbrains_mac_exe: Some("Fleet"),
        win_registry_names: &["jetbrains fleet", "fleet"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::ColonSuffix,
    },
    EditorSpec {
        id: "sublime",
        name: "Sublime Text",
        short_name: "Sublime",
        commands: &["subl", "subl.exe"],
        win_rel_paths: &[
            "Sublime Text\\subl.exe",
            "Sublime Text\\sublime_text.exe",
            "Sublime Text 3\\subl.exe",
        ],
        win_gui_exes: &["sublime_text.exe", "subl.exe"],
        mac_paths: &["/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl"],
        linux_paths: &["/usr/bin/subl", "/usr/local/bin/subl", "/snap/bin/subl"],
        jetbrains_prefixes: &[],
        jetbrains_exe: None,
        jetbrains_toolbox_app: None,
        jetbrains_mac_exe: None,
        win_registry_names: &["sublime text"],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::ColonSuffix,
    },
    EditorSpec {
        id: "xcode",
        name: "Xcode",
        short_name: "Xcode",
        commands: &["xed"],
        win_rel_paths: &[],
        win_gui_exes: &[],
        mac_paths: &["/Applications/Xcode.app/Contents/MacOS/Xcode"],
        linux_paths: &[],
        jetbrains_prefixes: &[],
        jetbrains_exe: None,
        jetbrains_toolbox_app: None,
        jetbrains_mac_exe: None,
        win_registry_names: &[],
        win_install_sibling_exes: &[],
        line_style: LineArgStyle::JetBrainsLine,
    },
    EditorSpec {
        id: "winc",
        name: "Winc",
        short_name: "Winc",
        // bin\winc.cmd 会带 --launcher 立即返回；裸 winc 也可能命中同目录的无扩展名脚本。
        commands: &["winc.cmd", "winc"],
        win_rel_paths: &["Programs\\Winc\\winc.exe", "Winc\\winc.exe"],
        win_gui_exes: &["winc.exe"],
        mac_paths: &["/Applications/Winc.app/Contents/MacOS/winc"],
        linux_paths: &["/usr/bin/winc", "/usr/local/bin/winc"],
        jetbrains_prefixes: &[],
        jetbrains_exe: None,
        jetbrains_toolbox_app: None,
        jetbrains_mac_exe: None,
        // 显示名是 "Winc"；"winc" 会误中 "wincmd" 一类名字，用词边界在匹配时收紧。
        win_registry_names: &["winc"],
        win_install_sibling_exes: &["winc.exe"],
        line_style: LineArgStyle::ColonSuffix,
    },
];

fn cache() -> &'static Mutex<Option<Vec<DetectedEditor>>> {
    static CACHE: OnceLock<Mutex<Option<Vec<DetectedEditor>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

#[cfg(windows)]
fn windows_program_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for key in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(val) = std::env::var_os(key) {
            let p = PathBuf::from(val);
            if p.is_dir() {
                roots.push(p);
            }
        }
    }
    roots
}

#[cfg(windows)]
fn upgrade_win_cli_shim(resolved: PathBuf, gui_exes: &[&str]) -> PathBuf {
    // VS Code / Cursor / Windsurf 的 PATH 往往指向 `...\bin\code.cmd`；
    // 换成上级目录里的 GUI `.exe` 可避免弹出控制台闪烁，且对包含空格/中文的路径更稳妥。
    let is_bin_dir = resolved
        .parent()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().eq_ignore_ascii_case("bin"))
        .unwrap_or(false);
    if !is_bin_dir {
        return resolved;
    }
    if let Some(app_root) = resolved.parent().and_then(|p| p.parent()) {
        for exe in gui_exes {
            let candidate = app_root.join(exe);
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    resolved
}

fn scan_jetbrains_versioned_dirs(
    parent: &Path,
    prefixes: &[&str],
    exe_name: &str,
) -> Option<PathBuf> {
    let entries = std::fs::read_dir(parent).ok()?;
    let mut matches: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let lower = name.to_lowercase();
        if !prefixes
            .iter()
            .any(|p| lower.starts_with(&p.to_lowercase()))
        {
            continue;
        }
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let direct = dir.join(exe_name);
        if direct.is_file() {
            matches.push((name, direct));
            continue;
        }
        let in_bin = dir.join("bin").join(exe_name);
        if in_bin.is_file() {
            matches.push((name, in_bin));
        }
    }
    // 版本号字典序降序，优先命最新版（如 2026.1 > 2025.3）。
    matches.sort_by(|a, b| b.0.cmp(&a.0));
    matches.into_iter().next().map(|(_, p)| p)
}

#[cfg(windows)]
fn scan_jetbrains_toolbox_win(spec: &EditorSpec) -> Option<PathBuf> {
    let local_app = PathBuf::from(std::env::var_os("LOCALAPPDATA")?);
    // 1. JetBrains Toolbox shell scripts
    let scripts_dir = local_app.join("JetBrains").join("Toolbox").join("scripts");
    if scripts_dir.is_dir() {
        for cmd in spec.commands {
            let base = scripts_dir.join(cmd);
            if base.is_file() {
                return Some(base);
            }
            for ext in ["cmd", "bat", "exe"] {
                let with_ext = scripts_dir.join(format!("{cmd}.{ext}"));
                if with_ext.is_file() {
                    return Some(with_ext);
                }
            }
        }
    }
    // 2. JetBrains Toolbox apps/<App>/ch-*/*/bin/<exe>
    if let (Some(app_dir_name), Some(exe_name)) = (spec.jetbrains_toolbox_app, spec.jetbrains_exe) {
        let app_dir = local_app
            .join("JetBrains")
            .join("Toolbox")
            .join("apps")
            .join(app_dir_name);
        if app_dir.is_dir() {
            let mut candidates: Vec<(String, PathBuf)> = Vec::new();
            if let Ok(channels) = std::fs::read_dir(&app_dir) {
                for ch in channels.flatten() {
                    let ch_path = ch.path();
                    if !ch_path.is_dir() {
                        continue;
                    }
                    if let Ok(versions) = std::fs::read_dir(&ch_path) {
                        for ver in versions.flatten() {
                            let ver_name = ver.file_name().to_string_lossy().to_string();
                            let bin_exe = ver.path().join("bin").join(exe_name);
                            if bin_exe.is_file() {
                                candidates.push((ver_name, bin_exe));
                            }
                        }
                    }
                }
            }
            candidates.sort_by(|a, b| b.0.cmp(&a.0));
            if let Some((_, p)) = candidates.into_iter().next() {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(windows)]
struct RegistryApp {
    display_name: String,
    install_location: Option<String>,
    display_icon: Option<String>,
    uninstall_string: Option<String>,
}

/// 注册表显示名是否命中编辑器名。短名（如 winc）要求词边界，避免 `wincmd` 误中。
fn registry_name_matches(display_name: &str, needle: &str) -> bool {
    let name = display_name.to_lowercase();
    let needle = needle.to_lowercase();
    if needle.len() <= 4 {
        return name
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|part| part == needle);
    }
    name.contains(&needle)
}

fn strip_reg_quotes(value: &str) -> String {
    value.trim().trim_matches('"').trim().to_owned()
}

/// `"D:\\software\\winc\\uninstall.exe" /S` → 可执行文件路径。
fn uninstall_executable(value: &str) -> Option<PathBuf> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let raw = if let Some(rest) = trimmed.strip_prefix('"') {
        rest.split('"').next().unwrap_or("").to_owned()
    } else {
        trimmed.split_whitespace().next().unwrap_or("").to_owned()
    };
    let path = PathBuf::from(strip_reg_quotes(&raw));
    if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        Some(path)
    } else {
        None
    }
}

#[cfg(windows)]
fn registry_launch_target(app: &RegistryApp, spec: &EditorSpec) -> Option<PathBuf> {
    let siblings = if spec.win_install_sibling_exes.is_empty() {
        spec.win_gui_exes
    } else {
        spec.win_install_sibling_exes
    };
    if let Some(icon) = &app.display_icon {
        let icon_path = PathBuf::from(icon);
        if icon_path.is_file()
            && icon_path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            return Some(icon_path);
        }
        if let Some(found) = sibling_gui_exe(&icon_path, siblings) {
            return Some(found);
        }
    }
    if let Some(loc) = &app.install_location {
        if let Some(found) = sibling_gui_exe(Path::new(loc), spec.win_gui_exes) {
            return Some(found);
        }
    }
    if let Some(uninstall) = app
        .uninstall_string
        .as_deref()
        .and_then(uninstall_executable)
    {
        if let Some(found) = sibling_gui_exe(&uninstall, siblings) {
            return Some(found);
        }
    }
    None
}

fn sibling_gui_exe(anchor: &Path, gui_exes: &[&str]) -> Option<PathBuf> {
    let dir = if anchor.is_dir() {
        anchor.to_path_buf()
    } else {
        anchor.parent()?.to_path_buf()
    };
    for exe in gui_exes {
        for candidate in [dir.join(exe), dir.join("bin").join(exe)] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(windows)]
fn windows_app_paths_exe(exe_name: &str) -> Option<PathBuf> {
    for key in [
        format!(r"HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}"),
        format!(r"HKLM\Software\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}"),
    ] {
        let mut cmd = Command::new("reg");
        cmd.args(["query", &key, "/ve"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let Ok(out) = cmd.output() else { continue };
        if !out.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            let trimmed = line.trim();
            let Some(pos) = trimmed.find("REG_SZ") else {
                continue;
            };
            let value = strip_reg_quotes(&trimmed[pos + 6..]);
            let path = PathBuf::from(&value);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(windows)]
fn read_windows_uninstall_apps() -> Vec<RegistryApp> {
    let keys = [
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall",
        r"HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall",
        r"HKLM\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
    ];
    let mut apps = Vec::new();
    for key in keys {
        let mut cmd = Command::new("reg");
        cmd.args(["query", key, "/s", "/v", "DisplayName"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let Ok(out) = cmd.output() else { continue };
        if !out.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        let mut current_subkey = String::new();
        for line in stdout.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("HKEY_") {
                current_subkey = trimmed.to_owned();
                continue;
            }
            if current_subkey.is_empty() {
                continue;
            }
            if let Some(pos) = trimmed.find("REG_SZ") {
                let display_name = trimmed[pos + 6..].trim().to_owned();
                if display_name.is_empty() {
                    continue;
                }
                let lower = display_name.to_lowercase();
                let interesting = EDITOR_SPECS.iter().any(|spec| {
                    spec.win_registry_names
                        .iter()
                        .any(|needle| registry_name_matches(&lower, needle))
                });
                if !interesting {
                    continue;
                }
                // 仅对命中的少数编辑器子键再查询一次 InstallLocation / DisplayIcon。
                let mut detail_cmd = Command::new("reg");
                detail_cmd
                    .args(["query", &current_subkey])
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .creation_flags(CREATE_NO_WINDOW);
                let mut install_location = None;
                let mut display_icon = None;
                let mut uninstall_string = None;
                if let Ok(detail) = detail_cmd.output() {
                    let text = String::from_utf8_lossy(&detail.stdout);
                    for dline in text.lines() {
                        let dt = dline.trim();
                        if dt.starts_with("InstallLocation") {
                            if let Some(p) = dt.find("REG_") {
                                if let Some(val) = dt[p..]
                                    .split_whitespace()
                                    .skip(1)
                                    .collect::<Vec<_>>()
                                    .join(" ")
                                    .strip_prefix("")
                                {
                                    let cleaned = val.trim().trim_matches('"').to_owned();
                                    if !cleaned.is_empty() {
                                        install_location = Some(cleaned);
                                    }
                                }
                            }
                        } else if dt.starts_with("DisplayIcon") {
                            if let Some(p) = dt.find("REG_") {
                                let rest = dt[p..]
                                    .splitn(2, char::is_whitespace)
                                    .nth(1)
                                    .unwrap_or("")
                                    .trim();
                                let cleaned = rest
                                    .split(',')
                                    .next()
                                    .unwrap_or("")
                                    .trim()
                                    .trim_matches('"')
                                    .to_owned();
                                if !cleaned.is_empty() {
                                    display_icon = Some(cleaned);
                                }
                            }
                        } else if dt.starts_with("UninstallString") {
                            if let Some(p) = dt.find("REG_") {
                                let rest = dt[p..]
                                    .splitn(2, char::is_whitespace)
                                    .nth(1)
                                    .unwrap_or("")
                                    .trim();
                                if !rest.is_empty() {
                                    uninstall_string = Some(rest.to_owned());
                                }
                            }
                        }
                    }
                }
                apps.push(RegistryApp {
                    display_name: lower,
                    install_location,
                    display_icon,
                    uninstall_string,
                });
            }
        }
    }
    apps
}

fn detect_single(
    spec: &EditorSpec,
    #[cfg(windows)] win_roots: &[PathBuf],
    #[cfg(windows)] reg_apps: &mut Option<Vec<RegistryApp>>,
) -> Option<DetectedEditor> {
    // 1. PATH 探测
    for cmd in spec.commands {
        if let Some(found) = resolve_executable(cmd) {
            #[cfg(windows)]
            let found = upgrade_win_cli_shim(found, spec.win_gui_exes);
            return Some(DetectedEditor {
                id: spec.id.to_owned(),
                name: spec.name.to_owned(),
                short_name: spec.short_name.to_owned(),
                command: found.to_string_lossy().into_owned(),
                source: "path".to_owned(),
                line_style: spec.line_style,
            });
        }
    }

    // 2. 常见安装路径 + JetBrains 版本目录 / Toolbox 扫描
    #[cfg(windows)]
    {
        for root in win_roots {
            for rel in spec.win_rel_paths {
                let candidate = root.join(rel);
                if candidate.is_file() {
                    return Some(DetectedEditor {
                        id: spec.id.to_owned(),
                        name: spec.name.to_owned(),
                        short_name: spec.short_name.to_owned(),
                        command: candidate.to_string_lossy().into_owned(),
                        source: "install".to_owned(),
                        line_style: spec.line_style,
                    });
                }
            }
        }
        if !spec.jetbrains_prefixes.is_empty() {
            if let Some(exe) = spec.jetbrains_exe {
                for root in win_roots {
                    for parent in [root.join("Programs"), root.join("JetBrains"), root.clone()] {
                        if parent.is_dir() {
                            if let Some(found) =
                                scan_jetbrains_versioned_dirs(&parent, spec.jetbrains_prefixes, exe)
                            {
                                return Some(DetectedEditor {
                                    id: spec.id.to_owned(),
                                    name: spec.name.to_owned(),
                                    short_name: spec.short_name.to_owned(),
                                    command: found.to_string_lossy().into_owned(),
                                    source: "jetbrains".to_owned(),
                                    line_style: spec.line_style,
                                });
                            }
                        }
                    }
                }
            }
            if let Some(found) = scan_jetbrains_toolbox_win(spec) {
                return Some(DetectedEditor {
                    id: spec.id.to_owned(),
                    name: spec.name.to_owned(),
                    short_name: spec.short_name.to_owned(),
                    command: found.to_string_lossy().into_owned(),
                    source: "toolbox".to_owned(),
                    line_style: spec.line_style,
                });
            }
        }

        // 3. Windows 卸载注册表兜底（覆盖自定义盘符安装）
        if !spec.win_registry_names.is_empty() {
            let apps = reg_apps.get_or_insert_with(read_windows_uninstall_apps);
            for app in apps.iter() {
                if !spec
                    .win_registry_names
                    .iter()
                    .any(|n| registry_name_matches(&app.display_name, n))
                {
                    continue;
                }
                if let Some(found) = registry_launch_target(app, spec) {
                    return Some(DetectedEditor {
                        id: spec.id.to_owned(),
                        name: spec.name.to_owned(),
                        short_name: spec.short_name.to_owned(),
                        command: found.to_string_lossy().into_owned(),
                        source: "registry".to_owned(),
                        line_style: spec.line_style,
                    });
                }
            }
            for exe in spec.win_gui_exes {
                if let Some(found) = windows_app_paths_exe(exe) {
                    return Some(DetectedEditor {
                        id: spec.id.to_owned(),
                        name: spec.name.to_owned(),
                        short_name: spec.short_name.to_owned(),
                        command: found.to_string_lossy().into_owned(),
                        source: "app-paths".to_owned(),
                        line_style: spec.line_style,
                    });
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        for raw in spec.mac_paths {
            let p = PathBuf::from(raw);
            if p.is_file() {
                return Some(DetectedEditor {
                    id: spec.id.to_owned(),
                    name: spec.name.to_owned(),
                    short_name: spec.short_name.to_owned(),
                    command: p.to_string_lossy().into_owned(),
                    source: "install".to_owned(),
                    line_style: spec.line_style,
                });
            }
        }
        if !spec.jetbrains_prefixes.is_empty() {
            if let Some(mac_exe) = spec.jetbrains_mac_exe {
                let mut app_dirs = vec![PathBuf::from("/Applications")];
                if let Some(home) = std::env::var_os("HOME") {
                    app_dirs.push(PathBuf::from(home).join("Applications"));
                }
                for dir in app_dirs {
                    if let Ok(entries) = std::fs::read_dir(&dir) {
                        for entry in entries.flatten() {
                            let name = entry.file_name().to_string_lossy().to_string();
                            let lower = name.to_lowercase();
                            if !lower.ends_with(".app") {
                                continue;
                            }
                            if !spec
                                .jetbrains_prefixes
                                .iter()
                                .any(|p| lower.starts_with(&p.to_lowercase()))
                            {
                                continue;
                            }
                            let exe = entry.path().join("Contents").join("MacOS").join(mac_exe);
                            if exe.is_file() {
                                return Some(DetectedEditor {
                                    id: spec.id.to_owned(),
                                    name: spec.name.to_owned(),
                                    short_name: spec.short_name.to_owned(),
                                    command: exe.to_string_lossy().into_owned(),
                                    source: "toolbox".to_owned(),
                                    line_style: spec.line_style,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for raw in spec.linux_paths {
            let p = PathBuf::from(raw);
            if p.is_file() {
                return Some(DetectedEditor {
                    id: spec.id.to_owned(),
                    name: spec.name.to_owned(),
                    short_name: spec.short_name.to_owned(),
                    command: p.to_string_lossy().into_owned(),
                    source: "install".to_owned(),
                    line_style: spec.line_style,
                });
            }
        }
        if let Some(home) = std::env::var_os("HOME") {
            let scripts_dir = PathBuf::from(home).join(".local/share/JetBrains/Toolbox/scripts");
            if scripts_dir.is_dir() {
                for cmd in spec.commands {
                    let p = scripts_dir.join(cmd);
                    if p.is_file() {
                        return Some(DetectedEditor {
                            id: spec.id.to_owned(),
                            name: spec.name.to_owned(),
                            short_name: spec.short_name.to_owned(),
                            command: p.to_string_lossy().into_owned(),
                            source: "toolbox".to_owned(),
                            line_style: spec.line_style,
                        });
                    }
                }
            }
        }
    }

    None
}

pub fn detect_editors(refresh: bool) -> Vec<DetectedEditor> {
    if !refresh {
        if let Ok(guard) = cache().lock() {
            if let Some(list) = guard.as_ref() {
                return list.clone();
            }
        }
    }

    #[cfg(windows)]
    let win_roots = windows_program_roots();
    #[cfg(windows)]
    let mut reg_apps: Option<Vec<RegistryApp>> = None;

    let mut found = Vec::new();
    let mut seen = HashSet::new();
    for spec in EDITOR_SPECS {
        #[cfg(windows)]
        let item = detect_single(spec, &win_roots, &mut reg_apps);
        #[cfg(not(windows))]
        let item = detect_single(spec);
        if let Some(ed) = item {
            if seen.insert(ed.id.clone()) {
                found.push(ed);
            }
        }
    }

    if let Ok(mut guard) = cache().lock() {
        *guard = Some(found.clone());
    }
    found
}

pub fn detect_payload(refresh: bool) -> Value {
    let editors = detect_editors(refresh);
    json!({ "editors": editors })
}

fn build_editor_args(
    style: LineArgStyle,
    target: &Path,
    is_file: bool,
    line: Option<u32>,
    column: Option<u32>,
) -> Vec<String> {
    let path_str = target.to_string_lossy().into_owned();
    let Some(line_num) = line.filter(|n| *n > 0 && is_file) else {
        return vec![path_str];
    };
    let loc = match column.filter(|c| *c > 0) {
        Some(col) => format!("{path_str}:{line_num}:{col}"),
        None => format!("{path_str}:{line_num}"),
    };
    match style {
        LineArgStyle::VscodeGoto => vec!["--goto".to_owned(), loc],
        LineArgStyle::ColonSuffix => vec![loc],
        LineArgStyle::JetBrainsLine => vec!["--line".to_owned(), line_num.to_string(), path_str],
    }
}

fn spawn_detached(command: &str, args: &[String]) -> Result<(), String> {
    #[cfg(windows)]
    {
        let lower = command.to_lowercase();
        let mut cmd = if lower.ends_with(".cmd") || lower.ends_with(".bat") {
            let mut c = Command::new("cmd");
            c.args(["/d", "/s", "/c", command]);
            c.args(args);
            c.creation_flags(CREATE_NO_WINDOW);
            c
        } else {
            let mut c = Command::new(command);
            c.args(args);
            c
        };
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("启动编辑器失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Command::new(command)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("启动编辑器失败：{e}"))?;
        Ok(())
    }
}

pub fn open_in_system(target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        // 直接调用 explorer.exe，避免经 cmd.exe 触发 `&`/`|`/`%` 等 shell 元字符注入。
        Command::new("explorer")
            .arg(target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("使用系统默认应用打开失败：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("使用系统默认应用打开失败：{e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("使用系统默认应用打开失败：{e}"))?;
        Ok(())
    }
}

pub fn reveal_in_file_manager(target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("explorer");
        if target.is_file() {
            cmd.arg(format!("/select,{}", target.to_string_lossy()));
        } else {
            cmd.arg(target);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("打开资源管理器失败：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if target.is_file() {
            cmd.arg("-R").arg(target);
        } else {
            cmd.arg(target);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("打开访达失败：{e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if target.is_dir() {
            target
        } else {
            target.parent().unwrap_or(target)
        };
        Command::new("xdg-open")
            .arg(dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("打开文件管理器失败：{e}"))?;
        Ok(())
    }
}

fn resolve_target_path(project_root: Option<&Path>, raw_path: &str) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        let path = project_root
            .map(Path::to_path_buf)
            .ok_or_else(|| "缺少要打开的目标路径".to_owned())?;
        if !path.exists() {
            return Err(format!("目标路径不存在：{}", path.display()));
        }
        return Ok(path);
    }
    crate::files::resolve_readable_path(project_root, trimmed)
}

pub fn open_target(
    editor_id: &str,
    project_root: Option<&Path>,
    raw_path: &str,
    line: Option<u32>,
    column: Option<u32>,
) -> Result<Value, String> {
    let id = editor_id.trim();
    if id.is_empty() {
        return Err("未指定编辑器".to_owned());
    }
    let target = resolve_target_path(project_root, raw_path)?;
    if id == "system" {
        open_in_system(&target)?;
        return Ok(json!({
            "ok": true,
            "editorId": "system",
            "editorName": "系统默认应用",
            "path": target.to_string_lossy(),
        }));
    }
    if id == "file-manager" {
        reveal_in_file_manager(&target)?;
        return Ok(json!({
            "ok": true,
            "editorId": "file-manager",
            "editorName": "文件管理器",
            "path": target.to_string_lossy(),
        }));
    }

    let editors = detect_editors(false);
    let editor = editors
        .iter()
        .find(|item| item.id == id)
        .cloned()
        .or_else(|| detect_editors(true).into_iter().find(|item| item.id == id))
        .ok_or_else(|| format!("未检测到已安装的编辑器：{id}"))?;

    let args = build_editor_args(editor.line_style, &target, target.is_file(), line, column);
    spawn_detached(&editor.command, &args)?;
    Ok(json!({
        "ok": true,
        "editorId": editor.id,
        "editorName": editor.name,
        "path": target.to_string_lossy(),
    }))
}

fn mime_to_ext(mime: &str) -> &'static str {
    match mime.trim().to_lowercase().as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        _ => "png",
    }
}

fn ext_to_image_mime(ext: &str) -> Option<&'static str> {
    match ext.trim().to_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

/// 读取本地图片文件并编码为 base64 data URL（供 Markdown 本地图片与灯箱预览/复制使用）。
pub fn read_local_image(
    project_root: Option<&Path>,
    raw_path: &str,
    project_only: bool,
) -> Result<Value, String> {
    let target = if project_only {
        match project_root {
            Some(root) => crate::files::resolve_inside(root, raw_path)?,
            None => resolve_target_path(None, raw_path)?,
        }
    } else {
        resolve_target_path(project_root, raw_path)?
    };
    if !target.is_file() {
        return Err("目标不是图片文件".to_owned());
    }
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .ok_or_else(|| "不支持的图片格式".to_owned())?;
    let mime = ext_to_image_mime(ext).ok_or_else(|| format!("不支持的图片格式：.{ext}"))?;
    let meta = target
        .metadata()
        .map_err(|e| format!("读取图片信息失败：{e}"))?;
    const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
    if meta.len() == 0 || meta.len() > MAX_IMAGE_BYTES {
        return Err("图片大小超出允许范围（最大 20 MB）".to_owned());
    }
    let bytes = std::fs::read(&target).map_err(|e| format!("读取图片失败：{e}"))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let data_url = format!("data:{mime};base64,{encoded}");
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "image".to_owned());
    let display_path = if project_only {
        project_root
            .map(|root| root.join(raw_path))
            .unwrap_or(target)
    } else {
        target
    };
    Ok(json!({
        "dataUrl": data_url,
        "mimeType": mime,
        // 对外保留项目路径，避免 Windows canonicalize 的扩展路径前缀污染 file URL。
        "path": display_path.to_string_lossy(),
        "name": name,
        "size": bytes.len(),
    }))
}

/// 把 base64 data URL 图片落盘到系统临时目录并用系统默认看图工具打开（供灯箱「打开原图」使用）。
pub fn open_data_image(data_url: &str, name_hint: Option<&str>) -> Result<Value, String> {
    let rest = data_url
        .trim()
        .strip_prefix("data:")
        .ok_or_else(|| "仅支持 data: 图片 URL".to_owned())?;
    let (meta, b64) = rest
        .split_once(";base64,")
        .ok_or_else(|| "图片数据格式无效".to_owned())?;
    if !meta.to_lowercase().starts_with("image/") {
        return Err("仅支持打开图片数据".to_owned());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("解码图片失败：{e}"))?;
    if bytes.is_empty() || bytes.len() > 32 * 1024 * 1024 {
        return Err("图片大小超出允许范围".to_owned());
    }
    let ext = mime_to_ext(meta);
    let dir = std::env::temp_dir().join("pideck-image-preview");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建预览目录失败：{e}"))?;
    let safe_stem: String = name_hint
        .unwrap_or("image")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(32)
        .collect();
    let stem = if safe_stem.is_empty() {
        "image"
    } else {
        &safe_stem
    };
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let file_path = dir.join(format!("{stem}-{ts}.{ext}"));
    std::fs::write(&file_path, &bytes).map_err(|e| format!("写入临时图片失败：{e}"))?;
    open_in_system(&file_path)?;
    Ok(json!({
        "ok": true,
        "path": file_path.to_string_lossy(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_line_and_column_args_per_editor_style() {
        let p = Path::new("/work/app/ui/Drawer.tsx");
        assert_eq!(
            build_editor_args(LineArgStyle::VscodeGoto, p, true, Some(42), Some(7)),
            vec!["--goto", "/work/app/ui/Drawer.tsx:42:7"]
        );
        assert_eq!(
            build_editor_args(LineArgStyle::VscodeGoto, p, true, Some(42), None),
            vec!["--goto", "/work/app/ui/Drawer.tsx:42"]
        );
        assert_eq!(
            build_editor_args(LineArgStyle::ColonSuffix, p, true, Some(12), Some(3)),
            vec!["/work/app/ui/Drawer.tsx:12:3"]
        );
        assert_eq!(
            build_editor_args(LineArgStyle::JetBrainsLine, p, true, Some(18), Some(5)),
            vec!["--line", "18", "/work/app/ui/Drawer.tsx"]
        );
        // 目录不拼行号参数
        assert_eq!(
            build_editor_args(
                LineArgStyle::VscodeGoto,
                Path::new("/work/app"),
                false,
                Some(10),
                None
            ),
            vec!["/work/app"]
        );
    }

    #[test]
    fn rejects_invalid_control_chars_and_missing_target() {
        assert!(resolve_target_path(None, "foo\nbar").is_err());
        assert!(resolve_target_path(None, "").is_err());
        assert!(resolve_target_path(None, "relative/path.ts").is_err());
    }

    #[test]
    fn scans_jetbrains_versioned_directories_newest_first() {
        let root = std::env::temp_dir().join(format!("pideck-jb-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("IntelliJ IDEA 2025.2/bin")).unwrap();
        std::fs::create_dir_all(root.join("IntelliJ IDEA 2026.1/bin")).unwrap();
        std::fs::write(root.join("IntelliJ IDEA 2025.2/bin/idea64.exe"), b"").unwrap();
        std::fs::write(root.join("IntelliJ IDEA 2026.1/bin/idea64.exe"), b"").unwrap();

        let found = scan_jetbrains_versioned_dirs(&root, &["IntelliJ IDEA"], "idea64.exe").unwrap();
        assert!(found.to_string_lossy().contains("2026.1"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn matches_short_registry_names_on_word_boundaries() {
        assert!(registry_name_matches("Winc", "winc"));
        assert!(registry_name_matches("Winc 0.3", "winc"));
        assert!(!registry_name_matches("WinCmd", "winc"));
        assert!(!registry_name_matches("Open Design", "openidea"));
        assert!(registry_name_matches("OpenIDEA", "openidea"));
        assert!(registry_name_matches(
            "Microsoft Visual Studio Code (User)",
            "visual studio code"
        ));
    }

    #[test]
    fn recovers_gui_exe_from_icon_and_uninstaller_siblings() {
        let root = std::env::temp_dir().join(format!("pideck-editor-sib-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("bin")).unwrap();
        let gui = root.join("winc.exe");
        let icon = root.join("winc.ico");
        let uninstaller = root.join("uninstall.exe");
        std::fs::write(&gui, b"").unwrap();
        std::fs::write(&icon, b"").unwrap();
        std::fs::write(&uninstaller, b"").unwrap();

        assert_eq!(
            sibling_gui_exe(&icon, &["winc.exe"]).as_deref(),
            Some(gui.as_path())
        );
        let quoted = format!("\"{}\" /S", uninstaller.display());
        let parsed = uninstall_executable(&quoted).unwrap();
        assert_eq!(
            sibling_gui_exe(&parsed, &["winc.exe"]).as_deref(),
            Some(gui.as_path())
        );
        assert!(uninstall_executable("").is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn upgrades_bin_cmd_shim_to_parent_gui_exe() {
        let root = std::env::temp_dir().join(format!("pideck-editor-shim-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("bin")).unwrap();
        let gui = root.join("winc.exe");
        let shim = root.join("bin").join("winc.cmd");
        std::fs::write(&gui, b"").unwrap();
        std::fs::write(&shim, b"").unwrap();

        assert_eq!(upgrade_win_cli_shim(shim, &["winc.exe"]), gui);
        let _ = std::fs::remove_dir_all(&root);
    }
}
