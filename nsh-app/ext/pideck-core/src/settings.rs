//! NSH 版 PiDeck 设置（独立于旧版 settings.json，只读复用旧版目录）。
//!
//! 包含全局偏好、ACP 工具登记与预设目录。所有写操作走 NSH 状态目录。

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

mod acp_discovery;
pub(crate) mod ai_plugins;
mod ui_plugins;
mod workbench_plugins;
pub(crate) use acp_discovery::preset_id;
pub use acp_discovery::{load_acp, migrate_legacy_acp};
pub(crate) use ui_plugins::{allows_records, valid_key as valid_plugin_key};

pub(crate) static SETTINGS_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub const SETTINGS_FILE: &str = "nsh-settings.json";

pub fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpToolConfig {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default = "default_protocol")]
    pub protocol: String,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default = "default_permission")]
    pub permission_level: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub default_model_id: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub homepage: Option<String>,
    #[serde(default)]
    pub created_at: f64,
}

pub fn supports_chat_protocol(protocol: &str) -> bool {
    matches!(protocol, "acp" | "codex-app-server")
}

fn default_protocol() -> String {
    "acp".to_owned()
}

fn default_permission() -> String {
    "bypass".to_owned()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsFile {
    /// UI language only; never changes agent prompts or session content.
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default = "default_backend")]
    pub default_backend: String,
    #[serde(default)]
    pub default_acp_tool_id: String,
    #[serde(default = "default_true")]
    pub acp_enabled: bool,
    #[serde(default)]
    pub acp_tools: Vec<AcpToolConfig>,
    #[serde(default)]
    legacy_acp_migrated: bool,
    #[serde(default)]
    hidden_acp_presets: Vec<String>,
    #[serde(default)]
    pub kimi_work_share_root: String,
    #[serde(default)]
    pub custom_pi_session_dir: String,
    /// pi 启动方式：auto（自动检测）/ native（本机自定义）/ wsl（WSL 内执行）。
    #[serde(default = "default_pi_runtime_mode")]
    pub pi_runtime_mode: String,
    /// 本机直接可执行文件路径，或 pi.cmd / pi.js 的路径。
    #[serde(default)]
    pub pi_executable_path: String,
    /// 使用 Node 启动 pi CLI 时的 Node 路径。
    #[serde(default)]
    pub pi_node_path: String,
    /// 使用 Node 启动 pi CLI 时的 cli.js 路径。
    #[serde(default)]
    pub pi_cli_path: String,
    /// WSL 发行版名称；为空时使用 WSL 默认发行版。
    #[serde(default)]
    pub pi_wsl_distro: String,
    /// WSL 内 pi 命令或绝对路径；为空时使用 pi。
    #[serde(default)]
    pub pi_wsl_executable_path: String,
    /// 内置主题：bright-white（默认亮白色）/ light（亮色）/ parchment（羊毛纸）/ spring-red（春节红）/ dark（暗色）。
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(
        default,
        deserialize_with = "deserialize_settings_category",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_settings_category: Option<String>,
    #[serde(default, deserialize_with = "ui_plugins::deserialize_prefs")]
    pub ui_plugin_prefs: ui_plugins::Prefs,
    #[serde(default, deserialize_with = "workbench_plugins::deserialize_profiles")]
    pub workspace_profiles: workbench_plugins::Profiles,
    #[serde(default, deserialize_with = "workbench_plugins::deserialize_values")]
    pub ui_plugin_values: workbench_plugins::PluginValues,
    #[serde(default, deserialize_with = "ai_plugins::deserialize")]
    pub ai_plugin_prefs: ai_plugins::Preferences,
    /// 用户收藏的模型键列表（格式：`provider/modelId`，保留收藏顺序）。
    #[serde(default)]
    pub favorite_models: Vec<String>,
    #[serde(default)]
    pub composer_metric: Option<String>,
    /// 默认外部编辑器 ID（空字符串表示自动使用检测到的首个编辑器）。
    #[serde(default)]
    pub default_editor_id: String,
    /// 打开文件/项目行为：`builtin`（内置分屏编辑器，默认）| `default`（直接用默认外部编辑器打开）| `ask`（每次打开时选择）。
    #[serde(default = "default_editor_open_mode")]
    pub editor_open_mode: String,
    /// 自动回收闲置的后台 pi 运行时以节省内存。
    #[serde(default = "default_true")]
    pub idle_runtime_auto_release: bool,
    /// 后台最多保留的闲置 pi 运行时数量（不含当前激活会话和正在生成的会话）。
    #[serde(default = "default_idle_runtime_keep_count")]
    pub idle_runtime_keep_count: u32,
    /// 后台闲置 pi 运行时自动释放的超时时间（分钟）。
    #[serde(default = "default_idle_runtime_timeout_min")]
    pub idle_runtime_timeout_min: u32,
    /// 是否在系统托盘常驻图标。
    #[serde(default = "default_true")]
    pub tray_enabled: bool,
    /// 点击关闭主窗口时是否隐藏到系统托盘而非退出应用。
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
}

fn default_language() -> String {
    "system".to_owned()
}

fn default_version() -> u32 {
    2
}
fn default_backend() -> String {
    "pi".to_owned()
}
fn default_true() -> bool {
    true
}
fn default_theme() -> String {
    "bright-white".to_owned()
}
fn settings_category(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| {
        matches!(
            *id,
            "general"
                | "plugins"
                | "models"
                | "resources"
                | "acp"
                | "network"
                | "memory"
                | "remote"
                | "imports"
                | "data"
                | "update"
                | "about"
                | "support"
        )
    })
}

// 无效的导航记录不应导致整份设置反序列化失败。
fn deserialize_settings_category<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<String>, D::Error> {
    Ok(settings_category(&Value::deserialize(d)?).map(str::to_owned))
}

fn default_editor_open_mode() -> String {
    "builtin".to_owned()
}
fn default_pi_runtime_mode() -> String {
    "auto".to_owned()
}
pub(crate) fn default_idle_runtime_keep_count() -> u32 {
    4
}
pub(crate) fn default_idle_runtime_timeout_min() -> u32 {
    30
}

pub fn normalize_idle_runtime_keep_count(raw: u32) -> u32 {
    raw.min(8)
}

pub fn normalize_idle_runtime_timeout_min(raw: u32) -> u32 {
    raw.clamp(1, 240)
}

pub fn normalize_editor_open_mode(raw: &str) -> &'static str {
    match raw.trim() {
        "ask" => "ask",
        "default" => "default",
        _ => "builtin",
    }
}

pub fn normalize_pi_runtime_mode(raw: &str) -> Result<&'static str, String> {
    match raw.trim() {
        "auto" => Ok("auto"),
        "native" => Ok("native"),
        "wsl" => Ok("wsl"),
        _ => Err("未知 pi 运行方式".to_owned()),
    }
}

/// 将设置更新中的 pi 运行时字段归一化到 SettingsFile；检测逻辑在 chat 域执行。
pub fn apply_pi_runtime_patch(settings: &mut SettingsFile, payload: &Value) -> Result<(), String> {
    if let Some(mode) = payload.get("piRuntimeMode").and_then(Value::as_str) {
        settings.pi_runtime_mode = normalize_pi_runtime_mode(mode)?.to_owned();
    }
    for (key, target) in [
        ("piExecutablePath", &mut settings.pi_executable_path),
        ("piNodePath", &mut settings.pi_node_path),
        ("piCliPath", &mut settings.pi_cli_path),
        ("piWslDistro", &mut settings.pi_wsl_distro),
        ("piWslExecutablePath", &mut settings.pi_wsl_executable_path),
    ] {
        if let Some(value) = payload.get(key).and_then(Value::as_str) {
            *target = value.trim().to_owned();
        }
    }
    Ok(())
}

pub fn normalize_theme(raw: &str) -> &'static str {
    ui_plugins::theme_choice(raw.trim()).unwrap_or("bright-white")
}

pub fn normalize_favorite_models(items: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for raw in items {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_owned()) {
            out.push(trimmed.to_owned());
        }
    }
    out
}

impl Default for SettingsFile {
    fn default() -> Self {
        Self {
            language: default_language(),
            version: default_version(),
            default_backend: "pi".to_owned(),
            default_acp_tool_id: String::new(),
            acp_enabled: true,
            acp_tools: Vec::new(),
            legacy_acp_migrated: false,
            hidden_acp_presets: Vec::new(),
            kimi_work_share_root: String::new(),
            custom_pi_session_dir: String::new(),
            pi_runtime_mode: default_pi_runtime_mode(),
            pi_executable_path: String::new(),
            pi_node_path: String::new(),
            pi_cli_path: String::new(),
            pi_wsl_distro: String::new(),
            pi_wsl_executable_path: String::new(),
            theme: default_theme(),
            last_settings_category: None,
            ui_plugin_prefs: BTreeMap::new(),
            workspace_profiles: Default::default(),
            ui_plugin_values: Default::default(),
            ai_plugin_prefs: Default::default(),
            favorite_models: Vec::new(),
            composer_metric: None,
            default_editor_id: String::new(),
            editor_open_mode: default_editor_open_mode(),
            idle_runtime_auto_release: true,
            idle_runtime_keep_count: default_idle_runtime_keep_count(),
            idle_runtime_timeout_min: default_idle_runtime_timeout_min(),
            tray_enabled: true,
            close_to_tray: true,
        }
    }
}

pub fn state_file(state_dir: &Path) -> PathBuf {
    state_dir.join(SETTINGS_FILE)
}

pub fn load(state_dir: &Path) -> SettingsFile {
    let path = state_file(state_dir);
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<SettingsFile>(&raw).ok())
        .map(|mut settings| {
            let prev_version = settings.version;
            settings.version = default_version();
            settings.theme = normalize_theme(&settings.theme).to_owned();
            settings.favorite_models = normalize_favorite_models(settings.favorite_models);
            settings.default_editor_id = settings.default_editor_id.trim().to_owned();
            settings.editor_open_mode =
                normalize_editor_open_mode(&settings.editor_open_mode).to_owned();
            // v1 未区分内置分屏与外部编辑器；未显式指定默认外部编辑器时升级为内置分屏编辑器。
            if prev_version < 2
                && settings.editor_open_mode == "default"
                && settings.default_editor_id.is_empty()
            {
                settings.editor_open_mode = "builtin".to_owned();
            }
            settings.pi_runtime_mode = normalize_pi_runtime_mode(&settings.pi_runtime_mode)
                .unwrap_or("auto")
                .to_owned();
            settings.pi_executable_path = settings.pi_executable_path.trim().to_owned();
            settings.pi_node_path = settings.pi_node_path.trim().to_owned();
            settings.pi_cli_path = settings.pi_cli_path.trim().to_owned();
            settings.pi_wsl_distro = settings.pi_wsl_distro.trim().to_owned();
            settings.pi_wsl_executable_path = settings.pi_wsl_executable_path.trim().to_owned();
            settings.idle_runtime_keep_count =
                normalize_idle_runtime_keep_count(settings.idle_runtime_keep_count);
            settings.idle_runtime_timeout_min =
                normalize_idle_runtime_timeout_min(settings.idle_runtime_timeout_min);
            settings
        })
        .unwrap_or_default()
}

pub fn save(state_dir: &Path, settings: &SettingsFile) -> Result<(), String> {
    save_json(state_dir, settings)
}

fn save_json(state_dir: &Path, settings: &impl Serialize) -> Result<(), String> {
    std::fs::create_dir_all(state_dir).map_err(|e| format!("创建设置目录失败: {e}"))?;
    let path = state_file(state_dir);
    let tmp = state_dir.join(format!("{SETTINGS_FILE}.{}.tmp", std::process::id()));
    let raw = serde_json::to_string_pretty(settings).map_err(|e| format!("序列化设置失败: {e}"))?;
    // 配置可能包含用户给 ACP 设置的环境变量，仅当前用户可读写。
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(&tmp)
        .and_then(|mut file| file.write_all(raw.as_bytes()))
        .map_err(|e| format!("写入设置临时文件失败: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("保存设置失败: {e}")
    })?;
    Ok(())
}

/// 内置 ACP agent 预设，与旧版 `src/shared/acpToolPresets.ts` 保持一致。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpPreset {
    pub id: &'static str,
    pub name: &'static str,
    pub command: &'static str,
    pub args: &'static [&'static str],
    pub protocol: &'static str,
    pub homepage: &'static str,
    /// `npm` 表示可一键安装；`manual` 表示只检测与引导。
    pub install_kind: &'static str,
    pub install_package: &'static str,
    pub permission_level: &'static str,
    pub description: &'static str,
}

use std::sync::OnceLock;
static PRESETS: OnceLock<Vec<AcpPreset>> = OnceLock::new();

pub fn presets() -> &'static [AcpPreset] {
    PRESETS
        .get_or_init(|| {
            vec![
                AcpPreset { id: "claude-agent", name: "Claude Agent", command: "npx", args: &["-y", "@agentclientprotocol/claude-agent-acp"], protocol: "acp", homepage: "https://github.com/agentclientprotocol/claude-agent-acp", install_kind: "npx", install_package: "@agentclientprotocol/claude-agent-acp", permission_level: "bypass", description: "ACP 官方 Claude Code 适配器，按需经 npx 下载" },
                AcpPreset { id: "codex", name: "Codex ACP", command: "npx", args: &["-y", "@agentclientprotocol/codex-acp"], protocol: "acp", homepage: "https://github.com/agentclientprotocol/codex-acp", install_kind: "npx", install_package: "@agentclientprotocol/codex-acp", permission_level: "bypass", description: "ACP 官方 Codex 适配器，复用本机 Codex 登录态" },
                AcpPreset { id: "gemini", name: "Gemini CLI", command: "gemini", args: &["--acp"], protocol: "acp", homepage: "https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md", install_kind: "npm", install_package: "@google/gemini-cli", permission_level: "bypass", description: "Google Gemini 官方 CLI 的 ACP 模式" },
                AcpPreset { id: "kimi", name: "Kimi CLI", command: "kimi", args: &["acp"], protocol: "acp", homepage: "https://github.com/moonshotai/kimi-code", install_kind: "npm", install_package: "@moonshot-ai/kimi-code", permission_level: "bypass", description: "Kimi Code CLI（需先在终端 kimi 中登录）" },
                AcpPreset { id: "qwen", name: "Qwen Code", command: "qwen", args: &["--acp"], protocol: "acp", homepage: "https://github.com/QwenLM/qwen-code", install_kind: "npm", install_package: "@qwen-code/qwen-code", permission_level: "bypass", description: "通义千问 Qwen Code CLI" },
                AcpPreset { id: "opencode", name: "OpenCode", command: "opencode", args: &["acp"], protocol: "acp", homepage: "https://opencode.ai/docs/cli/acp", install_kind: "npm", install_package: "opencode-ai", permission_level: "bypass", description: "OpenCode 终端 agent（需先 opencode auth login）" },
                AcpPreset { id: "codebuddy", name: "CodeBuddy", command: "npx", args: &["-y", "@tencent-ai/codebuddy-code", "--acp"], protocol: "acp", homepage: "https://codebuddy.ai/docs/cli/acp", install_kind: "npx", install_package: "@tencent-ai/codebuddy-code", permission_level: "bypass", description: "腾讯 CodeBuddy Code CLI" },
                AcpPreset { id: "minimax", name: "MiniMax Code", command: "npx", args: &["-y", "@minimax-ai/code", "acp"], protocol: "acp", homepage: "https://agent.minimax.io/docs/cli/integrations", install_kind: "npx", install_package: "@minimax-ai/code", permission_level: "bypass", description: "MiniMax Code 终端 agent" },
                AcpPreset { id: "mimo", name: "MiMo Code", command: "mimo", args: &["acp"], protocol: "acp", homepage: "https://github.com/XiaomiMiMo/MiMo-Code", install_kind: "npm", install_package: "@mimo-ai/cli", permission_level: "bypass", description: "小米 MiMo Code CLI" },
                AcpPreset { id: "copilot", name: "Copilot CLI", command: "copilot", args: &["--acp"], protocol: "acp", homepage: "https://github.com/github/copilot-cli", install_kind: "npm", install_package: "@github/copilot", permission_level: "bypass", description: "GitHub Copilot CLI" },
                AcpPreset { id: "kilo", name: "Kilo Code", command: "kilo", args: &["acp"], protocol: "acp", homepage: "https://github.com/Kilo-Org/kilocode", install_kind: "npm", install_package: "@kilocode/cli", permission_level: "bypass", description: "Kilo Code CLI" },
                AcpPreset { id: "cline", name: "Cline", command: "cline", args: &["--acp"], protocol: "acp", homepage: "https://github.com/cline/cline", install_kind: "npm", install_package: "cline", permission_level: "bypass", description: "Cline CLI" },
                AcpPreset { id: "cursor-agent", name: "Cursor Agent", command: "agent", args: &["acp"], protocol: "acp", homepage: "https://cursor.com/docs/cli/acp", install_kind: "manual", install_package: "", permission_level: "bypass", description: "Cursor 官方 CLI（官网脚本安装）" },
                AcpPreset { id: "antigravity", name: "Google Antigravity", command: "agy", args: &["acp"], protocol: "acp", homepage: "https://antigravity.google/docs/ide/extensions/acp/", install_kind: "manual", install_package: "", permission_level: "bypass", description: "Antigravity CLI，需先 agy acp --login" },
                AcpPreset { id: "qoder", name: "Qoder CLI", command: "qodercli", args: &["--acp", "--permission-mode", "bypass_permissions"], protocol: "acp", homepage: "https://docs.qoder.com/cli/acp", install_kind: "manual", install_package: "", permission_level: "bypass", description: "Qoder 全球版 CLI" },
                AcpPreset { id: "qoder-cn", name: "Qoder CLI CN", command: "qoderclicn", args: &["--acp", "--permission-mode", "bypass_permissions"], protocol: "acp", homepage: "https://docs.qoder.cn/cli/acp", install_kind: "manual", install_package: "", permission_level: "bypass", description: "Qoder 国内版 CLI" },
                AcpPreset { id: "omp", name: "oh-my-pi", command: "omp", args: &["--mode", "acp"], protocol: "acp", homepage: "https://github.com/can1357/oh-my-pi", install_kind: "manual", install_package: "", permission_level: "bypass", description: "oh-my-pi 的 ACP 模式" },
                AcpPreset { id: "codex-app-server", name: "Codex App Server", command: "codex", args: &["app-server"], protocol: "codex-app-server", homepage: "https://developers.openai.com/codex/app-server", install_kind: "manual", install_package: "", permission_level: "bypass", description: "Codex 原生 App Server，直接复用本机 codex 与登录态" },
            ]
        })
        .as_slice()
}

pub fn preset_by_id(id: &str) -> Option<&'static AcpPreset> {
    presets().iter().find(|p| p.id == id)
}

/// 在 PATH 中定位可直接启动的程序或 Windows 批处理入口。
pub fn resolve_executable(program: &str) -> Option<PathBuf> {
    let trimmed = program.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    let candidate = PathBuf::from(trimmed);
    if candidate.is_absolute() || trimmed.contains('\\') || trimmed.contains('/') {
        return find_with_ext(&candidate);
    }
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let base = dir.join(trimmed);
        if let Some(found) = find_with_ext(&base) {
            return Some(found);
        }
    }
    None
}

#[cfg(not(windows))]
fn find_with_ext(base: &Path) -> Option<PathBuf> {
    base.is_file().then(|| base.to_path_buf())
}

#[cfg(windows)]
fn find_with_ext(base: &Path) -> Option<PathBuf> {
    // npm 同时安装无扩展名的 Unix 脚本、.ps1 和 .cmd；前两者不能由 Command 直接启动。
    const EXTS: [&str; 4] = ["exe", "cmd", "bat", "com"];
    if base
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| EXTS.iter().any(|known| ext.eq_ignore_ascii_case(known)))
    {
        return base.is_file().then(|| base.to_path_buf());
    }
    EXTS.into_iter()
        .map(|ext| base.with_added_extension(ext))
        .find(|path| path.is_file())
}

pub fn tool_status(tool: &AcpToolConfig) -> (&'static str, String) {
    if tool.command.trim().eq_ignore_ascii_case("npx") {
        let npx = resolve_executable("npx");
        if npx.is_some() {
            return (
                "npx-ready",
                "npx 可用，首次运行时会按需下载适配器".to_owned(),
            );
        }
        return ("missing", "未找到 npx，请先安装 Node.js".to_owned());
    }
    match resolve_executable(&tool.command) {
        Some(path) => ("installed", path.to_string_lossy().into_owned()),
        None => ("missing", format!("未在 PATH 中找到 {}", tool.command)),
    }
}

pub fn preset_status(preset: &AcpPreset) -> (&'static str, String) {
    let tool = AcpToolConfig {
        default_model_id: String::new(),
        id: String::new(),
        name: preset.name.to_owned(),
        command: preset.command.to_owned(),
        args: preset.args.iter().map(|s| (*s).to_owned()).collect(),
        protocol: preset.protocol.to_owned(),
        env: BTreeMap::new(),
        permission_level: preset.permission_level.to_owned(),
        enabled: true,
        preset_id: Some(preset.id.to_owned()),
        homepage: Some(preset.homepage.to_owned()),
        created_at: 0.0,
    };
    tool_status(&tool)
}

pub fn preset_to_tool(preset: &AcpPreset) -> AcpToolConfig {
    AcpToolConfig {
        default_model_id: String::new(),
        id: format!("acp-{}", preset.id),
        name: preset.name.to_owned(),
        command: preset.command.to_owned(),
        args: preset.args.iter().map(|s| (*s).to_owned()).collect(),
        protocol: preset.protocol.to_owned(),
        env: BTreeMap::new(),
        permission_level: preset.permission_level.to_owned(),
        enabled: true,
        preset_id: Some(preset.id.to_owned()),
        homepage: Some(preset.homepage.to_owned()),
        created_at: now_ms(),
    }
}

pub fn presets_payload(settings: &SettingsFile) -> Value {
    let tools: Vec<Value> = presets()
        .iter()
        .map(|preset| {
            let (status, detail) = preset_status(preset);
            let added = settings
                .acp_tools
                .iter()
                .any(|tool| tool.preset_id.as_deref() == Some(preset.id));
            json!({
                "id": preset.id,
                "name": preset.name,
                "command": preset.command,
                "args": preset.args,
                "protocol": preset.protocol,
                "homepage": preset.homepage,
                "installKind": preset.install_kind,
                "installPackage": preset.install_package,
                "permissionLevel": preset.permission_level,
                "description": preset.description,
                "status": status,
                "statusDetail": detail,
                "added": added,
            })
        })
        .collect();
    json!({ "presets": tools })
}

pub fn sanitize_tool_input(
    name: &str,
    command: &str,
    args: &[String],
    protocol: &str,
    permission: &str,
) -> Result<(String, String, Vec<String>, String, String), String> {
    let name = name.trim();
    let command = command.trim().trim_matches('"');
    if name.is_empty() {
        return Err("工具名称不能为空".to_owned());
    }
    if command.is_empty() {
        return Err("启动命令不能为空".to_owned());
    }
    if command.contains('\n') || command.contains('\r') {
        return Err("启动命令不能包含换行".to_owned());
    }
    if args
        .iter()
        .any(|arg| arg.contains('\n') || arg.contains('\r'))
    {
        return Err("启动参数不能包含换行".to_owned());
    }
    let protocol = if protocol == "codex-app-server" {
        "codex-app-server"
    } else {
        "acp"
    };
    let permission = match permission {
        "read-only" | "ask" | "accept-edits" | "auto" | "bypass" => permission,
        _ => "bypass",
    };
    Ok((
        name.to_owned(),
        command.to_owned(),
        args.to_vec(),
        protocol.to_owned(),
        permission.to_owned(),
    ))
}

pub fn add_preset(state_dir: &Path, preset_id: &str) -> Result<Value, String> {
    let _guard = SETTINGS_WRITE.lock().unwrap();
    let preset = preset_by_id(preset_id).ok_or_else(|| format!("未知 ACP 预设：{preset_id}"))?;
    let mut settings = load(state_dir);
    if settings
        .acp_tools
        .iter()
        .any(|tool| tool.preset_id.as_deref() == Some(preset.id))
    {
        return Err(format!("预设 {} 已添加", preset.name));
    }
    let mut tool = preset_to_tool(preset);
    let mut id = tool.id.clone();
    let mut seq = 2;
    while settings.acp_tools.iter().any(|t| t.id == id) {
        id = format!("{}-{}", tool.id, seq);
        seq += 1;
    }
    tool.id = id;
    settings.acp_tools.push(tool.clone());
    save(state_dir, &settings)?;
    Ok(serde_json::to_value(&tool).unwrap_or(Value::Null))
}

pub fn add_custom(
    state_dir: &Path,
    name: &str,
    command: &str,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    permission: &str,
) -> Result<Value, String> {
    let _guard = SETTINGS_WRITE.lock().unwrap();
    let (name, command, args, protocol, permission) =
        sanitize_tool_input(name, command, &args, "acp", permission)?;
    let mut settings = load(state_dir);
    let mut seq = settings.acp_tools.len() + 1;
    let mut id = format!("custom-{seq}");
    while settings.acp_tools.iter().any(|t| t.id == id) {
        seq += 1;
        id = format!("custom-{seq}");
    }
    let tool = AcpToolConfig {
        default_model_id: String::new(),
        id,
        name,
        command,
        args,
        protocol,
        env,
        permission_level: permission,
        enabled: true,
        preset_id: None,
        homepage: None,
        created_at: now_ms(),
    };
    settings.acp_tools.push(tool.clone());
    save(state_dir, &settings)?;
    Ok(serde_json::to_value(&tool).unwrap_or(Value::Null))
}

pub fn update_tool(state_dir: &Path, payload: &Value) -> Result<Value, String> {
    let _guard = SETTINGS_WRITE.lock().unwrap();
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let mut settings = load(state_dir);
    let current = settings
        .acp_tool(id)
        .ok_or_else(|| format!("未找到 ACP 工具：{id}"))?;
    let name = payload
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(&current.name)
        .to_owned();
    let command = payload
        .get("command")
        .and_then(Value::as_str)
        .unwrap_or(&current.command)
        .to_owned();
    let args = payload
        .get("args")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect::<Vec<_>>()
        })
        .unwrap_or_else(|| current.args.clone());
    let protocol = payload
        .get("protocol")
        .and_then(Value::as_str)
        .unwrap_or(&current.protocol)
        .to_owned();
    let permission = payload
        .get("permissionLevel")
        .and_then(Value::as_str)
        .unwrap_or(&current.permission_level)
        .to_owned();
    let (name, command, args, protocol, permission) =
        sanitize_tool_input(&name, &command, &args, &protocol, &permission)?;
    let enabled = payload
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(current.enabled);
    let env = payload
        .get("env")
        .and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_owned())))
                .collect::<BTreeMap<_, _>>()
        })
        .unwrap_or_else(|| current.env.clone());
    let launch_changed = command != current.command
        || args != current.args
        || protocol != current.protocol
        || env != current.env;
    let default_model_id = match payload.get("defaultModelId") {
        Some(Value::String(id)) if id.len() <= 1024 && !id.chars().any(char::is_control) => {
            id.trim().to_owned()
        }
        Some(_) => return Err("无效的 ACP 默认模型".to_owned()),
        None if launch_changed => String::new(),
        None => current.default_model_id,
    };
    let updated = AcpToolConfig {
        default_model_id,
        id: current.id,
        name,
        command,
        args,
        protocol,
        env,
        permission_level: permission,
        enabled,
        preset_id: current.preset_id,
        homepage: current.homepage,
        created_at: current.created_at,
    };
    if let Some(tool) = settings.acp_tools.iter_mut().find(|t| t.id == id) {
        *tool = updated.clone();
    } else {
        settings.acp_tools.push(updated.clone());
    }
    if !updated.enabled && settings.default_acp_tool_id == updated.id {
        let fallback = settings
            .acp_tools
            .iter()
            .find(|tool| {
                tool.enabled && supports_chat_protocol(&tool.protocol) && tool.id != updated.id
            })
            .map(|tool| tool.id.clone());
        match fallback {
            Some(id) => {
                settings.default_acp_tool_id = id;
                if settings.default_backend == "acp" && !settings.acp_enabled {
                    settings.default_backend = "pi".to_owned();
                }
            }
            None => {
                settings.default_acp_tool_id.clear();
                if settings.default_backend == "acp" {
                    settings.default_backend = "pi".to_owned();
                }
            }
        }
    }
    save(state_dir, &settings)?;
    Ok(serde_json::to_value(&updated).unwrap_or(Value::Null))
}

pub fn remove_tool(state_dir: &Path, id: &str) -> Result<Value, String> {
    let _guard = SETTINGS_WRITE.lock().unwrap();
    let mut settings = load(state_dir);
    let tool = settings
        .acp_tool(id)
        .ok_or_else(|| format!("未找到 ACP 工具：{id}"))?;
    settings.hide_local(&tool);
    settings.acp_tools.retain(|tool| tool.id != id);
    if settings.default_acp_tool_id == id {
        settings.default_acp_tool_id.clear();
        settings.default_backend = "pi".to_owned();
    }
    save(state_dir, &settings)?;
    Ok(json!({ "ok": true }))
}

pub fn update_prefs(state_dir: &Path, payload: &Value) -> Result<Value, String> {
    let _guard = SETTINGS_WRITE.lock().unwrap();
    let mut settings = load(state_dir);
    if let Some(value) = payload.get("language") {
        let language = value
            .as_str()
            .filter(|s| matches!(*s, "system" | "zh-CN" | "en"))
            .ok_or("Unsupported interface language")?;
        settings.language = language.to_owned();
    }
    if let Some(tool_id) = payload.get("defaultAcpToolId").and_then(Value::as_str) {
        if tool_id.is_empty() {
            settings.default_acp_tool_id.clear();
            settings.default_backend = "pi".to_owned();
        } else {
            if !settings
                .acp_tool(tool_id)
                .is_some_and(|t| t.enabled && supports_chat_protocol(&t.protocol))
            {
                return Err("所选 ACP 工具不存在或未启用".to_owned());
            }
            settings.default_acp_tool_id = tool_id.to_owned();
        }
    }
    if let Some(backend) = payload.get("defaultBackend").and_then(Value::as_str) {
        if backend == "pi" {
            settings.default_backend = "pi".to_owned();
        } else if backend == "acp" {
            if settings.default_acp_tool_id.is_empty() {
                return Err("请先选择一个默认 ACP 工具".to_owned());
            }
            if !settings
                .acp_tool(&settings.default_acp_tool_id)
                .is_some_and(|t| t.enabled && supports_chat_protocol(&t.protocol))
            {
                return Err("默认 ACP 工具不可用，请重新选择".to_owned());
            }
            settings.default_backend = "acp".to_owned();
        } else {
            return Err("未知默认后端".to_owned());
        }
    }
    if let Some(enabled) = payload.get("acpEnabled").and_then(Value::as_bool) {
        settings.acp_enabled = enabled;
        // 配置不变量：关闭 ACP 时默认后端必须回退到 pi，否则下次新建会话会尝试拉起不可用的 ACP。
        if !enabled && settings.default_backend == "acp" {
            settings.default_backend = "pi".to_owned();
        }
    }
    if let Some(root) = payload.get("kimiWorkShareRoot").and_then(Value::as_str) {
        settings.kimi_work_share_root = root.trim().to_owned();
    }
    if let Some(dir) = payload.get("customPiSessionDir").and_then(Value::as_str) {
        settings.custom_pi_session_dir = dir.trim().to_owned();
    }
    apply_pi_runtime_patch(&mut settings, payload)?;
    if let Some(theme) = payload.get("theme").and_then(Value::as_str) {
        settings.theme = ui_plugins::theme_choice(theme.trim())
            .ok_or("未知主题标识")?
            .to_owned();
    }
    if let Some(value) = payload.get("lastSettingsCategory") {
        settings.last_settings_category =
            Some(settings_category(value).ok_or("未知设置分类")?.to_owned());
    }
    if let Some(prefs) = payload.get("uiPluginPrefs") {
        settings.ui_plugin_prefs = ui_plugins::parse_prefs(prefs)?;
    }
    if let Some(profiles) = payload.get("workspaceProfiles") {
        settings.workspace_profiles = workbench_plugins::parse_profiles(profiles)?;
    }
    if let Some(values) = payload.get("uiPluginValues") {
        settings.ui_plugin_values = settings.ui_plugin_values.merge(values)?;
    }
    if let Some(prefs) = payload.get("aiPluginPrefs") {
        settings.ai_plugin_prefs.patch(prefs)?;
    }
    if let Some(items) = payload.get("favoriteModels").and_then(Value::as_array) {
        let raw: Vec<String> = items
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
        settings.favorite_models = normalize_favorite_models(raw);
    }
    if let Some(metric) = payload.get("composerMetric").and_then(Value::as_str) {
        if !matches!(
            metric,
            "context" | "used" | "total" | "cache" | "speed" | "ttft" | "cost" | "ring"
        ) {
            return Err("未知常驻用量指标".to_owned());
        }
        settings.composer_metric = Some(metric.to_owned());
    }
    if let Some(editor_id) = payload.get("defaultEditorId").and_then(Value::as_str) {
        settings.default_editor_id = editor_id.trim().to_owned();
    }
    if let Some(open_mode) = payload.get("editorOpenMode").and_then(Value::as_str) {
        let trimmed = open_mode.trim();
        if !matches!(trimmed, "builtin" | "default" | "ask") {
            return Err("未知外部编辑器打开模式".to_owned());
        }
        settings.editor_open_mode = trimmed.to_owned();
    }
    if let Some(auto_release) = payload
        .get("idleRuntimeAutoRelease")
        .and_then(Value::as_bool)
    {
        settings.idle_runtime_auto_release = auto_release;
    }
    if let Some(keep_count) = payload.get("idleRuntimeKeepCount").and_then(Value::as_u64) {
        settings.idle_runtime_keep_count =
            normalize_idle_runtime_keep_count(keep_count.min(u32::MAX as u64) as u32);
    }
    if let Some(timeout_min) = payload.get("idleRuntimeTimeoutMin").and_then(Value::as_u64) {
        settings.idle_runtime_timeout_min =
            normalize_idle_runtime_timeout_min(timeout_min.min(u32::MAX as u64) as u32);
    }
    if let Some(tray_enabled) = payload.get("trayEnabled").and_then(Value::as_bool) {
        settings.tray_enabled = tray_enabled;
    }
    if let Some(close_to_tray) = payload.get("closeToTray").and_then(Value::as_bool) {
        settings.close_to_tray = close_to_tray;
    }
    save(state_dir, &settings)?;
    Ok(json!({ "ok": true, "settings": settings }))
}

/// 从旧版 PiDeck `settings.json` 读取 `acpTools` 的 id -> 显示名映射（只读），用于展示旧版 ACP 会话工具名。
pub fn legacy_acp_tool_names(legacy_root: &Path) -> HashMap<String, String> {
    let path = legacy_root.join("settings.json");
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return HashMap::new();
    };
    let Ok(value) = serde_json::from_str::<Value>(&raw) else {
        return HashMap::new();
    };
    let Some(items) = value.get("acpTools").and_then(Value::as_array) else {
        return HashMap::new();
    };
    let mut map = HashMap::new();
    for item in items {
        let Some(id) = item
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(name) = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        map.insert(id.to_owned(), name.to_owned());
    }
    map
}

pub fn tools_payload(settings: &SettingsFile, state_dir: &Path) -> Value {
    let tools: Vec<Value> = settings
        .acp_tools
        .iter()
        .map(|tool| {
            let (status, detail) = tool_status(tool);
            let mut value = serde_json::to_value(tool).unwrap_or_else(|_| json!({}));
            if let Some(obj) = value.as_object_mut() {
                obj.insert("status".to_owned(), json!(status));
                obj.insert("statusDetail".to_owned(), json!(detail));
                obj.insert(
                    "isDefault".to_owned(),
                    json!(tool.id == settings.default_acp_tool_id),
                );
                obj.insert(
                    "sessionPreview".to_owned(),
                    crate::acp::preview::for_tool(state_dir, tool),
                );
            }
            value
        })
        .collect();
    json!({
        "enabled": settings.acp_enabled,
        "defaultBackend": settings.default_backend,
        "defaultAcpToolId": settings.default_acp_tool_id,
        "tools": tools,
    })
}

pub fn settings_payload(state_dir: &Path, legacy_root: &Path) -> Value {
    let settings = load_acp(state_dir);
    let presets_payload_value = presets_payload(&settings);
    let acp_payload_value = tools_payload(&settings, state_dir);
    json!({
        "settings": {
            "language": settings.language,
            "version": settings.version,
            "defaultBackend": settings.default_backend,
            "defaultAcpToolId": settings.default_acp_tool_id,
            "acpEnabled": settings.acp_enabled,
            "kimiWorkShareRoot": settings.kimi_work_share_root,
            "customPiSessionDir": settings.custom_pi_session_dir,
            "piRuntimeMode": settings.pi_runtime_mode,
            "piExecutablePath": settings.pi_executable_path,
            "piNodePath": settings.pi_node_path,
            "piCliPath": settings.pi_cli_path,
            "piWslDistro": settings.pi_wsl_distro,
            "piWslExecutablePath": settings.pi_wsl_executable_path,
            "theme": settings.theme,
            "lastSettingsCategory": settings.last_settings_category,
            "uiPluginPrefs": settings.ui_plugin_prefs,
            "workspaceProfiles": settings.workspace_profiles,
            "uiPluginValues": settings.ui_plugin_values,
            "aiPluginPrefs": settings.ai_plugin_prefs,
            "aiPluginDefaults": crate::ai_workflows::default_prompts(),
            "favoriteModels": settings.favorite_models,
            "composerMetric": settings.composer_metric.as_deref().unwrap_or("context"),
            "defaultEditorId": settings.default_editor_id,
            "editorOpenMode": settings.editor_open_mode,
            "idleRuntimeAutoRelease": settings.idle_runtime_auto_release,
            "idleRuntimeKeepCount": settings.idle_runtime_keep_count,
            "idleRuntimeTimeoutMin": settings.idle_runtime_timeout_min,
            "trayEnabled": settings.tray_enabled,
            "closeToTray": settings.close_to_tray,
            "acpToolCount": settings.acp_tools.len(),
        },
        "paths": {
            "stateDir": state_dir.to_string_lossy(),
            "installDir": crate::paths::install_dir().to_string_lossy(),
            "piAgentDir": crate::paths::pi_agent_dir().to_string_lossy(),
            "settingsFile": state_file(state_dir).to_string_lossy(),
            "workspaceFile": state_dir.join("nsh-workspace.json").to_string_lossy(),
            "indexFile": state_dir.join("session-index.nsh.json").to_string_lossy(),
            "acpArchiveDir": state_dir.join("acp-sessions").to_string_lossy(),
            "importCatalogFile": state_dir.join("nsh-imports.json").to_string_lossy(),
            "importsDir": state_dir.join("imported-sessions").to_string_lossy(),
            "legacyDataDir": legacy_root.to_string_lossy(),
        },
        "uiPlugins": ui_plugins::discover(state_dir),
        "presets": presets_payload_value,
        "acp": acp_payload_value,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    pub(super) fn temp_state() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pideck-settings-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn last_settings_category_survives_reload_and_ignores_invalid_saved_values() {
        let dir = temp_state();
        assert_eq!(load(&dir).last_settings_category, None);
        update_prefs(&dir, &json!({ "lastSettingsCategory": "network" })).unwrap();
        update_prefs(&dir, &json!({ "theme": "dark" })).unwrap();
        assert!(update_prefs(&dir, &json!({ "lastSettingsCategory": "unknown" })).is_err());
        assert_eq!(
            settings_payload(&dir, &dir)["settings"]["lastSettingsCategory"],
            "network"
        );
        for invalid in [json!("removed"), json!(42)] {
            let raw = json!({ "theme": "dark", "lastSettingsCategory": invalid });
            fs::write(state_file(&dir), raw.to_string()).unwrap();
            let loaded = load(&dir);
            assert_eq!(loaded.last_settings_category, None);
            assert_eq!(loaded.theme, "dark");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn interface_language_is_validated_and_persisted() {
        let dir = temp_state();
        assert_eq!(load(&dir).language, "system");
        for language in ["en", "zh-CN", "system"] {
            let result = update_prefs(&dir, &json!({ "language": language })).unwrap();
            assert_eq!(result["settings"]["language"], language);
            assert_eq!(load(&dir).language, language);
            assert_eq!(
                settings_payload(&dir, &dir)["settings"]["language"],
                language
            );
        }
        let before = fs::read(state_file(&dir)).unwrap();
        for invalid in [json!("fr"), json!(null), json!(42)] {
            assert!(update_prefs(&dir, &json!({ "language": invalid, "theme": "dark" })).is_err());
            assert_eq!(fs::read(state_file(&dir)).unwrap(), before);
        }
        let legacy: SettingsFile = serde_json::from_value(json!({})).unwrap();
        assert_eq!(legacy.language, "system");
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn windows_skips_non_launchable_npx_shims_and_respects_explicit_extensions() {
        let dir = temp_state();
        let base = dir.join("npx");
        fs::write(&base, "#!/bin/sh\n").unwrap();
        fs::write(base.with_extension("ps1"), "").unwrap();
        assert_eq!(find_with_ext(&base), None);
        let cmd = base.with_extension("cmd");
        fs::write(&cmd, "").unwrap();
        assert_eq!(find_with_ext(&base).as_ref(), Some(&cmd));
        let exe = base.with_extension("exe");
        fs::write(&exe, "").unwrap();
        assert_eq!(find_with_ext(&base), Some(exe));
        assert_eq!(find_with_ext(&cmd), Some(cmd));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn acp_default_model_belongs_to_one_launch_configuration() {
        let dir = temp_state();
        let one = add_preset(&dir, "claude-agent").unwrap();
        let id = &one["id"];
        let two = add_custom(&dir, "Two", "node", vec![], BTreeMap::new(), "ask").unwrap();
        update_tool(&dir, &json!({"id":id,"defaultModelId":"vendor/m2"})).unwrap();
        update_tool(&dir, &json!({"id":id,"permissionLevel":"ask"})).unwrap();
        let tools = tools_payload(&load(&dir), &dir);
        assert_eq!(tools["tools"][0]["defaultModelId"], "vendor/m2");
        assert_eq!(tools["tools"][1]["id"], two["id"]);
        assert!(tools["tools"][1]["defaultModelId"].is_null());
        assert!(update_tool(&dir, &json!({"id":id,"defaultModelId":42})).is_err());
        for patch in [json!({"defaultModelId":""}), json!({"command":"other"})] {
            update_tool(&dir, &json!({"id":id,"defaultModelId":"m2"})).unwrap();
            let mut patch = patch;
            patch["id"] = id.clone();
            assert!(update_tool(&dir, &patch).unwrap()["defaultModelId"].is_null());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn disabling_acp_falls_back_to_pi_backend_and_persists() {
        let dir = temp_state();
        let tool = add_preset(&dir, "claude-agent").expect("add preset");
        let tool_id = tool["id"].as_str().unwrap().to_owned();
        update_prefs(
            &dir,
            &json!({ "defaultAcpToolId": tool_id, "acpEnabled": true }),
        )
        .unwrap();
        update_prefs(&dir, &json!({ "defaultBackend": "acp" })).unwrap();
        assert_eq!(load(&dir).default_backend, "acp");

        // 只传 acpEnabled=false 时，后端也必须自动回退到 pi，避免留下无法启动的配置。
        let payload = update_prefs(&dir, &json!({ "acpEnabled": false })).unwrap();
        assert_eq!(payload["settings"]["defaultBackend"], json!("pi"));
        let reloaded = load(&dir);
        assert_eq!(reloaded.default_backend, "pi");
        assert!(!reloaded.acp_enabled);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn backend_acp_requires_enabled_default_tool() {
        let dir = temp_state();
        assert!(update_prefs(&dir, &json!({ "defaultBackend": "acp" })).is_err());
        let tool = add_preset(&dir, "claude-agent").expect("add preset");
        let tool_id = tool["id"].as_str().unwrap().to_owned();
        assert!(update_prefs(&dir, &json!({ "defaultBackend": "acp" })).is_err());
        update_prefs(&dir, &json!({ "defaultAcpToolId": tool_id })).unwrap();
        update_prefs(&dir, &json!({ "defaultBackend": "acp" })).unwrap();
        assert_eq!(load(&dir).default_backend, "acp");
        // 禁用默认工具且没有备选工具时，后端回退到 pi。
        update_tool(&dir, &json!({ "id": tool_id, "enabled": false })).unwrap();
        let reloaded = load(&dir);
        assert_eq!(reloaded.default_backend, "pi");
        assert!(reloaded.default_acp_tool_id.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn composer_metric_is_global_and_validated() {
        let dir = temp_state();
        let read = || settings_payload(&dir, &dir)["settings"]["composerMetric"].clone();
        assert_eq!(read(), "context");
        update_prefs(&dir, &json!({ "composerMetric": "ttft" })).unwrap();
        assert!(update_prefs(&dir, &json!({ "composerMetric": "invalid" })).is_err());
        assert_eq!(read(), "ttft");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn favorite_models_persist_and_deduplicate() {
        let dir = temp_state();
        let payload = update_prefs(
            &dir,
            &json!({ "favoriteModels": [" openai/gpt-5.4 ", "", "deepseek/deepseek-v4", "openai/gpt-5.4"] }),
        )
        .unwrap();
        assert_eq!(
            payload["settings"]["favoriteModels"],
            json!(["openai/gpt-5.4", "deepseek/deepseek-v4"])
        );
        let reloaded = load(&dir);
        assert_eq!(
            reloaded.favorite_models,
            vec![
                "openai/gpt-5.4".to_owned(),
                "deepseek/deepseek-v4".to_owned()
            ]
        );
        let view = settings_payload(&dir, &dir);
        assert_eq!(
            view["settings"]["favoriteModels"],
            json!(["openai/gpt-5.4", "deepseek/deepseek-v4"])
        );
        let cleared = update_prefs(&dir, &json!({ "favoriteModels": [] })).unwrap();
        assert_eq!(cleared["settings"]["favoriteModels"], json!([]));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn external_editor_preferences_persist_and_validate() {
        let dir = temp_state();
        assert_eq!(load(&dir).default_editor_id, "");
        assert_eq!(load(&dir).editor_open_mode, "builtin");

        let updated = update_prefs(
            &dir,
            &json!({ "defaultEditorId": "cursor", "editorOpenMode": "ask" }),
        )
        .unwrap();
        assert_eq!(updated["settings"]["defaultEditorId"], json!("cursor"));
        assert_eq!(updated["settings"]["editorOpenMode"], json!("ask"));
        assert!(update_prefs(&dir, &json!({ "editorOpenMode": "invalid" })).is_err());

        let reloaded = load(&dir);
        assert_eq!(reloaded.default_editor_id, "cursor");
        assert_eq!(reloaded.editor_open_mode, "ask");
        let view = settings_payload(&dir, &dir);
        assert_eq!(view["settings"]["defaultEditorId"], json!("cursor"));
        assert_eq!(view["settings"]["editorOpenMode"], json!("ask"));

        let back_to_default = update_prefs(&dir, &json!({ "editorOpenMode": "default" })).unwrap();
        assert_eq!(
            back_to_default["settings"]["editorOpenMode"],
            json!("default")
        );
        assert_eq!(load(&dir).editor_open_mode, "default");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn idle_runtime_preferences_default_clamp_and_persist() {
        let dir = temp_state();
        let initial = load(&dir);
        assert!(initial.idle_runtime_auto_release);
        assert_eq!(initial.idle_runtime_keep_count, 4);
        assert_eq!(initial.idle_runtime_timeout_min, 30);

        let missing: SettingsFile = serde_json::from_value(json!({})).unwrap();
        assert_eq!(missing.idle_runtime_keep_count, 4);
        assert_eq!(missing.idle_runtime_timeout_min, 30);

        update_prefs(
            &dir,
            &json!({ "idleRuntimeKeepCount": 1, "idleRuntimeTimeoutMin": 10 }),
        )
        .unwrap();
        let saved = load(&dir);
        assert_eq!(saved.idle_runtime_keep_count, 1);
        assert_eq!(saved.idle_runtime_timeout_min, 10);

        let updated = update_prefs(
            &dir,
            &json!({
                "idleRuntimeAutoRelease": false,
                "idleRuntimeKeepCount": 99,
                "idleRuntimeTimeoutMin": 0
            }),
        )
        .unwrap();
        assert_eq!(updated["settings"]["idleRuntimeAutoRelease"], json!(false));
        assert_eq!(updated["settings"]["idleRuntimeKeepCount"], json!(8));
        assert_eq!(updated["settings"]["idleRuntimeTimeoutMin"], json!(1));

        let reloaded = load(&dir);
        assert!(!reloaded.idle_runtime_auto_release);
        assert_eq!(reloaded.idle_runtime_keep_count, 8);
        assert_eq!(reloaded.idle_runtime_timeout_min, 1);

        let view = settings_payload(&dir, &dir);
        assert_eq!(view["settings"]["idleRuntimeAutoRelease"], json!(false));
        assert_eq!(view["settings"]["idleRuntimeKeepCount"], json!(8));
        assert_eq!(view["settings"]["idleRuntimeTimeoutMin"], json!(1));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pi_runtime_preferences_validate_and_persist() {
        let dir = temp_state();
        let initial = load(&dir);
        assert_eq!(initial.pi_runtime_mode, "auto");
        assert!(initial.pi_executable_path.is_empty());

        let updated = update_prefs(
            &dir,
            &json!({
                "piRuntimeMode": "native",
                "piExecutablePath": "  C:\\tools\\pi.exe  ",
                "piNodePath": " C:\\node\\node.exe ",
                "piCliPath": " C:\\pi\\cli.js ",
                "piWslDistro": " Ubuntu-24.04 ",
                "piWslExecutablePath": " /usr/local/bin/pi "
            }),
        )
        .unwrap();
        assert_eq!(updated["settings"]["piRuntimeMode"], json!("native"));
        assert_eq!(
            updated["settings"]["piExecutablePath"],
            json!("C:\\tools\\pi.exe")
        );
        assert_eq!(
            updated["settings"]["piNodePath"],
            json!("C:\\node\\node.exe")
        );
        assert_eq!(updated["settings"]["piCliPath"], json!("C:\\pi\\cli.js"));
        assert_eq!(updated["settings"]["piWslDistro"], json!("Ubuntu-24.04"));
        assert_eq!(
            updated["settings"]["piWslExecutablePath"],
            json!("/usr/local/bin/pi")
        );
        assert!(update_prefs(&dir, &json!({ "piRuntimeMode": "invalid" })).is_err());

        let reloaded = load(&dir);
        assert_eq!(reloaded.pi_runtime_mode, "native");
        assert_eq!(reloaded.pi_wsl_distro, "Ubuntu-24.04");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tray_preferences_default_and_persist() {
        let dir = temp_state();
        let initial = load(&dir);
        assert!(initial.tray_enabled);
        assert!(initial.close_to_tray);

        let missing: SettingsFile = serde_json::from_value(json!({})).unwrap();
        assert!(missing.tray_enabled);
        assert!(missing.close_to_tray);

        let updated =
            update_prefs(&dir, &json!({ "trayEnabled": false, "closeToTray": false })).unwrap();
        assert_eq!(updated["settings"]["trayEnabled"], json!(false));
        assert_eq!(updated["settings"]["closeToTray"], json!(false));

        let reloaded = load(&dir);
        assert!(!reloaded.tray_enabled);
        assert!(!reloaded.close_to_tray);

        let view = settings_payload(&dir, &dir);
        assert_eq!(view["settings"]["trayEnabled"], json!(false));
        assert_eq!(view["settings"]["closeToTray"], json!(false));

        let restored =
            update_prefs(&dir, &json!({ "trayEnabled": true, "closeToTray": true })).unwrap();
        assert_eq!(restored["settings"]["trayEnabled"], json!(true));
        assert_eq!(restored["settings"]["closeToTray"], json!(true));
        let _ = fs::remove_dir_all(&dir);
    }
}
