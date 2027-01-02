import { tr, LANGUAGE_OPTIONS, normalizeLanguage } from './i18n';
import { dialogAnimation, tabTransition } from "./plugins/motion";
import { computed, effect, Image, List, platform, reduceMotion, Scroll, signal, Text, View, windowSize } from "nsh";
import { Dialog, Input, Popover, Progress, Tab, Tabs } from "nsh/base";
import { Toggle } from "./SettingsToggle";
import { ComputerSettings } from "./ComputerUse";
import { Application, FileDialog } from "nsh/desktop";
import appIcon from "../assets/pideck-app-icon.png";
import { Icon } from "./icon";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CloudDownload,
  Cpu,
  ExternalLink,
  FolderOpen,
  Globe,
  History,
  Heart,
  Info,
  MonitorSmartphone,
  Moon,
  Bookmark,
  PackageCheck,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Wrench,
  X,
} from "nsh-icon-lucide";
import type {
  AcpDiscoveryResponse,
  AcpImportReport,
  AcpPresetInfo,
  AcpToolInfo,
  AppDirectoryKind,
  ImportReport,
  ImportScanResponse,
  ImportSessionSummary,
  ImportsSourcesResponse,
  PiCandidate,
  PiRuntimeMode,
  PiStatus,
} from "./api";
import { supportsChatAcpProtocol } from "./api";
import { orderedAcpTools } from "./acpToolOrder";
import { UpdateSourceSettings } from "./UpdateSourceSettings";
import { NSH_KNOWN_ISSUES_URL, nshFeedbackUrl } from "./nshFeedback";
import { DEFAULT_RELEASE_SOURCE, UPDATE_SOURCE_NAMES, updateFeeds } from "./updateSources";
import type { Palette } from "./theme";
import { BackgroundSettings } from "./plugins/BackgroundSettings";
import { CONTROL, GAP, SPACE, RADIUS, TYPE, EASE_OUT, FONT_MONO, FONT_SANS, THEME_OPTIONS, relTime, tailPath, themeOption } from "./theme";
import type { SettingsCategory as Category, Workbench } from "./workbench";
import { Spinner, tip } from "./widgets";
import { SupportAuthor } from "./Commerce";
import { ModelSettingsSection } from "./ModelSettingsSection";
import { Btn, Card, inputStyle, multilineInputStyle, Row } from "./SettingsControls";
import { PiResources } from "./PiResources";
import { NetworkSettings } from "./NetworkSettings";
import { ConfigSync } from "./ConfigSync";
import { MemorySettings } from "./MemorySettings";
import { RemoteSettings } from "./RemoteSettings";
import { PluginSettings, pluginCopy } from "./plugins/PluginSettings";
import { remoteCopy } from "./remoteCopy";
import type { remoteApi } from "./remoteApi";

const SETTINGS_PAGE = { padding: SPACE.xl, gap: GAP.region } as const;
const CATEGORIES: { id: Category; label: string; icon: any; hint: string; title: string; subtitle: string }[] = [
  { id: "general", label: "通用", icon: Settings, hint: "默认后端、外部编辑器、外观与 ACP", title: "通用", subtitle: "默认聊天后端、外部编辑器与全局偏好" },
  { id: "plugins", icon: Sparkles,
    get label() { return pluginCopy.category.label; }, get hint() { return pluginCopy.category.hint; },
    get title() { return pluginCopy.category.title; }, get subtitle() { return pluginCopy.category.subtitle; } },
  { id: "models", label: "模型与供应商", icon: Cpu, hint: "配置模型供应商、API 密钥、模型参数与默认模型", title: "模型与供应商", subtitle: "管理 pi 供应商、API 密钥、自定义模型与默认偏好" },
  { id: "resources", icon: PackageCheck, label: "MCP 与扩展", title: "MCP 与扩展", hint: "配置 MCP 服务、Pi 扩展、技能和提示词", subtitle: "本机 Pi 用户配置 · 重新启动 Agent 后生效，项目配置可能覆盖这些设置" },
  { id: "acp", label: "ACP 工具", icon: Terminal, hint: "管理 ACP 代理、预设与权限", title: "ACP 工具", subtitle: "连接外部 Agent Client Protocol 代理，或添加自定义 CLI" },
  { id: "network", label: "网络", icon: Globe, title: "网络", hint: "管理代理、绕过规则与连接测试", subtitle: "配置 Agent 和应用的网络连接" },
  { id: "memory", icon: Bookmark, label: "记忆", hint: "跨后端共享偏好与项目约定", title: "记忆", subtitle: "管理 Pi 与所有 ACP 工具共享的本地记忆" },
  { id: "remote", icon: MonitorSmartphone,
    get label() { return remoteCopy.category.label; }, get hint() { return remoteCopy.category.hint; },
    get title() { return remoteCopy.category.title; }, get subtitle() { return remoteCopy.category.subtitle; } },
  { id: "imports", label: "会话导入", icon: Archive, hint: "从外部工具导入历史会话", title: "会话导入", subtitle: "只读扫描外部工具会话，导入后可在 PiDeck 中继续浏览与搜索" },
  { id: "data", label: "数据与索引", icon: History, hint: "会话索引与本地数据目录", title: "数据与索引", subtitle: "后台内容索引、额外会话目录与本地存储位置" },
  { id: "update", label: "软件更新", icon: CloudDownload, hint: "检查更新与管理发布通道", title: "软件更新", subtitle: "检查 PiDeck 更新，管理发布通道和自动更新偏好" },
  { id: "about", label: "关于", icon: Info, hint: "版本与工作台信息", title: "关于", subtitle: "版本信息与运行环境" },
  { id: "support", label: "支持作者", icon: Heart, hint: "请作者喝杯咖啡", title: "支持作者", subtitle: "自愿打赏，不影响功能使用，也不会增加模型余额" },
];

const PERMISSION_OPTIONS: { value: string; label: string; short: string; hint: string }[] = [
  { value: "bypass", label: "跳过审批", short: "跳过审批", hint: "自动允许新的 ACP 工具审批请求" },
  { value: "ask", label: "默认", short: "默认", hint: "遇到审批请求时停下来由你确认" },
  { value: "read-only", label: "只读", short: "只读", hint: "自动拒绝 ACP 工具审批请求" },
  { value: "accept-edits", label: "接受编辑", short: "接受编辑", hint: "请代理自动接受编辑，其他审批仍由你确认" },
  { value: "auto", label: "自动", short: "自动", hint: "由代理判断权限，仍有审批请求时由你确认" },
];

const SOURCE_STATUS: Record<string, { label: string; tone: "neutral" | "success" | "warning" | "danger" | "info" | "outline" }> = {
  installed: { label: "已安装", tone: "success" },
  "npx-ready": { label: "npx 就绪", tone: "info" },
  missing: { label: "未找到", tone: "outline" },
  unknown: { label: "未知", tone: "outline" },
};

function errText(error: unknown): string {
  if (error instanceof Error) return error.message;
  const text = String(error ?? "");
  return text.replace(/^Error:\s*/i, "");
}

function bytesText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return tr("未知大小");
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function dialogStyle(p: Palette, viewport: { width: number; height: number }) {
  const vw = viewport.width > 0 ? viewport.width : 1440;
  const vh = viewport.height > 0 ? viewport.height : 900;
  const width = Math.min(1220, Math.max(320, Math.round(vw - 80)));
  const height = Math.min(820, Math.max(320, Math.round(vh - 64)));
  return {
    width,
    height,
    alignSelf: "center" as const,
    marginHorizontal: "auto" as const,
    marginVertical: "auto" as const,
    backgroundColor: p.paper,
    borderWidth: 1,
    borderColor: p.hairlineStrong,
    borderRadius: 16,
    borderCurve: "continuous" as const,
    overflow: "hidden" as const,
    boxShadow: p.shadowModal,
  };
}

function PiProgress(props: { p: Palette; started: number }) {
  const elapsed = () => Math.max(0, Math.floor((Date.now() - props.started) / 1000));
  const seconds = signal(elapsed());
  effect(() => {
    if (!reduceMotion()) return;
    const timer = setInterval(() => seconds.set(elapsed()), 1000);
    return () => clearInterval(timer);
  });
  return (
    <If when={reduceMotion()} else={<Spinner p={props.p} size={13} />}>
      <Text style={{ fontSize: 11.5, lineHeight: 15, color: props.p.graphite }}>{tr("%{seconds} 秒", { seconds: seconds() })}</Text>
    </If>
  );
}

function SectionTitle(props: { p: Palette; title: string; desc?: string; right?: any }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: GAP.group, marginBottom: GAP.group }}>
      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
        <Text style={{ fontSize: TYPE.body, lineHeight: 20, fontWeight: 600, letterSpacing: -0.1, color: props.p.inkStrong, fontFamily: FONT_SANS }}>{tr(props.title)}</Text>
        {props.desc ? <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: props.p.graphite, fontFamily: FONT_SANS }}>{tr(props.desc)}</Text> : null}
      </View>
      {props.right ?? null}
    </View>
  );
}

function AcpModelPicker(props: { p: Palette; tool: AcpToolInfo; disabled: boolean; onChange: (id: string) => void }) {
  const { p } = props;
  const open = signal(false);
  const search = signal("");
  const width = CONTROL.md * 12;
  const models = () => props.tool.sessionPreview?.models ?? [];
  const selected = () => props.tool.defaultModelId || "";
  const follow = () => tr("跟随工具默认");
  const title = computed(() => selected() ? models().find(m => m.id === selected())?.name || selected() : follow());
  const options = computed(() => {
    const query = search().trim().toLowerCase();
    if (!query) return [{ id: "", name: follow(), provider: "" }, ...models()];
    return models().filter(m => `${m.name} ${m.id} ${m.provider} ${m.providerName ?? ""}`.toLowerCase().includes(query));
  });
  const row = { flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.sm } as const;
  const text = { flex: 1, minWidth: 0, fontSize: TYPE.caption, color: p.charcoal, numberOfLines: 1, textOverflow: "ellipsis" } as const;

  function setOpen(next: boolean) {
    if (next && props.disabled) return;
    open.set(next);
    if (!next) search.set("");
  }

  function choose(id: string) {
    if (props.disabled) return;
    setOpen(false);
    if (id !== selected()) props.onChange(id);
  }

  return (
    <Popover open={open()} placement="bottom" align="start" offset={SPACE.xs} margin={SPACE.md}
      closeOnEscape closeOnPressOutside onOpenChange={({ open }) => setOpen(open)}
      popupStyle={{ width, backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairlineStrong,
        borderRadius: RADIUS.panel, boxShadow: p.shadowPopover, overflow: "hidden" }}
      trigger={
        <View role="button" accessible focusable accessibilityLabel={tr("选择 %{name} 的默认模型", { name: props.tool.name })}
          tooltip={tip(p, [title(), selected()].filter(Boolean).join("\n"))}
          style={{ ...row, width, height: CONTROL.sm, borderRadius: RADIUS.control, borderWidth: 1,
            borderColor: open() ? p.accentBorder : p.hairlineStrong, backgroundColor: open() ? p.accentSoft : p.canvas,
            opacity: props.disabled ? 0.45 : 1 }} hoverStyle={{ borderColor: p.hairlineBold }}>
          <Text style={text}>{title()}</Text>
          <Icon icon={ChevronDown} size={TYPE.caption} style={{ color: p.graphite }} />
        </View>
      }>
      <If when={open()}>
        {() => (
          <View>
            <View style={{ ...row, height: CONTROL.lg, borderBottomWidth: 1, borderBottomColor: p.hairline }}>
              <Icon icon={Search} size={TYPE.control} style={{ color: p.graphite }} />
              <Input autoFocus accessibilityLabel={tr("搜索默认模型")} placeholder={tr("搜索模型或供应商…")}
                value={search()} onChange={({ value }) => search.set(value)}
                onSubmit={() => { if (search().trim() && options().length === 1) choose(options()[0].id); }}
                style={{ flex: 1, height: CONTROL.sm, fontSize: TYPE.caption, color: p.inkStrong, placeholderColor: p.graphite, backgroundColor: "transparent" }} />
            </View>
            <Scroll style={{ maxHeight: CONTROL.md * 7 }}>
              <View style={{ padding: SPACE.xs }}>
                <If when={!options().length}>
                  <Text style={{ padding: SPACE.md, fontSize: TYPE.caption, color: p.graphite }}>{tr("没有匹配的模型")}</Text>
                </If>
                <List viewport="parent" estimatedItemSize={CONTROL.md} each={options()} keyExtractor={m => `${m.provider}:${m.id}`}>
                  {(item) => {
                    const active = () => item().id === selected();
                    return (
                      <View role="button" accessible focusable onPress={() => choose(item().id)}
                        accessibilityLabel={item().id ? tr("设默认模型 %{model}", { model: item().id }) : follow()}
                        tooltip={tip(p, [item().name, item().id].filter(Boolean).join("\n"))}
                        style={{ ...row, height: CONTROL.md, borderRadius: RADIUS.control, backgroundColor: active() ? p.accentSoft : "transparent" }}
                        hoverStyle={{ backgroundColor: p.ashHover }}>
                        <Text style={text}>{item().name || item().id}</Text>
                        <If when={active()}><Icon icon={Check} size={TYPE.body} style={{ color: p.ink }} /></If>
                      </View>
                    );
                  }}
                </List>
              </View>
            </Scroll>
          </View>
        )}
      </If>
    </Popover>
  );
}

function PermissionChips(props: { p: Palette; presetId?: string | null; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const p = props.p;
  const current = () => props.value;
  const available = (level: string) => {
    if (level === current() || props.presetId === "codebuddy" || props.presetId === "claude-agent") return true;
    if (level === "accept-edits") return props.presetId === "antigravity";
    if (level === "auto") return props.presetId === "codex";
    return true;
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
      {PERMISSION_OPTIONS.map((opt) => (
        <If when={available(opt.value)}>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel={tr("权限 %{label}", { label: tr(opt.label) })}
          testID={`acp-permission-${opt.value}${current() === opt.value ? "-selected" : ""}`}
          tooltip={tip(p, tr(opt.hint))}
          onPress={() => {
            if (!props.disabled && current() !== opt.value) props.onChange(opt.value);
          }}
          style={{
            paddingHorizontal: SPACE.sm,
            paddingVertical: SPACE.xs,
            borderRadius: 5,
            backgroundColor: current() === opt.value ? p.ink : "transparent",
            borderWidth: 1,
            borderColor: current() === opt.value ? p.ink : p.hairline,
          }}
        >
          <Text style={{ fontSize: 11, lineHeight: 14, color: current() === opt.value ? p.paper : p.graphite }}>
            {tr(opt.short)}
          </Text>
        </View>
        </If>
      ))}
    </View>
  );
}

function StatusPill(props: { p: Palette; status: string; label?: string }) {
  const p = props.p;
  const info = SOURCE_STATUS[props.status] ?? { label: props.status || "未知", tone: "outline" as const };
  const fg = info.tone === "success" ? p.success : info.tone === "info" ? p.info : info.tone === "danger" ? p.danger : info.tone === "warning" ? p.warning : p.graphite;
  const bg = info.tone === "success" ? p.successBg : info.tone === "info" ? "rgba(29,78,216,0.08)" : info.tone === "danger" ? p.dangerBg : info.tone === "warning" ? p.warningBg : p.ash;
  return (
    <View style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 999, backgroundColor: bg, flexShrink: 0 }}>
      <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 500, color: fg }}>{props.label ? tr(props.label) : tr(info.label)}</Text>
    </View>
  );
}

function ImportStatusPill(props: { p: Palette; status: string }) {
  const p = props.p;
  const map: Record<string, { label: string; fg: string; bg: string }> = {
    new: { label: "新增", fg: p.info, bg: "rgba(29,78,216,0.08)" },
    current: { label: "已是最新", fg: p.success, bg: p.successBg },
    outdated: { label: "有更新", fg: p.warning, bg: p.warningBg },
  };
  const info = () => map[props.status] ?? { label: "已导入", fg: p.graphite, bg: p.ash };
  return (
    <View style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 999, backgroundColor: info().bg, flexShrink: 0 }}>
      <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 500, color: info().fg }}>{tr(info().label)}</Text>
    </View>
  );
}

export function SettingsModal(props: { wb: Workbench; p: Palette; scheme: "light" | "dark"; remote?: typeof remoteApi; takeReviewGrant?: () => string | undefined }) {
  const wb = props.wb;
  const p = props.p;
  const scheme = props.scheme;
  const api = wb.api;
  const close = () => wb.settingsOpen.set(false);

  const category = wb.settingsCategory;
  const categoryOpacity = tabTransition(wb, category);
  const acpTab = signal<"tools" | "presets">("tools");
  const busy = signal("");
  const piModeDraft = signal<PiRuntimeMode>("auto");
  const piExeDraft = signal("");
  const piNodeDraft = signal("");
  const piCliDraft = signal("");
  const piDistroDraft = signal("");
  const piWslDraft = signal("");
  const piAdvancedOpen = signal(false);
  const piCheck = signal<"scan" | "validate" | null>(null);
  const piDetectBusy = () => piCheck() !== null;
  const piScanning = () => wb.piScanStarted() !== null;
  const draftStatus = signal<PiStatus | null>(null);
  const piStatus = () => draftStatus() ?? wb.pi();
  const piChecking = () => piCheck() === "validate" || (!piStatus() && piScanning());
  const piCandidates = () => wb.piDiscovery()?.candidates ?? [];
  const piWslDistros = () => wb.piDiscovery()?.wslDistros ?? piStatus()?.wslDistros ?? [];
  const notice = signal<{ text: string; tone: "success" | "danger" | "info"; action?: string } | null>(null);
  const toolNotice = () => category() === "acp" && acpTab() === "tools" && notice()?.tone === "success";
  const restartConfirm = signal(false);

  const editId = signal("");
  const editName = signal("");
  const editCommand = signal("");
  const editArgs = signal("");
  const confirmRemove = signal("");

  const addingCustom = signal(false);
  const customName = signal("");
  const customCommand = signal("");
  const customArgs = signal("");
  const customPermission = signal("bypass");
  const presetQuery = signal("");

  const importSources = signal<ImportsSourcesResponse | null>(null);
  const importSource = signal("codex");
  const importProjectId = signal(wb.selectedProjectId() ?? wb.chatProjectId() ?? wb.projects()[0]?.id ?? "");
  const scanState = signal<ImportScanResponse | null>(null);
  const scanBusy = signal(false);
  const selectedPaths = signal<string[]>([]);
  const selectedPathSet = computed(() => new Set(selectedPaths()));
  const importReport = signal<ImportReport | null>(null);
  const importBusy = signal(false);
  const acpScanState = signal<AcpDiscoveryResponse | null>(null);
  const acpScanBusy = signal(false);
  const acpSelected = signal<string[]>([]);
  const acpSelection = computed(() => new Set(acpSelected()));
  const acpImportBusy = signal(false);
  const acpReport = signal<AcpImportReport | null>(null);
  const customPiDir = signal("");
  const kimiShareRoot = signal("");

  const data = () => wb.settings();
  const prefs = () => data()?.settings;
  const idleAutoRelease = () => prefs()?.idleRuntimeAutoRelease ?? true;
  const idleKeepCount = () => prefs()?.idleRuntimeKeepCount ?? 4;
  const idleTimeoutMin = () => prefs()?.idleRuntimeTimeoutMin ?? 30;
  const trayEnabled = () => prefs()?.trayEnabled ?? true;
  const closeToTray = () => prefs()?.closeToTray ?? true;
  const launchAtLoginState = signal<"unknown" | "unsupported" | "on" | "off">("unknown");
  const idleRuntimeCount = () => wb.runtimes().filter((rt) => !rt.streaming).length;
  const streamingRuntimeCount = () => wb.runtimes().filter((rt) => rt.streaming).length;
  const acp = () => data()?.acp;
  const tools = () => acp()?.tools ?? [];
  const enabledTools = () => tools().filter((tool) => tool.enabled && supportsChatAcpProtocol(tool.protocol));
  const defaultAcpTool = () => enabledTools().find((tool) => tool.id === prefs()?.defaultAcpToolId) ?? enabledTools()[0];
  const presets = () => data()?.presets?.presets ?? [];
  const listedTools = computed(() => orderedAcpTools(tools(), presets()));

  function flash(text: string, tone: "success" | "danger" | "info" = "success") {
    notice.set({ text, tone });
  }

  async function loadImportSources() {
    try {
      const res = await api.importsSources();
      importSources.set(res);
    } catch (e) {
      flash(tr("读取导入源失败：%{error}", { error: errText(e) }), "danger");
    }
  }

  async function act(key: string, fn: () => Promise<unknown>, okMessage?: string) {
    if (busy()) return;
    busy.set(key);
    notice.set(null);
    try {
      await fn();
      await wb.reloadSettings();
      if (okMessage) notice.set({ text: okMessage, tone: "success", action: key });
    } catch (e) {
      flash(errText(e), "danger");
    } finally {
      busy.set("");
    }
  }

  async function toggleLaunchAtLogin(next: boolean) {
    if (busy()) return;
    busy.set("launchAtLogin");
    notice.set(null);
    try {
      await Application.setLaunchAtLogin(next);
      launchAtLoginState.set(next ? "on" : "off");
      flash(next ? "已开启开机自动启动" : "已关闭开机自动启动", "success");
    } catch (e) {
      flash(tr("开机自启设置失败：%{error}", { error: errText(e) }), "danger");
    } finally {
      busy.set("");
    }
  }

  effect(() => {
    if (!wb.settingsOpen() || category() !== "general" || launchAtLoginState() !== "unknown") return;
    void Application.launchAtLogin()
      .then((enabled) => launchAtLoginState.set(enabled ? "on" : "off"))
      .catch(() => launchAtLoginState.set("unsupported"));
  });

  function normalizePiMode(value?: string | null): PiRuntimeMode {
    return value === "native" || value === "wsl" ? value : "auto";
  }

  function piDraftPayload(scanCandidates = false) {
    return {
      piRuntimeMode: piModeDraft(),
      piExecutablePath: piExeDraft().trim(),
      piNodePath: piNodeDraft().trim(),
      piCliPath: piCliDraft().trim(),
      piWslDistro: piDistroDraft().trim(),
      piWslExecutablePath: piWslDraft().trim(),
      scanCandidates,
    };
  }

  function piDraftDirty(): boolean {
    const cur = prefs();
    if (!cur) return false;
    return (
      normalizePiMode(cur.piRuntimeMode) !== piModeDraft() ||
      (cur.piExecutablePath ?? "").trim() !== piExeDraft().trim() ||
      (cur.piNodePath ?? "").trim() !== piNodeDraft().trim() ||
      (cur.piCliPath ?? "").trim() !== piCliDraft().trim() ||
      (cur.piWslDistro ?? "").trim() !== piDistroDraft().trim() ||
      (cur.piWslExecutablePath ?? "").trim() !== piWslDraft().trim()
    );
  }

  function hasCustomPiDraft(): boolean {
    return (
      piModeDraft() !== "auto" ||
      !!piExeDraft().trim() ||
      !!piNodeDraft().trim() ||
      !!piCliDraft().trim() ||
      !!piDistroDraft().trim() ||
      !!piWslDraft().trim()
    );
  }

  function syncPiDraftFromPrefs(current?: {
    piRuntimeMode?: string;
    piExecutablePath?: string;
    piNodePath?: string;
    piCliPath?: string;
    piWslDistro?: string;
    piWslExecutablePath?: string;
  }) {
    if (!current) return;
    piModeDraft.set(normalizePiMode(current.piRuntimeMode));
    piExeDraft.set(current.piExecutablePath ?? "");
    piNodeDraft.set(current.piNodePath ?? "");
    piCliDraft.set(current.piCliPath ?? "");
    piDistroDraft.set(current.piWslDistro ?? "");
    piWslDraft.set(current.piWslExecutablePath ?? "");
    if ((current.piNodePath ?? "").trim() || (current.piCliPath ?? "").trim()) {
      piAdvancedOpen.set(true);
    }
  }

  async function detectPiRuntime(scanCandidates = false) {
    if (piDetectBusy() || (scanCandidates && piScanning())) return;
    piCheck.set(scanCandidates ? "scan" : "validate");
    notice.set(null);
    try {
      const previous = wb.pi();
      const saved = !piDraftDirty();
      const draft = piDraftPayload(scanCandidates);
      const result = scanCandidates
        ? await wb.scanPiPaths(draft)
        : api.piDetect ? await api.piDetect(draft) : await api.piStatus();
      if (!result) return;
      draftStatus.set(result);
      if (saved && wb.pi() === previous) wb.pi.set(result);
      if (result.available) {
        const ver = result.version ? `v${result.version}` : tr("已就绪");
        flash(tr("pi 检测通过（%{version}%{source}）", { version: ver, source: result.sourceLabel ? ` · ${result.sourceLabel}` : "" }), "success");
      } else {
        flash(result.error || "未检测到可用的 pi 可执行文件", "danger");
      }
    } catch (error) {
      flash(tr("pi 检测失败：%{error}", { error: errText(error) }), "danger");
    } finally {
      piCheck.set(null);
    }
  }

  function applyPiCandidate(candidate: PiCandidate) {
    if (candidate.mode === "wsl") {
      piModeDraft.set("wsl");
      piDistroDraft.set(candidate.wslDistro ?? "");
      piWslDraft.set(candidate.wslCommand ?? "");
    } else {
      piModeDraft.set("native");
      if (candidate.args.length > 0 && /\.(c|m)?js$/i.test(candidate.args[0] ?? "")) {
        piExeDraft.set("");
        piNodeDraft.set(candidate.program);
        piCliDraft.set(candidate.args[0] ?? "");
        piAdvancedOpen.set(true);
      } else {
        piExeDraft.set(candidate.program || candidate.command);
        piNodeDraft.set("");
        piCliDraft.set("");
      }
    }
    void detectPiRuntime();
  }

  function resetPiRuntimeToAuto() {
    piModeDraft.set("auto");
    piExeDraft.set("");
    piNodeDraft.set("");
    piCliDraft.set("");
    piDistroDraft.set("");
    piWslDraft.set("");
    piAdvancedOpen.set(false);
    void detectPiRuntime();
  }

  async function pickPiFile(target: "exe" | "node" | "cli") {
    try {
      const opts =
        target === "cli"
          ? { title: tr("选择 pi cli.js 文件"), filters: [{ name: "JavaScript", extensions: ["js", "mjs", "cjs"] }] }
          : target === "node"
            ? { title: tr("选择 Node 可执行文件"), filters: [{ name: tr("可执行文件"), extensions: ["exe", "cmd", "bat"] }] }
            : { title: tr("选择 pi 可执行文件或 cli.js"), filters: [{ name: tr("pi 可执行文件"), extensions: ["exe", "cmd", "bat", "js", "mjs", "cjs"] }] };
      const picked = await FileDialog.openFile(opts);
      if (!picked) return;
      if (target === "exe") piExeDraft.set(picked);
      else if (target === "node") piNodeDraft.set(picked);
      else piCliDraft.set(picked);
    } catch (error) {
      flash(tr("选择文件失败：%{error}", { error: errText(error) }), "danger");
    }
  }

  function savePiRuntime() {
    void act("piRuntime", async () => {
      await api.settingsUpdate({
        piRuntimeMode: piModeDraft(),
        piExecutablePath: piExeDraft().trim(),
        piNodePath: piNodeDraft().trim(),
        piCliPath: piCliDraft().trim(),
        piWslDistro: piDistroDraft().trim(),
        piWslExecutablePath: piWslDraft().trim(),
      });
      const result = await api.piStatus();
      draftStatus.set(null);
      wb.pi.set(result);
      if (!result.available) {
        flash(tr("配置已保存，但当前校验未通过：%{error}", { error: result.error || tr("未找到可用的 pi") }), "danger");
        return;
      }
      flash(tr("pi 运行时配置已保存（%{version}）", { version: result.version ? `v${result.version}` : tr("已就绪") }), "success");
    });
  }

  function selectBackend(backend: "pi" | "acp") {
    if (backend === "pi") {
      void act("backend", () => api.settingsUpdate({ defaultBackend: "pi" }), "默认聊天后端已切换为 pi");
      return;
    }
    if (!prefs()?.acpEnabled) {
      flash("请先启用 ACP 协议支持", "danger");
      return;
    }
    const tool = defaultAcpTool();
    if (!tool) {
      flash("请先在 ACP 工具中添加并启用至少一个工具", "info");
      acpTab.set("tools");
      wb.openSettings("acp");
      return;
    }
    void act("backend", () => api.settingsUpdate({ defaultBackend: "acp", defaultAcpToolId: tool.id }), "默认聊天后端已切换为 ACP");
  }

  function toggleAcp(next: boolean) {
    const patch: Record<string, unknown> = { acpEnabled: next };
    if (!next && prefs()?.defaultBackend === "acp") patch.defaultBackend = "pi";
    void act("acpEnabled", () => api.settingsUpdate(patch), next ? "已启用 ACP 协议支持" : "已停用 ACP 协议支持");
  }

  function selectDefaultTool(id: string) {
    void act("defaultTool", () => api.settingsUpdate({ defaultAcpToolId: id }), "已更新默认 ACP 工具");
  }

  function startEdit(tool: AcpToolInfo) {
    confirmRemove.set("");
    editId.set(tool.id);
    editName.set(tool.name);
    editCommand.set(tool.command);
    editArgs.set((tool.args ?? []).join(" "));
  }

  function saveEdit() {
    const id = editId();
    const args = editArgs().trim() ? editArgs().trim().split(/\s+/).filter(Boolean) : [];
    void act("edit", async () => {
      await api.acpUpdateTool(id, {
        name: editName().trim(),
        command: editCommand().trim(),
        args,
      });
      editId.set("");
    }, "已保存工具配置");
  }

  function changePermission(tool: AcpToolInfo, value: string) {
    const label = PERMISSION_OPTIONS.find((option) => option.value === value)?.label ?? value;
    void act(`perm-${tool.id}`, () => api.acpUpdateTool(tool.id, { permissionLevel: value }),
      tr("%{tool} 的审批策略已改为「%{label}」", { tool: tool.name, label: tr(label) }));
  }

  function toggleTool(tool: AcpToolInfo, enabled: boolean) {
    void act(`toggle-${tool.id}`, async () => {
      await api.acpUpdateTool(tool.id, { enabled });
      if (!enabled && prefs()?.defaultAcpToolId === tool.id) {
        const fallback = enabledTools().find((item) => item.id !== tool.id);
        const patch: Record<string, unknown> = fallback ? { defaultAcpToolId: fallback.id } : prefs()?.defaultBackend === "acp" ? { defaultBackend: "pi" } : {};
        if (Object.keys(patch).length > 0) await api.settingsUpdate(patch);
      }
    });
  }

  function removeTool(id: string) {
    if (confirmRemove() !== id) {
      confirmRemove.set(id);
      return;
    }
    confirmRemove.set("");
    void act(`remove-${id}`, async () => {
      await api.acpRemoveTool(id);
      if (editId() === id) editId.set("");
    }, "已移除 ACP 工具");
  }

  function addPreset(preset: AcpPresetInfo) {
    void act(`add-${preset.id}`, async () => {
      const res = await api.acpAddPreset(preset.id);
      const patch: Record<string, unknown> = {};
      if (!prefs()?.defaultAcpToolId && res.tool?.id && supportsChatAcpProtocol(res.tool.protocol)) patch.defaultAcpToolId = res.tool.id;
      if (!prefs()?.acpEnabled) patch.acpEnabled = true;
      if (Object.keys(patch).length > 0) await api.settingsUpdate(patch);
    }, tr("已添加 %{name}", { name: preset.name }));
  }

  function submitCustom() {
    if (!customName().trim() || !customCommand().trim()) {
      flash("请填写工具名称与启动命令", "danger");
      return;
    }
    const args = customArgs().trim() ? customArgs().trim().split(/\s+/).filter(Boolean) : [];
    void act("addCustom", async () => {
      const res = await api.acpAddCustom({
        name: customName().trim(),
        command: customCommand().trim(),
        args,
        permissionLevel: customPermission(),
      });
      const patch: Record<string, unknown> = {};
      if (!prefs()?.defaultAcpToolId && res.tool?.id) patch.defaultAcpToolId = res.tool.id;
      if (!prefs()?.acpEnabled) patch.acpEnabled = true;
      if (Object.keys(patch).length > 0) await api.settingsUpdate(patch);
      addingCustom.set(false);
      customName.set("");
      customCommand.set("");
      customArgs.set("");
      acpTab.set("tools");
    }, "已添加自定义 ACP 工具");
  }

  function chooseSource(id: string) {
    if (importBusy() || scanBusy()) return;
    importSource.set(id);
    scanState.set(null);
    selectedPaths.set([]);
    importReport.set(null);
    notice.set(null);
  }

  function chooseImportProject(id: string) {
    if (importBusy() || scanBusy() || acpScanBusy() || acpImportBusy()) return;
    importProjectId.set(id);
    scanState.set(null);
    selectedPaths.set([]);
    importReport.set(null);
    acpScanState.set(null);
    acpSelected.set([]);
    acpReport.set(null);
    notice.set(null);
  }

  function acpSessionKey(item: { toolId: string; sessionId: string }) {
    return `${item.toolId}:${item.sessionId}`;
  }

  async function scanAcpSessions() {
    const projectId = importProjectId();
    if (!projectId) {
      flash("请先选择一个项目", "danger");
      return;
    }
    if (acpScanBusy() || acpImportBusy()) return;
    acpScanBusy.set(true);
    notice.set(null);
    acpReport.set(null);
    try {
      const res = await api.acpDiscover({ projectId });
      acpScanState.set(res);
      acpSelected.set(res.sessions.filter((item) => !item.imported).map((item) => acpSessionKey(item)));
    } catch (e) {
      acpScanState.set(null);
      acpSelected.set([]);
      flash(tr("扫描 ACP 会话失败：%{error}", { error: errText(e) }), "danger");
    } finally {
      acpScanBusy.set(false);
    }
  }

  function toggleAcpSession(key: string) {
    const current = acpSelected();
    acpSelected.set(current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  }

  function selectAllAcp(select: boolean) {
    const list = (acpScanState()?.sessions ?? []).filter((item) => !item.imported);
    acpSelected.set(select ? list.map((item) => acpSessionKey(item)) : []);
  }

  async function runAcpImport() {
    const projectId = importProjectId();
    if (!projectId) {
      flash("请先选择一个项目", "danger");
      return;
    }
    const chosenKeys = acpSelection();
    const chosen = (acpScanState()?.sessions ?? []).filter((item) => !item.imported && chosenKeys.has(acpSessionKey(item)));
    if (chosen.length === 0) {
      flash("没有需要导入的 ACP 会话", "info");
      return;
    }
    if (acpImportBusy() || acpScanBusy()) return;
    acpImportBusy.set(true);
    notice.set(null);
    const total: AcpImportReport = { ok: true, imported: 0, skipped: 0, failed: 0, errors: [] };
    const toolIds = Array.from(new Set(chosen.map((item) => item.toolId)));
    try {
      for (const toolId of toolIds) {
        const group = chosen.filter((item) => item.toolId === toolId);
        try {
          const report = await api.acpImportSessions({
            projectId,
            toolId,
            sessions: group.map((item) => ({
              sessionId: item.sessionId,
              cwd: item.cwd,
              title: item.title,
              createdAt: item.createdAt ?? null,
              updatedAt: item.updatedAt ?? null,
            })),
          });
          total.imported += report.imported;
          total.skipped += report.skipped;
          total.failed += report.failed;
          total.errors.push(...report.errors);
        } catch (e) {
          total.failed += group.length;
          total.errors.push({ sessionId: toolId, error: errText(e) });
        }
      }
      acpReport.set(total);
      try {
        const res = await api.acpDiscover({ projectId });
        acpScanState.set(res);
        acpSelected.set(res.sessions.filter((item) => !item.imported).map((item) => acpSessionKey(item)));
      } catch {
        // 导入后重扫失败不影响结果展示。
      }
      wb.refresh();
      flash(
        tr("已导入 %{imported} 个 ACP 会话，跳过 %{skipped} 个，失败 %{failed} 个", { imported: total.imported, skipped: total.skipped, failed: total.failed }),
        total.failed > 0 ? "danger" : "success",
      );
    } finally {
      acpImportBusy.set(false);
    }
  }

  async function scanImports() {
    const projectId = importProjectId();
    if (!projectId) {
      flash("请先选择一个项目", "danger");
      return;
    }
    if (scanBusy() || importBusy()) return;
    scanBusy.set(true);
    notice.set(null);
    importReport.set(null);
    try {
      const res = await api.importsScan({ source: importSource(), projectId });
      scanState.set(res);
      selectedPaths.set(res.sessions.filter((item) => item.status !== "current").map((item) => item.sourcePath));
    } catch (e) {
      flash(tr("扫描失败：%{error}", { error: errText(e) }), "danger");
    } finally {
      scanBusy.set(false);
    }
  }

  function toggleImportPath(path: string) {
    const current = selectedPaths();
    selectedPaths.set(current.includes(path) ? current.filter((item) => item !== path) : [...current, path]);
  }

  function selectAllImport(select: boolean) {
    const list = scanState()?.sessions ?? [];
    selectedPaths.set(select ? list.filter((item) => item.status !== "current").map((item) => item.sourcePath) : []);
  }

  async function runImport() {
    const projectId = importProjectId();
    if (!projectId) {
      flash("请先选择一个项目", "danger");
      return;
    }
    const list = scanState()?.sessions ?? [];
    const chosen = selectedPaths().length > 0
      ? selectedPaths()
      : list.filter((item) => item.status !== "current").map((item) => item.sourcePath);
    if (chosen.length === 0) {
      flash("没有需要导入的新会话；如需重新导入，请先勾选列表中的会话", "info");
      return;
    }
    if (importBusy() || scanBusy()) return;
    importBusy.set(true);
    notice.set(null);
    try {
      const report = await api.importsImport({ source: importSource(), projectId, sourcePaths: chosen });
      importReport.set(report);
      await loadImportSources();
      try {
        const res = await api.importsScan({ source: importSource(), projectId });
        scanState.set(res);
        selectedPaths.set(res.sessions.filter((item) => item.status !== "current").map((item) => item.sourcePath));
      } catch {
        // 导入后再扫描失败不影响导入结果展示。
      }
      wb.refresh();
      flash(tr("已导入 %{imported} 个会话，跳过 %{skipped} 个，失败 %{failed} 个", { imported: report.imported, skipped: report.skipped, failed: report.failed.length }), report.failed.length ? "danger" : "success");
    } catch (e) {
      flash(tr("导入失败：%{error}", { error: errText(e) }), "danger");
    } finally {
      importBusy.set(false);
    }
  }

  function savePiDir() {
    void act("piDir", async () => {
      await api.settingsUpdate({ customPiSessionDir: customPiDir().trim() });
      scanState.set(null);
      await loadImportSources();
    }, "已保存额外 pi 会话目录");
  }

  function saveKimiShare() {
    void act("kimiShare", async () => {
      await api.settingsUpdate({ kimiWorkShareRoot: kimiShareRoot().trim() });
      scanState.set(null);
      await loadImportSources();
    }, "已保存 Kimi Work 共享目录");
  }

  void (async () => {
    await wb.reloadSettings();
    const current = wb.settings()?.settings;
    if (current) {
      customPiDir.set(current.customPiSessionDir ?? "");
      kimiShareRoot.set(current.kimiWorkShareRoot ?? "");
      syncPiDraftFromPrefs(current);
    }
    await loadImportSources();
  })();

  // 等弹窗入场后再发现候选；直接进入其他分类或快速关闭时不启动扫描。
  effect(() => {
    if (category() !== "general" || wb.piDiscovery()) return;
    const timer = setTimeout(() => {
      void wb.scanPiPaths().catch(() => {
        // 自动发现失败时保留启动校验结果，用户仍可手动重扫。
      });
    }, 250);
    return () => clearTimeout(timer);
  });

  const activeCategory = () => CATEGORIES.find((item) => item.id === category()) ?? CATEGORIES[0];
  const up = () => wb.updater.status();
  const upBusy = () => wb.updater.busy();
  const upRelease = () => up()?.release ?? null;
  const isNativeUpdater = () => up()?.simulated === false;
  const appVersion = () => (isNativeUpdater() ? up()?.currentVersion : undefined) ?? wb.info()?.version;
  const activeUpdateSource = () => {
    const status = up();
    return status ? updateFeeds(status).find((feed) => feed.url === status.feed)?.name ?? tr("自定义更新源") : UPDATE_SOURCE_NAMES[DEFAULT_RELEASE_SOURCE];
  };
  const deltaSavedPercent = () => {
    const rel = upRelease();
    if (!rel || !rel.transferredBytes || !rel.size || rel.transferredBytes >= rel.size) return null;
    return Math.max(1, Math.round((1 - rel.transferredBytes / rel.size) * 100));
  };
  const project = () => wb.projects().find((item) => item.id === importProjectId()) ?? null;
  const source = () => importSources()?.sources.find((item) => item.id === importSource()) ?? null;
  const filteredPresets = () => {
    const q = presetQuery().trim().toLowerCase();
    if (!q) return presets();
    return presets().filter((item) =>
      `${item.name} ${item.id} ${tr(item.description)} ${item.command} ${item.installPackage}`.toLowerCase().includes(q),
    );
  };
  const noticeFg = () => (notice()?.tone === "danger" ? p.danger : notice()?.tone === "info" ? p.info : p.success);
  const noticeBg = () => (notice()?.tone === "danger" ? p.dangerBg : notice()?.tone === "info" ? "rgba(29,78,216,0.08)" : p.successBg);
  const headerStyle = {
    paddingHorizontal: SPACE.xl,
    paddingTop: SPACE.xl,
    paddingBottom: SPACE.lg,
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: GAP.related,
    borderBottomWidth: 1,
    borderBottomColor: p.hairline,
  } as const;

  return (
    <>
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("设置")}
      backdropStyle={{ backgroundColor: p.overlay }}
      style={dialogStyle(p, windowSize())}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <View testID="settings-dialog-panel" style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
        {/* 左侧分类 */}
        <View
          style={{
            width: 196,
            flexShrink: 0,
            backgroundColor: p.rail,
            borderRightWidth: 1,
            borderRightColor: p.hairline,
            paddingBottom: SPACE.xl,
            flexDirection: "column",
          }}
        >
          <View testID="settings-rail-header" style={headerStyle}>
            <View
              style={{
                width: CONTROL.sm,
                height: CONTROL.sm,
                borderRadius: RADIUS.control,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: p.brandSoft,
                borderWidth: 1,
                borderColor: p.brandBorder,
                flexShrink: 0,
              }}
            >
              <Icon icon={Settings} size={14} style={{ color: p.brand }} />
            </View>
            <View style={{ minWidth: 0, gap: GAP.tight }}>
              <Text style={{ fontSize: TYPE.title, lineHeight: 22, fontWeight: 600, color: p.inkStrong }}>{tr("设置")}</Text>
              <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.graphite }}>PiDeck</Text>
            </View>
          </View>
          <Scroll style={{ flex: 1, minHeight: 0, marginHorizontal: SPACE.lg, marginVertical: SPACE.sm }}>
          <Tabs
            orientation="vertical"
            accessibilityLabel={tr("设置分类")}
            indicatorStyle={{
              left: 0,
              right: 0,
              backgroundColor: p.ashActive,
              borderRadius: RADIUS.control,
            }}
            style={{ flexDirection: "column" }}
          >
            {CATEGORIES.map((item) => {
              const selected = () => category() === item.id;
              return (
                <Tab
                  selected={selected()}
                  accessibilityLabel={tr("设置分类 %{label}", { label: tr(item.label) })}
                  tooltip={tip(p, tr(item.hint))}
                  onPress={() => {
                    wb.openSettings(item.id);
                    notice.set(null);
                  }}
                  style={{
                    height: CONTROL.md,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.related,
                    paddingHorizontal: SPACE.sm,
                    borderRadius: RADIUS.control,
                    borderCurve: "continuous",
                    backgroundColor: "transparent",
                    ...EASE_OUT,
                  }}
                  focusVisibleStyle={{ backgroundColor: p.ashHover }}
                  hoverStyle={{ backgroundColor: selected() ? "transparent" : p.ashHover }}
                  activeStyle={{ backgroundColor: p.ashActive }}
                >
                  <View style={{ width: CONTROL.sm, alignItems: "center" }}>
                    <Icon icon={item.icon} size={14} style={{ color: selected() ? p.inkStrong : p.graphite }} />
                  </View>
                  <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.control, lineHeight: 18, fontWeight: selected() ? 600 : 500, color: selected() ? p.inkStrong : p.slate }}>
                    {tr(item.label)}
                  </Text>
                </Tab>
              );
            })}
          </Tabs>
          </Scroll>
          <View style={{ paddingHorizontal: SPACE.xl, gap: GAP.tight }}>
            <Text style={{ fontSize: TYPE.micro, lineHeight: 15, color: p.graphite }}>
              v{appVersion() ?? "—"} · {tr("旧版数据只读")}
            </Text>
            <Text style={{ fontSize: TYPE.micro, lineHeight: 15, color: p.graphite }}>{tr("Esc 关闭设置")}</Text>
          </View>
        </View>

        {/* 右侧内容 */}
        <View style={{ flex: 1, minWidth: 0, flexDirection: "column", backgroundColor: p.canvas, opacity: categoryOpacity }}>
          <View testID="settings-page-header" style={headerStyle}>
            <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
              <Text style={{ fontSize: TYPE.title, lineHeight: 22, fontWeight: 600, color: p.inkStrong }}>{tr(activeCategory().title)}</Text>
              <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.graphite, numberOfLines: 1 }}>{tr(activeCategory().subtitle)}</Text>
            </View>
            <View
              role="button"
              focusable
              accessible
              accessibilityLabel={tr("关闭设置")}
              tooltip={tip(p, tr("关闭 (Esc)"))}
              onPress={close}
              style={{ width: CONTROL.md, height: CONTROL.md, borderRadius: RADIUS.control, alignItems: "center", justifyContent: "center" }}
              focusVisibleStyle={{ backgroundColor: p.ashActive }}
              hoverStyle={{ backgroundColor: p.ashHover }}
              activeStyle={{ backgroundColor: p.ashActive }}
            >
              <Icon icon={X} size={15} style={{ color: p.graphite }} />
            </View>
          </View>

          <If when={notice() !== null && !toolNotice()}>
            {() => (
              <View style={{ paddingHorizontal: SPACE.xl, paddingTop: SPACE.lg, flexShrink: 0 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.related,
                    backgroundColor: noticeBg(),
                    borderRadius: 8,
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                  }}
                >
                  <Icon icon={notice()?.tone === "success" ? Check : CircleAlert} size={13} style={{ color: noticeFg() }} />
                  <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: noticeFg() }}>{tr(notice()?.text ?? "")}</Text>
                </View>
              </View>
            )}
          </If>

          <If when={category() === "support"}>
            {() => <SupportAuthor p={p} api={api.commerce} />}
          </If>

          <If when={category() === "resources"}>
            {() => <PiResources p={p} api={api} takeReviewGrant={props.takeReviewGrant} />}
          </If>

          <If when={category() === "network"}>
            {() => <NetworkSettings wb={wb} p={p} />}
          </If>

          <If when={category() === "memory"}>
            {() => <MemorySettings p={p} wb={wb} />}
          </If>

          <If when={category() === "remote"}>
            {() => <RemoteSettings p={p} api={props.remote} />}
          </If>

          <If when={category() === "plugins"}>
            {() => <PluginSettings wb={wb} p={p} />}
          </If>

          {/* 模型与供应商 */}
          <If when={category() === "models"}>
            {() => <ModelSettingsSection wb={wb} p={p} onNotice={(text, tone) => flash(text, tone ?? "success")} />}
          </If>

          {/* 通用 */}
          <If when={category() === "general"}>
            <Scroll testID="general-settings" style={{ flex: 1, minHeight: 0 }}>
              <View style={SETTINGS_PAGE}>
                <View testID="language-section">
                  <SectionTitle p={p} title={tr("界面语言")} desc={tr("选择 PiDeck 的显示语言；跟随系统时使用系统语言，其他语言回退到英语。仅影响界面，不翻译会话内容。")} />
                  <View style={{ alignSelf: "flex-start", padding: SPACE.xs, flexDirection: "row", flexWrap: "wrap", gap: GAP.tight, backgroundColor: p.ash, borderRadius: RADIUS.panel }}>
                    {LANGUAGE_OPTIONS.map((option) => (
                      <View role="button" focusable accessible testID={`language-${option.id}`}
                        accessibilityLabel={option.id === "system" ? tr("跟随系统") : option.id === "zh-CN" ? "简体中文" : "English"}
                        onPress={() => void act("language", () => api.settingsUpdate({ language: option.id }))}
                        style={{ minHeight: CONTROL.md, paddingHorizontal: SPACE.md, justifyContent: "center", borderRadius: RADIUS.control,
                          borderWidth: 1, borderColor: normalizeLanguage(prefs()?.language) === option.id ? p.hairline : "transparent",
                          backgroundColor: normalizeLanguage(prefs()?.language) === option.id ? p.paper : "transparent", opacity: busy() === "language" ? 0.45 : 1 }}
                        focusVisibleStyle={{ borderColor: p.ink }}
                        hoverStyle={{ borderColor: p.hairlineStrong }}>
                        <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.control, lineHeight: 18, fontWeight: normalizeLanguage(prefs()?.language) === option.id ? 600 : 500, color: p.ink }}>
                          {option.id === "system" ? tr("跟随系统") : option.id === "zh-CN" ? "简体中文" : "English"}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
                <View>
                  <SectionTitle p={p} title="聊天后端" desc="新建会话时默认使用哪个运行时；已有会话仍按各自来源打开" />
                  <View style={{ flexDirection: "row", gap: GAP.group }}>
                    <View
                      role="button"
                      focusable
                      accessible
                      accessibilityLabel={tr("默认使用 pi 后端")}
                      onPress={() => selectBackend("pi")}
                      style={{
                        flex: 1,
                        gap: GAP.tight,
                        padding: SPACE.md,
                        borderRadius: RADIUS.panel,
                        borderWidth: 1,
                        borderColor: prefs()?.defaultBackend === "pi" ? p.accentBorder : p.hairline,
                        backgroundColor: prefs()?.defaultBackend === "pi" ? p.accentSoft : p.paper,
                      }}
                      focusVisibleStyle={{ borderColor: p.ink }}
                      hoverStyle={{ borderColor: p.hairlineBold }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                        <Icon icon={Sparkles} size={14} style={{ color: p.ink }} />
                        <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, fontWeight: 600, color: p.inkStrong }}>{tr("pi 内置")}</Text>
                        <If when={piStatus() !== null}>
                          {() => (
                            <View
                              style={{
                                paddingHorizontal: SPACE.xs,
                                borderRadius: 999,
                                backgroundColor: piStatus()?.available ? p.successBg : p.dangerBg,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 10.5,
                                  lineHeight: 14,
                                  fontWeight: 500,
                                  color: piStatus()?.available ? p.success : p.danger,
                                }}
                              >
                                {piStatus()?.available
                                  ? `${piStatus()?.wsl ? "WSL · " : ""}${piStatus()?.version ? `v${piStatus()?.version}` : tr("已就绪")}`
                                  : tr("未就绪")}
                              </Text>
                            </View>
                          )}
                        </If>
                        <If when={prefs()?.defaultBackend === "pi"}>
                          <Icon icon={Check} size={14} style={{ color: p.ink }} />
                        </If>
                      </View>
                      <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                        {tr("直接驱动 pi 会话文件，零额外依赖，适合日常本地开发。")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      focusable
                      accessible
                      accessibilityLabel={tr("默认使用 ACP 后端")}
                      onPress={() => selectBackend("acp")}
                      style={{
                        flex: 1,
                        gap: GAP.tight,
                        padding: SPACE.md,
                        borderRadius: RADIUS.panel,
                        borderWidth: 1,
                        borderColor: prefs()?.defaultBackend === "acp" ? p.accentBorder : p.hairline,
                        backgroundColor: prefs()?.defaultBackend === "acp" ? p.accentSoft : p.paper,
                        opacity: prefs()?.acpEnabled ? 1 : 0.6,
                      }}
                      focusVisibleStyle={{ borderColor: p.ink }}
                      hoverStyle={{ borderColor: p.hairlineBold }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                        <Icon icon={Terminal} size={14} style={{ color: p.ink }} />
                        <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, fontWeight: 600, color: p.inkStrong }}>{tr("ACP 代理")}</Text>
                        <If when={prefs()?.defaultBackend === "acp"}>
                          <Icon icon={Check} size={14} style={{ color: p.ink }} />
                        </If>
                      </View>
                      <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                        {tr("连接 Claude Code、Codex、Gemini、Kimi 等外部 ACP 代理，会话归档在 PiDeck 中。")}
                      </Text>
                    </View>
                  </View>
                </View>

                <ComputerSettings wb={wb} p={p} />

                <View>
                  <SectionTitle
                    p={p}
                    title="pi 运行时与路径"
                    desc="自动检测 mise / npm / pnpm / nvm / fnm / Volta / Scoop / Bun / Homebrew 及 WSL 中的 pi，也支持手动指定与校验"
                    right={
                      <If
                        when={piScanning()}
                        else={
                          <Btn
                            p={p}
                            label="重新扫描"
                            icon={RefreshCw}
                            small
                            tone="ghost"
                            disabled={piDetectBusy() || busy() === "piRuntime"}
                            accessibilityLabel={tr("扫描 pi 路径")}
                            onPress={() => void detectPiRuntime(true)}
                          />
                        }
                      >
                        {() => (
                          <View style={{ height: 26, flexDirection: "row", alignItems: "center", gap: GAP.tight, paddingHorizontal: SPACE.sm }}>
                            <PiProgress p={p} started={wb.piScanStarted() ?? Date.now()} />
                            <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.graphite }}>{tr("扫描中…")}</Text>
                          </View>
                        )}
                      </If>
                    }
                  />
                  <Card p={p}>
                    {/* 当前解析/校验状态摘要 */}
                    <View
                      style={{
                        paddingHorizontal: SPACE.lg,
                        paddingVertical: SPACE.md,
                        gap: GAP.tight,
                        backgroundColor: p.canvas,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                        <If
                          when={piChecking()}
                          else={
                            <Icon
                              icon={piStatus()?.available ? CircleCheck : CircleAlert}
                              size={14}
                              style={{ color: piStatus()?.available ? p.success : p.danger }}
                            />
                          }
                        >
                          {() => <PiProgress p={p} started={Date.now()} />}
                        </If>
                        <Text
                          style={{
                            fontSize: 12.5,
                            lineHeight: 17,
                            fontWeight: 600,
                            color: piChecking() ? p.charcoal : piStatus()?.available ? p.inkStrong : p.danger,
                          }}
                        >
                          {piChecking()
                            ? tr("正在检测并校验 pi 运行时…")
                            : piStatus()?.available
                              ? tr("pi 已就绪%{version}", { version: piStatus()?.version ? ` · v${piStatus()?.version}` : "" })
                              : tr("未检测到可用的 pi")}
                        </Text>
                        <If when={!!piStatus()?.sourceLabel}>
                          {() => (
                            <View
                              style={{
                                paddingHorizontal: SPACE.xs,
                                borderRadius: 999,
                                backgroundColor: piStatus()?.wsl
                                  ? scheme === "dark"
                                    ? "rgba(96,165,250,0.16)"
                                    : "rgba(29,78,216,0.08)"
                                  : p.ash,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 10.5,
                                  lineHeight: 14,
                                  fontWeight: 500,
                                  color: piStatus()?.wsl ? p.info : p.graphite,
                                }}
                              >
                                {piStatus()?.sourceLabel}
                              </Text>
                            </View>
                          )}
                        </If>
                        <If when={piDraftDirty()}>
                          <View
                            style={{
                              paddingHorizontal: SPACE.xs,
                              borderRadius: 999,
                              backgroundColor: p.warningBg,
                            }}
                          >
                            <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 500, color: p.warning }}>
                              {tr("未保存")}
                            </Text>
                          </View>
                        </If>
                      </View>
                      <If when={!!piStatus()?.command}>
                        {() => (
                          <Text
                            style={{
                              fontSize: 11.5,
                              lineHeight: 16,
                              fontFamily: FONT_MONO,
                              color: p.graphite,
                            }}
                          >
                            {piStatus()?.command}
                          </Text>
                        )}
                      </If>
                      <If when={!!piStatus()?.error && !piStatus()?.available}>
                        {() => (
                          <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.danger }}>
                            {piStatus()?.error}
                          </Text>
                        )}
                      </If>
                    </View>

                    {/* 运行方式选择 */}
                    <Row
                      p={p}
                      title="运行方式"
                      desc={
                        piModeDraft() === "wsl"
                          ? "通过 wsl.exe 在指定 Linux 发行版中启动 pi，并自动映射项目路径。"
                          : piModeDraft() === "native"
                            ? "强制使用本机指定路径，支持 pi.exe、pi.cmd、安装目录或 Node + cli.js。"
                            : "优先扫描本机常见工具链路径；Windows 下本机未安装时自动尝试 WSL。"
                      }
                    >
                      <View style={{ flexDirection: "row", gap: GAP.related }}>
                        {[
                          { id: "auto" as const, label: "自动检测" },
                          { id: "native" as const, label: "本机路径" },
                          { id: "wsl" as const, label: "WSL" },
                        ].map((option) => {
                          const active = () => piModeDraft() === option.id;
                          return (
                            <View
                              role="button"
                              focusable
                              accessible
                              accessibilityLabel={tr("pi 运行方式 %{label}", { label: tr(option.label) })}
                              onPress={() => piModeDraft.set(option.id)}
                              style={{
                                height: 28,
                                paddingHorizontal: SPACE.sm,
                                borderRadius: 7,
                                borderWidth: 1,
                                borderColor: active() ? p.brandBorder : p.hairlineStrong,
                                backgroundColor: active() ? p.brandSoft : p.paper,
                                flexDirection: "row",
                                alignItems: "center",
                                gap: GAP.tight,
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ borderColor: active() ? p.brand : p.hairlineBold }}
                            >
                              <If when={active()}>
                                <Icon icon={Check} size={11.5} style={{ color: p.brand }} />
                              </If>
                              <Text
                                style={{
                                  fontSize: 12,
                                  lineHeight: 16,
                                  fontWeight: active() ? 600 : 500,
                                  color: active() ? p.inkStrong : p.charcoal,
                                }}
                              >
                                {tr(option.label)}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    </Row>

                    {/* 模式 1：本机自定义路径 */}
                    <If when={piModeDraft() === "native"}>
                      {() => (
                        <View
                          style={{
                            paddingHorizontal: SPACE.lg,
                            paddingVertical: SPACE.md,
                            gap: GAP.block,
                            borderTopWidth: 1,
                            borderTopColor: p.hairline,
                          }}
                        >
                          <View style={{ gap: GAP.tight }}>
                            <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.charcoal }}>
                              {tr("pi 可执行文件、.cmd 或安装目录")}
                            </Text>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                              <Input
                                value={piExeDraft()}
                                accessibilityLabel={tr("pi 可执行路径")}
                                onChange={({ value }) => piExeDraft.set(value)}
                                placeholder={tr("例如 C:\\Users\\you\\AppData\\Roaming\\npm\\pi.cmd 或 /usr/local/bin/pi")}
                                style={{ ...inputStyle(p), flex: 1, minWidth: 0, fontFamily: FONT_MONO }}
                              />
                              <Btn
                                p={p}
                                label="浏览"
                                icon={FolderOpen}
                                small
                                accessibilityLabel="浏览 pi 可执行文件"
                                onPress={() => void pickPiFile("exe")}
                              />
                            </View>
                            <Text style={{ fontSize: 11, lineHeight: 15, color: p.mist }}>
                              {tr("支持直接填写 pi.exe / pi.cmd / cli.js 或包含 pi 的安装目录；也可展开下方分别指定 Node 与 cli.js。")}
                            </Text>
                          </View>

                          <View style={{ gap: GAP.group }}>
                            <View
                              role="button"
                              focusable
                              accessible
                              accessibilityLabel={tr("展开高级 Node 路径")}
                              onPress={() => piAdvancedOpen.set(!piAdvancedOpen())}
                              style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, alignSelf: "flex-start" }}
                            >
                              <Icon
                                icon={piAdvancedOpen() ? ChevronDown : ChevronRight}
                                size={12}
                                style={{ color: p.graphite }}
                              />
                              <Text style={{ fontSize: 11.5, lineHeight: 16, fontWeight: 500, color: p.graphite }}>
                                {tr("高级：分别指定 Node 与 cli.js（可选）")}
                              </Text>
                            </View>
                            <If when={piAdvancedOpen()}>
                              {() => (
                                <View style={{ gap: GAP.related, paddingLeft: SPACE.md, borderLeftWidth: 2, borderLeftColor: p.hairline }}>
                                  <View style={{ gap: GAP.tight }}>
                                    <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>{tr("Node 可执行路径")}</Text>
                                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                      <Input
                                        value={piNodeDraft()}
                                        accessibilityLabel={tr("pi Node 路径")}
                                        onChange={({ value }) => piNodeDraft.set(value)}
                                        placeholder={tr("留空自动使用 PATH 中的 node，例如 D:\\mise-data\\installs\\node\\24.13.0\\node.exe")}
                                        style={{ ...inputStyle(p), flex: 1, minWidth: 0, fontFamily: FONT_MONO }}
                                      />
                                      <Btn p={p} label="浏览" icon={FolderOpen} small accessibilityLabel="浏览 Node 可执行文件" onPress={() => void pickPiFile("node")} />
                                    </View>
                                  </View>
                                  <View style={{ gap: GAP.tight }}>
                                    <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>{tr("pi cli.js 路径")}</Text>
                                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                      <Input
                                        value={piCliDraft()}
                                        accessibilityLabel={tr("pi cli.js 路径")}
                                        onChange={({ value }) => piCliDraft.set(value)}
                                        placeholder={tr("例如 ...\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js")}
                                        style={{ ...inputStyle(p), flex: 1, minWidth: 0, fontFamily: FONT_MONO }}
                                      />
                                      <Btn p={p} label="浏览" icon={FolderOpen} small accessibilityLabel="浏览 pi cli.js 文件" onPress={() => void pickPiFile("cli")} />
                                    </View>
                                  </View>
                                </View>
                              )}
                            </If>
                          </View>
                        </View>
                      )}
                    </If>

                    {/* 模式 2：WSL 配置 */}
                    <If when={piModeDraft() === "wsl"}>
                      {() => (
                        <View
                          style={{
                            paddingHorizontal: SPACE.lg,
                            paddingVertical: SPACE.md,
                            gap: GAP.group,
                            borderTopWidth: 1,
                            borderTopColor: p.hairline,
                          }}
                        >
                          <If when={piStatus()?.wslAvailable === false}>
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: GAP.related,
                                paddingHorizontal: SPACE.md,
                                paddingVertical: SPACE.sm,
                                borderRadius: 8,
                                backgroundColor: p.warningBg,
                              }}
                            >
                              <Icon icon={CircleAlert} size={13} style={{ color: p.warning }} />
                              <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.warning }}>
                                {tr("当前系统未检测到可用的 WSL 发行版；请确认已安装 Windows Subsystem for Linux 并至少初始化一个发行版。")}
                              </Text>
                            </View>
                          </If>

                          <View style={{ gap: GAP.tight }}>
                            <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.charcoal }}>
                              {tr("WSL 发行版")}
                            </Text>
                            <If when={piWslDistros().length > 0}>
                              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
                                <View
                                  role="button"
                                  focusable
                                  accessible
                                  accessibilityLabel={tr("选择 WSL 发行版 默认")}
                                  onPress={() => piDistroDraft.set("")}
                                  style={{
                                    height: 26,
                                    paddingHorizontal: SPACE.sm,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: !piDistroDraft().trim() ? p.brandBorder : p.hairlineStrong,
                                    backgroundColor: !piDistroDraft().trim() ? p.brandSoft : p.canvas,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: GAP.tight,
                                  }}
                                >
                                  <If when={!piDistroDraft().trim()}>
                                    <Icon icon={Check} size={11} style={{ color: p.brand }} />
                                  </If>
                                  <Text
                                    style={{
                                      fontSize: 11.5,
                                      lineHeight: 15,
                                      fontWeight: !piDistroDraft().trim() ? 600 : 500,
                                      color: !piDistroDraft().trim() ? p.inkStrong : p.charcoal,
                                    }}
                                  >
                                    {tr("默认发行版")}
                                  </Text>
                                </View>
                                <Each of={piWslDistros()} key={(item) => item}>
                                  {(getDistro) => {
                                    const distro = getDistro();
                                    const active = () => piDistroDraft().trim() === distro;
                                    return (
                                      <View
                                        role="button"
                                        focusable
                                        accessible
                                        accessibilityLabel={tr("选择 WSL 发行版 %{name}", { name: distro })}
                                        onPress={() => piDistroDraft.set(distro)}
                                        style={{
                                          height: 26,
                                          paddingHorizontal: SPACE.sm,
                                          borderRadius: 6,
                                          borderWidth: 1,
                                          borderColor: active() ? p.brandBorder : p.hairlineStrong,
                                          backgroundColor: active() ? p.brandSoft : p.canvas,
                                          flexDirection: "row",
                                          alignItems: "center",
                                          gap: GAP.tight,
                                        }}
                                      >
                                        <If when={active()}>
                                          <Icon icon={Check} size={11} style={{ color: p.brand }} />
                                        </If>
                                        <Text
                                          style={{
                                            fontSize: 11.5,
                                            lineHeight: 15,
                                            fontWeight: active() ? 600 : 500,
                                            color: active() ? p.inkStrong : p.charcoal,
                                          }}
                                        >
                                          {distro}
                                        </Text>
                                      </View>
                                    );
                                  }}
                                </Each>
                              </View>
                            </If>
                            <Input
                              value={piDistroDraft()}
                              accessibilityLabel={tr("pi WSL 发行版")}
                              onChange={({ value }) => piDistroDraft.set(value)}
                              placeholder={tr("留空使用 WSL 默认发行版，或手动填写如 Ubuntu-24.04")}
                              style={inputStyle(p)}
                            />
                          </View>

                          <View style={{ gap: GAP.tight }}>
                            <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.charcoal }}>
                              {tr("WSL 内 pi 命令或路径")}
                            </Text>
                            <Input
                              value={piWslDraft()}
                              accessibilityLabel={tr("pi WSL 命令路径")}
                              onChange={({ value }) => piWslDraft.set(value)}
                              placeholder={tr("留空自动扫描 WSL 内 PATH / mise / nvm / fnm / volta / pnpm / npm / bun")}
                              style={{ ...inputStyle(p), fontFamily: FONT_MONO }}
                            />
                            <Text style={{ fontSize: 11, lineHeight: 15, color: p.mist }}>
                              {tr("例如 /usr/local/bin/pi、~/.local/share/mise/shims/pi 或留空自动探测；工作目录会自动从 Windows 路径转为 /mnt/...。")}
                            </Text>
                          </View>
                        </View>
                      )}
                    </If>

                    {/* 自动扫描到的候选安装路径 */}
                    <If when={piCandidates().length > 0}>
                      <View
                        style={{
                          paddingHorizontal: SPACE.lg,
                          paddingVertical: SPACE.md,
                          gap: GAP.block,
                          borderTopWidth: 1,
                          borderTopColor: p.hairline,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
                          <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.charcoal }}>
                            {tr("已发现的安装路径（%{count}）", { count: piCandidates().length })}
                          </Text>
                          <Text style={{ fontSize: 11, lineHeight: 15, color: p.mist }}>
                            {tr("点击「采用」可快速填入并校验")}
                          </Text>
                        </View>
                        <View style={{ gap: GAP.related }}>
                          <Each of={piCandidates()} key={(item) => `${item.mode}:${item.source}:${item.command}`}>
                            {(getCand) => {
                              const cand = getCand();
                              return (
                                <View
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: GAP.group,
                                    paddingHorizontal: SPACE.md,
                                    paddingVertical: SPACE.sm,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: p.hairline,
                                    backgroundColor: p.canvas,
                                  }}
                                >
                                  <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                      <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 600, color: p.inkStrong }}>
                                        {cand.sourceLabel}
                                      </Text>
                                      <If when={!!cand.version}>
                                        <Text style={{ fontSize: 11, lineHeight: 15, color: p.success }}>
                                          v{cand.version}
                                        </Text>
                                      </If>
                                      <If when={cand.mode === "wsl"}>
                                        <View
                                          style={{
                                            paddingHorizontal: SPACE.xs,
                                            borderRadius: 4,
                                            backgroundColor: scheme === "dark" ? "rgba(96,165,250,0.16)" : "rgba(29,78,216,0.08)",
                                          }}
                                        >
                                          <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 500, color: p.info }}>WSL</Text>
                                        </View>
                                      </If>
                                    </View>
                                    <Text
                                      style={{ fontSize: 11, lineHeight: 15, fontFamily: FONT_MONO, color: p.graphite }}
                                    >
                                      {cand.command}
                                    </Text>
                                  </View>
                                  <Btn
                                    p={p}
                                    label="采用"
                                    small
                                    disabled={piDetectBusy() || busy() === "piRuntime"}
                                    accessibilityLabel={tr("采用候选路径 %{label}", { label: cand.sourceLabel })}
                                    onPress={() => applyPiCandidate(cand)}
                                  />
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </View>
                    </If>

                    {/* 底部操作栏 */}
                    <Row
                      p={p}
                      title={piDraftDirty() ? "配置已修改（尚未保存）" : "保存与校验"}
                      desc={
                        piDraftDirty()
                          ? "点击「检测校验」可先验证草稿路径是否可执行，确认无误后再保存。"
                          : "仅影响新建 pi 会话与模型探测，与「数据与索引」中的额外会话目录互不干扰。"
                      }
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                        <If when={hasCustomPiDraft()}>
                          <Btn
                            p={p}
                            label="恢复自动"
                            icon={RotateCcw}
                            small
                            tone="ghost"
                            disabled={piDetectBusy() || busy() === "piRuntime"}
                            accessibilityLabel={tr("恢复 pi 自动检测")}
                            onPress={resetPiRuntimeToAuto}
                          />
                        </If>
                        <Btn
                          p={p}
                          label={piCheck() === "validate" ? "检测中…" : "检测校验"}
                          icon={Search}
                          small
                          disabled={piDetectBusy() || busy() === "piRuntime"}
                          accessibilityLabel={tr("检测校验 pi 配置")}
                          onPress={() => void detectPiRuntime()}
                        />
                        <Btn
                          p={p}
                          label="保存配置"
                          small
                          tone="primary"
                          disabled={busy() === "piRuntime" || piDetectBusy()}
                          accessibilityLabel={tr("保存 pi 配置")}
                          onPress={savePiRuntime}
                        />
                      </View>
                    </Row>
                  </Card>
                </View>

                <View>
                  <SectionTitle p={p} title="ACP 协议" desc="控制 ACP 工具是否可用于聊天；关闭后不影响已有归档浏览" />
                  <Card p={p}>
                    <Row p={p} title="启用 ACP 协议支持" desc="开启后可在顶部“聊天后端”选择 ACP，并在新建会话时自动拉起默认工具。">
                      <Toggle p={p} checked={!!prefs()?.acpEnabled} onChange={toggleAcp} disabled={busy() === "acpEnabled"} label="启用 ACP 协议支持" />
                    </Row>
                    <Row p={p} title="默认 ACP 工具" desc={defaultAcpTool() ? "使用 ACP 后端新建会话时拉起这一个。换工具在「ACP 工具」里设为默认。" : "尚未设定。在「ACP 工具」里添加并启用后，把其中一个设为默认。"}>
                      <Btn
                        p={p}
                        label={defaultAcpTool()?.name ?? tr("前往 ACP 工具")}
                        rawLabel
                        icon={defaultAcpTool() ? Check : undefined}
                        small
                        accessibilityLabel={defaultAcpTool() ? tr("默认 ACP 工具 %{name}", { name: defaultAcpTool()?.name ?? "" }) : tr("前往 ACP 工具")}
                        onPress={() => {
                          acpTab.set("tools");
                          wb.openSettings("acp");
                        }}
                      />
                    </Row>
                  </Card>
                  <If when={!!prefs()?.defaultAcpToolId && tools().some((tool) => tool.id === prefs()?.defaultAcpToolId && tool.status === "missing")}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, marginTop: SPACE.sm, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.sm, borderRadius: 8, backgroundColor: p.warningBg }}>
                      <Icon icon={CircleAlert} size={13} style={{ color: p.warning }} />
                      <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.warning }}>
                        {tr("默认工具的可执行文件未在 PATH 中找到；首次启动可能失败，请安装 CLI 或在“ACP 工具”中修改启动命令。")}
                      </Text>
                    </View>
                  </If>
                </View>

                <View>
                  <SectionTitle p={p} title="外部编辑器" desc="自动探测本机已安装的编辑器与 IDE，供文件抽屉与消息内本地文件链接打开使用" />
                  <Card p={p}>
                    <Row p={p} title="打开方式" desc="点击「打开」按钮或消息中的本地文件路径链接时的默认行为">
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
                        {[
                          { id: "builtin" as const, label: "内置分屏编辑器" },
                          { id: "default" as const, label: "默认编辑器" },
                          { id: "ask" as const, label: "每次打开时选择" },
                        ].map((modeOpt) => {
                          const active = () => wb.editors.openMode() === modeOpt.id;
                          return (
                            <View
                              role="button"
                              focusable
                              accessible
                              accessibilityLabel={tr("外部编辑器打开方式：%{label}", { label: tr(modeOpt.label) })}
                              onPress={() => void wb.setEditorOpenMode(modeOpt.id)}
                              style={{
                                height: 28,
                                paddingHorizontal: SPACE.sm,
                                borderRadius: 7,
                                borderWidth: 1,
                                borderColor: active() ? p.brandBorder : p.hairlineStrong,
                                backgroundColor: active() ? p.brandSoft : p.paper,
                                flexDirection: "row",
                                alignItems: "center",
                                gap: GAP.tight,
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ borderColor: active() ? p.brand : p.hairlineBold }}
                            >
                              <If when={active()}>
                                <Icon icon={Check} size={12} style={{ color: p.brand }} />
                              </If>
                              <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: active() ? 600 : 500, color: active() ? p.inkStrong : p.charcoal }}>
                                {tr(modeOpt.label)}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    </Row>
                    <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, gap: GAP.group }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
                        <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                          <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 500, color: p.charcoal }}>{tr("默认编辑器")}</Text>
                          <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                            {tr("仅展示本机探测到的已安装编辑器，点击即设为默认")}
                          </Text>
                        </View>
                        <Btn
                          p={p}
                          label={wb.editors.loading() ? "探测中…" : "重新检测"}
                          icon={RefreshCw}
                          small
                          disabled={wb.editors.loading()}
                          onPress={() => void wb.refreshEditors()}
                        />
                      </View>
                      <If
                        when={wb.editors.list().length > 0}
                        else={
                          <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.mist }}>
                            {wb.editors.loading() ? tr("正在扫描本机已安装的编辑器…") : tr("尚未探测到可用编辑器，可点击右上角重新检测。")}
                          </Text>
                        }
                      >
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
                          <Each of={wb.editors.list()} key={(item) => item.id}>
                            {(getEditor) => {
                              const editor = getEditor();
                              const active = () => wb.editors.preferredEditor()?.id === editor.id;
                              return (
                                <View
                                  role="button"
                                  focusable
                                  accessible
                                  accessibilityLabel={tr("默认编辑器：%{name}", { name: editor.name })}
                                  tooltip={tip(p, editor.command || editor.name)}
                                  onPress={() => void wb.setDefaultEditorId(editor.id)}
                                  style={{
                                    height: 28,
                                    paddingHorizontal: SPACE.sm,
                                    borderRadius: 7,
                                    borderWidth: 1,
                                    borderColor: active() ? p.brandBorder : p.hairlineStrong,
                                    backgroundColor: active() ? p.brandSoft : p.canvas,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: GAP.tight,
                                    ...EASE_OUT,
                                  }}
                                  hoverStyle={{ borderColor: active() ? p.brand : p.hairlineBold }}
                                >
                                  <If when={active()}>
                                    <Icon icon={Check} size={11.5} style={{ color: p.brand }} />
                                  </If>
                                  <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: active() ? 600 : 500, color: active() ? p.inkStrong : p.charcoal }}>
                                    {editor.name}
                                  </Text>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </If>
                    </View>
                  </Card>
                </View>

                <View>
                  <SectionTitle
                    p={p}
                    title="后台进程与内存"
                    desc="自动回收闲置 pi 后台运行时，降低常驻 Node 与 MCP 子进程内存占用；正在生成的会话永不回收"
                  />
                  <Card p={p}>
                    <Row
                      p={p}
                      title="当前常驻运行时"
                      desc={
                        wb.runtimes().length > 0
                          ? tr("共 %{total} 个常驻进程（%{running} 个运行中 · %{idle} 个空闲）", { total: wb.runtimes().length, running: streamingRuntimeCount(), idle: idleRuntimeCount() })
                          : "当前无常驻后台进程"
                      }
                      last
                    >
                      <Btn
                        p={p}
                        label={busy() === "releaseIdle" ? "释放中…" : "释放空闲进程"}
                        small
                        disabled={idleRuntimeCount() === 0 || busy() !== ""}
                        onPress={() => {
                          if (busy()) return;
                          busy.set("releaseIdle");
                          void wb.releaseIdleAgents(false).finally(() => busy.set(""));
                        }}
                      />
                    </Row>
                    <Row
                      p={p}
                      title="自动回收闲置后台进程"
                      desc="切换会话后按保留上限与空闲超时自动释放后台进程；关闭标签页时也会立即释放空闲进程"
                    >
                      <Toggle
                        p={p}
                        checked={idleAutoRelease()}
                        label="自动回收闲置后台进程"
                        disabled={busy() === "idlePolicy"}
                        onChange={(next) =>
                          void act(
                            "idlePolicy",
                            () => api.settingsUpdate({ idleRuntimeAutoRelease: next }),
                            next ? "已开启闲置后台进程自动回收" : "已关闭闲置后台进程自动回收",
                          )
                        }
                      />
                    </Row>
                    <If when={idleAutoRelease()}>
                      <Row
                        p={p}
                        title="后台空闲保留上限"
                        desc="除当前会话与正在生成的会话外，最多额外保活的后台空闲进程数"
                      >
                        <View style={{ flexDirection: "row", gap: GAP.related }}>
                          {[
                            { value: 0, get label() { return tr("0 个"); }, hint: "切走即释放后台空闲进程，最省内存" },
                            { value: 1, get label() { return tr("1 个"); }, hint: "仅保留最近 1 个后台空闲会话" },
                            { value: 2, get label() { return tr("2 个"); }, hint: "最多保留 2 个后台空闲会话" },
                            { value: 4, get label() { return tr("4 个"); }, hint: "最多保留 4 个后台空闲会话（推荐）" },
                          ].map((opt) => {
                            const active = () => idleKeepCount() === opt.value;
                            return (
                              <View
                                role="button"
                                focusable
                                accessible
                                accessibilityLabel={tr("后台空闲保留上限：%{label}", { label: tr(opt.label) })}
                                tooltip={tip(p, tr(opt.hint))}
                                onPress={() =>
                                  void act(
                                    "idlePolicy",
                                    () => api.settingsUpdate({ idleRuntimeKeepCount: opt.value }),
                                    tr("后台空闲保留上限已设为 %{label}", { label: tr(opt.label) }),
                                  )
                                }
                                style={{
                                  height: 28,
                                  paddingHorizontal: SPACE.sm,
                                  borderRadius: 7,
                                  borderWidth: 1,
                                  borderColor: active() ? p.brandBorder : p.hairlineStrong,
                                  backgroundColor: active() ? p.brandSoft : p.paper,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: GAP.tight,
                                  ...EASE_OUT,
                                }}
                                hoverStyle={{ borderColor: active() ? p.brand : p.hairlineBold }}
                              >
                                <If when={active()}>
                                  <Icon icon={Check} size={11.5} style={{ color: p.brand }} />
                                </If>
                                <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: active() ? 600 : 500, color: active() ? p.inkStrong : p.charcoal }}>
                                  {opt.label}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      </Row>
                      <Row
                        p={p}
                        title="闲置超时回收"
                        desc="后台空闲进程超过此时长无活动后自动退出"
                      >
                        <View style={{ flexDirection: "row", gap: GAP.related }}>
                          {[
                            { value: 5, get label() { return tr("5 分钟"); } },
                            { value: 10, get label() { return tr("10 分钟"); } },
                            { value: 30, get label() { return tr("30 分钟"); } },
                            { value: 60, get label() { return tr("60 分钟"); } },
                          ].map((opt) => {
                            const active = () => idleTimeoutMin() === opt.value;
                            return (
                              <View
                                role="button"
                                focusable
                                accessible
                                accessibilityLabel={tr("闲置超时回收：%{label}", { label: tr(opt.label) })}
                                onPress={() =>
                                  void act(
                                    "idlePolicy",
                                    () => api.settingsUpdate({ idleRuntimeTimeoutMin: opt.value }),
                                    tr("闲置超时回收已设为 %{label}", { label: tr(opt.label) }),
                                  )
                                }
                                style={{
                                  height: 28,
                                  paddingHorizontal: SPACE.sm,
                                  borderRadius: 7,
                                  borderWidth: 1,
                                  borderColor: active() ? p.brandBorder : p.hairlineStrong,
                                  backgroundColor: active() ? p.brandSoft : p.paper,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: GAP.tight,
                                  ...EASE_OUT,
                                }}
                                hoverStyle={{ borderColor: active() ? p.brand : p.hairlineBold }}
                              >
                                <If when={active()}>
                                  <Icon icon={Check} size={11.5} style={{ color: p.brand }} />
                                </If>
                                <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: active() ? 600 : 500, color: active() ? p.inkStrong : p.charcoal }}>
                                  {opt.label}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      </Row>
                    </If>
                  </Card>
                </View>

                <View>
                  <SectionTitle
                    p={p}
                    title="系统托盘"
                    desc="在系统任务栏或菜单栏常驻 PiDeck，快速唤起主窗口、查看与控制后台会话、一键释放空闲进程"
                  />
                  <Card p={p}>
                    <Row
                      p={p}
                      title="启用系统托盘图标"
                      desc="左键打开托盘速控面板，右键打开快捷菜单"
                      last
                    >
                      <Toggle
                        p={p}
                        checked={trayEnabled()}
                        label="启用系统托盘图标"
                        disabled={busy() === "trayPolicy"}
                        onChange={(next) =>
                          void act(
                            "trayPolicy",
                            () => api.settingsUpdate({ trayEnabled: next }),
                            next ? "已开启系统托盘图标" : "已关闭系统托盘图标",
                          )
                        }
                      />
                    </Row>
                    <If when={trayEnabled()}>
                      <Row
                        p={p}
                        title="关闭主窗口时最小化到托盘"
                        desc="点击关闭按钮时隐藏窗口并保持后台 Agent 运行，可从托盘随时恢复或彻底退出"
                      >
                        <Toggle
                          p={p}
                          checked={closeToTray()}
                          label="关闭主窗口时最小化到托盘"
                          disabled={busy() === "trayPolicy"}
                          onChange={(next) =>
                            void act(
                              "trayPolicy",
                              () => api.settingsUpdate({ closeToTray: next }),
                              next ? "关闭主窗口时将最小化到托盘" : "关闭主窗口时将直接退出应用",
                            )
                          }
                        />
                      </Row>
                    </If>
                    <If when={launchAtLoginState() === "on" || launchAtLoginState() === "off"}>
                      <Row
                        p={p}
                        title="开机自动启动"
                        desc="登录系统后自动启动 PiDeck 以便随时从托盘唤起工作台"
                      >
                        <Toggle
                          p={p}
                          checked={launchAtLoginState() === "on"}
                          label="开机自动启动"
                          disabled={busy() === "launchAtLogin"}
                          onChange={(next) => void toggleLaunchAtLogin(next)}
                        />
                      </Row>
                    </If>
                  </Card>
                </View>

                <View>
                  <SectionTitle p={p} title="外观" desc="默认亮白色，更改立即生效并自动保存" />
                  <Card p={p}>
                    <Row p={p} title="快捷切换" desc={tr("当前主题：%{label}（%{description}）", { label: tr(themeOption(wb.theme()).label), description: tr(themeOption(wb.theme()).desc) })}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                        <Icon icon={scheme === "dark" ? Moon : Sun} size={14} style={{ color: p.graphite }} />
                        <Text style={{ fontSize: 12, lineHeight: 16, color: p.charcoal }}>{tr(themeOption(wb.theme()).label)}</Text>
                        <Btn p={p} label="切换主题" small onPress={() => wb.toggleTheme()} />
                      </View>
                    </Row>
                    <View testID="appearance-options" style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, gap: GAP.group }}>
                      <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: 500, color: p.charcoal }}>{tr("内置主题")}</Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
                        <Each of={THEME_OPTIONS} key={(opt) => opt.id}>
                          {(getOpt) => {
                            const opt = getOpt();
                            const active = () => wb.theme() === opt.id;
                            return (
                              <View
                                role="button"
                                focusable
                                accessible
                                accessibilityLabel={tr("主题：%{label}", { label: tr(opt.label) })}
                                onPress={() => wb.setTheme(opt.id)}
                                hoverStyle={{ borderColor: active() ? p.brand : p.hairlineBold }}
                                style={{
                                  width: 146,
                                  padding: SPACE.sm,
                                  borderRadius: 10,
                                  borderCurve: "continuous",
                                  borderWidth: active() ? 1.5 : 1,
                                  borderColor: active() ? p.brand : p.hairlineStrong,
                                  backgroundColor: active() ? p.brandSoft : p.canvas,
                                  gap: GAP.related,
                                  ...EASE_OUT,
                                }}
                              >
                                <View
                                  style={{
                                    height: 28,
                                    borderRadius: 6,
                                    overflow: "hidden",
                                    flexDirection: "row",
                                    borderWidth: 1,
                                    borderColor: p.hairlineStrong,
                                  }}
                                >
                                  <View style={{ width: 34, backgroundColor: opt.railSwatch }} />
                                  <View style={{ flex: 1, backgroundColor: opt.swatch }} />
                                </View>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                  <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, fontWeight: active() ? 600 : 500, color: active() ? p.inkStrong : p.charcoal }}>
                                    {tr(opt.label)}
                                  </Text>
                                  <If when={active()}>
                                    <Icon icon={Check} size={12} style={{ color: p.brand }} />
                                  </If>
                                </View>
                                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}>
                                  {tr(opt.desc)}
                                </Text>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                      <View style={{ height: 1, backgroundColor: p.hairline }} />
                      <BackgroundSettings wb={wb} p={p} />
                    </View>
                  </Card>
                </View>
              </View>
            </Scroll>
          </If>

          {/* ACP 工具 */}
          <If when={category() === "acp"}>
            <View style={{ flex: 1, minHeight: 0 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.group, paddingHorizontal: SPACE.xl, paddingTop: SPACE.xl, paddingBottom: SPACE.lg, flexShrink: 0 }}>
                <View style={{ flexDirection: "row", backgroundColor: p.ash, padding: SPACE.xs, borderRadius: 8, gap: GAP.tight }}>
                  <View
                    role="button"
                    focusable
                    accessible
                    accessibilityLabel={tr("已添加的 ACP 工具")}
                    onPress={() => acpTab.set("tools")}
                    style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 6, backgroundColor: acpTab() === "tools" ? p.paper : "transparent", boxShadow: acpTab() === "tools" ? p.shadowComposer : undefined }}
                  >
                    <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: acpTab() === "tools" ? p.inkStrong : p.graphite }}>
                      {tr("已添加 · %{count}", { count: tools().length })}
                    </Text>
                  </View>
                  <View
                    role="button"
                    focusable
                    accessible
                    accessibilityLabel={tr("ACP 预设库")}
                    onPress={() => acpTab.set("presets")}
                    style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 6, backgroundColor: acpTab() === "presets" ? p.paper : "transparent", boxShadow: acpTab() === "presets" ? p.shadowComposer : undefined }}
                  >
                    <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: acpTab() === "presets" ? p.inkStrong : p.graphite }}>
                      {tr("预设库 · %{count}", { count: presets().length })}
                    </Text>
                  </View>
                </View>
                <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                  <If when={toolNotice()}>
                    <Icon icon={CircleCheck} size={TYPE.body} style={{ color: p.success }} />
                    <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.caption, color: p.success, numberOfLines: 1 }}>{tr(notice()?.text ?? "")}</Text>
                  </If>
                </View>
                <If when={acpTab() === "tools"}>
                  <Btn
                    p={p}
                    label={addingCustom() ? "取消自定义" : "添加自定义工具"}
                    icon={addingCustom() ? X : Plus}
                    small
                    onPress={() => addingCustom.set(!addingCustom())}
                  />
                </If>
                <If when={acpTab() === "presets"}>
                  <View style={{ width: 200, flexDirection: "row", alignItems: "center", gap: GAP.tight, height: 28, paddingHorizontal: SPACE.sm, borderRadius: 7, borderWidth: 1, borderColor: p.hairlineStrong, backgroundColor: p.paper }}>
                    <Icon icon={Search} size={12} style={{ color: p.mist }} />
                    <Input
                      value={presetQuery()}
                      onChange={({ value }) => presetQuery.set(value)}
                      placeholder={tr("筛选预设…")}
                      accessibilityLabel={tr("筛选 ACP 预设")}
                      style={{ flex: 1, minWidth: 0, height: 24, paddingHorizontal: 0, borderWidth: 0, backgroundColor: "transparent", color: p.charcoal, fontSize: 12, placeholderColor: p.mist }}
                    />
                  </View>
                </If>
              </View>

              <Scroll style={{ flex: 1, minHeight: 0 }}>
                <View style={{ paddingHorizontal: SPACE.xl, paddingBottom: SPACE.xl, gap: GAP.section }}>
                  <If when={acpTab() === "tools"}>
                    <View style={{ gap: GAP.block }}>
                      <If when={addingCustom()}>
                        <Card p={p} style={{ padding: SPACE.md, gap: GAP.group, borderColor: p.hairlineStrong }}>
                          <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.inkStrong }}>{tr("添加自定义 ACP 工具")}</Text>
                          <View style={{ flexDirection: "row", gap: GAP.related }}>
                            <View style={{ flex: 1, gap: GAP.tight }}>
                              <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("显示名称")}</Text>
                              <Input value={customName()} onChange={({ value }) => customName.set(value)} placeholder={tr("例如：本地 ACP Mock")} style={inputStyle(p)} />
                            </View>
                            <View style={{ flex: 1, gap: GAP.tight }}>
                              <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("启动命令（可执行文件名或绝对路径）")}</Text>
                              <Input value={customCommand()} onChange={({ value }) => customCommand.set(value)} placeholder={tr("例如：node 或 npx")} style={{ ...inputStyle(p), fontFamily: FONT_MONO }} />
                            </View>
                          </View>
                          <View style={{ gap: GAP.tight }}>
                            <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("启动参数（以空格或换行分隔）")}</Text>
                            <Input multiline testID="custom-acp-args" accessibilityLabel={tr("启动参数（以空格或换行分隔）")}
                              value={customArgs()} onChange={({ value }) => customArgs.set(value)} placeholder={tr("例如：-y @agentclientprotocol/claude-agent-acp")} style={{ ...multilineInputStyle(p), fontFamily: FONT_MONO }} />
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                            <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>{tr("权限策略")}</Text>
                            <PermissionChips p={p} value={customPermission()} onChange={(value) => customPermission.set(value)} />
                            <View style={{ flex: 1 }} />
                            <Btn p={p} label="添加" tone="primary" small disabled={busy() === "addCustom"} onPress={submitCustom} />
                          </View>
                        </Card>
                      </If>

                      <If
                        when={addingCustom() || tools().length > 0}
                        else={
                          <Card p={p} style={{ paddingVertical: SPACE.xxl, alignItems: "center", gap: GAP.related }}>
                            <View style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: p.ash, alignItems: "center", justifyContent: "center" }}>
                              <Icon icon={Terminal} size={17} style={{ color: p.graphite }} />
                            </View>
                            <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: 600, color: p.charcoal }}>{tr("还没有添加 ACP 工具")}</Text>
                            <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>{tr("从预设库一键添加 Claude Agent、Codex ACP、Gemini CLI 等，或添加自定义 CLI。")}</Text>
                            <View style={{ flexDirection: "row", gap: GAP.block, marginTop: SPACE.xs }}>
                              <Btn p={p} label="浏览预设库" tone="primary" small onPress={() => acpTab.set("presets")} />
                              <Btn p={p} label="添加自定义工具" small onPress={() => addingCustom.set(true)} />
                            </View>
                          </Card>
                        }
                      >
                        <Each of={listedTools()} key={(tool) => tool.id}>
                          {(tool) => {
                            const editing = () => editId() === tool().id;
                            const saved = () => notice()?.action === `perm-${tool().id}`;
                            return (
                              <Card p={p} style={{ padding: SPACE.md, gap: GAP.group, borderColor: saved() ? p.success : editing() ? p.accentBorder : p.hairline }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <View style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: tool().enabled ? (tool().status === "installed" ? p.success : tool().status === "npx-ready" ? p.info : p.mist) : p.mist, flexShrink: 0 }} />
                                  <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: 600, color: p.inkStrong }}>{tool().name}</Text>
                                  <StatusPill p={p} status={tool().status} />
                                  <If when={prefs()?.defaultAcpToolId === tool().id}>
                                    <View style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 999, backgroundColor: p.accentSoft }}>
                                      <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 500, color: p.ink }}>{tr("默认工具")}</Text>
                                    </View>
                                  </If>
                                  <View style={{ flex: 1 }} />
                                  <If when={!tool().isDefault}>
                                    <Btn p={p} label="设为默认" small disabled={!tool().enabled || !supportsChatAcpProtocol(tool().protocol) || busy() === "defaultTool"} onPress={() => selectDefaultTool(tool().id)} />
                                  </If>
                                  <Btn p={p} label={editing() ? "收起" : "编辑"} small onPress={() => (editing() ? editId.set("") : startEdit(tool()))} />
                                  <Btn p={p} label={confirmRemove() === tool().id ? "确认删除" : "删除"} small tone="danger" disabled={busy() === `remove-${tool().id}`} onPress={() => removeTool(tool().id)} />
                                </View>

                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <Text style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 16, color: p.graphite, fontFamily: FONT_MONO, numberOfLines: 1 }}>
                                    {[tool().command, ...(tool().args ?? [])].join(" ")}
                                  </Text>
                                  <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, flexShrink: 0 }}>
                                    {tool().status === "npx-ready"
                                        ? tr("首次启动自动下载")
                                        : tool().status === "installed"
                                          ? tr("本地命令可用")
                                          : tool().status === "missing"
                                            ? tr("未检测到启动命令")
                                            : tr("状态待检测")}
                                  </Text>
                                </View>

                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr("默认模型")}</Text>
                                  <AcpModelPicker p={p} tool={tool()} disabled={!!busy()}
                                    onChange={(defaultModelId) => void act(`model-${tool().id}`, () => api.acpUpdateTool(tool().id, { defaultModelId }),
                                      defaultModelId ? tr("默认模型已更新") : tr("已设为跟随工具默认"))} />
                                  <View style={{ flex: 1, minWidth: 0 }}>
                                    <If when={!tool().sessionPreview?.models?.length}>
                                      <Text style={{ fontSize: TYPE.micro, color: p.graphite, numberOfLines: 1 }}>{tr("模型目录尚未获取")}</Text>
                                    </If>
                                  </View>
                                  <Btn p={p} label="刷新模型" icon={RefreshCw} small disabled={!api.acpRefreshModels || !!busy()}
                                    onPress={() => void act(`models-${tool().id}`, async () => { await api.acpRefreshModels?.(tool().id, tool().sessionPreview?.revision ?? ""); }, tr("模型目录已刷新"))} />
                                </View>

                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr("审批策略")}</Text>
                                  <PermissionChips p={p} presetId={tool().presetId} value={tool().permissionLevel} disabled={!!busy()} onChange={(value) => changePermission(tool(), value)} />
                                  <View style={{ flex: 1, minWidth: 0 }}>
                                    <If when={saved()}>
                                      <Text style={{ marginLeft: GAP.tight, fontSize: TYPE.micro, color: p.success, numberOfLines: 1 }}>{tr("已保存")}</Text>
                                    </If>
                                  </View>
                                  <Text style={{ fontSize: 11.5, lineHeight: 16, color: tool().enabled ? p.charcoal : p.mist }}>{tool().enabled ? tr("已启用") : tr("已停用")}</Text>
                                  <Toggle p={p} checked={tool().enabled} onChange={(next) => toggleTool(tool(), next)} disabled={busy() === `toggle-${tool().id}`} label={tr("启用 %{name}", { name: tool().name })} />
                                </View>

                                <If when={editing()}>
                                  <View style={{ borderTopWidth: 1, borderTopColor: p.hairline, paddingTop: SPACE.sm, gap: GAP.group }}>
                                    <View style={{ flexDirection: "row", gap: GAP.related }}>
                                      <View style={{ flex: 1, gap: GAP.tight }}>
                                        <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("显示名称")}</Text>
                                        <Input value={editName()} onChange={({ value }) => editName.set(value)} style={inputStyle(p)} />
                                      </View>
                                      <View style={{ flex: 1, gap: GAP.tight }}>
                                        <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("启动命令")}</Text>
                                        <Input value={editCommand()} onChange={({ value }) => editCommand.set(value)} style={{ ...inputStyle(p), fontFamily: FONT_MONO }} />
                                      </View>
                                    </View>
                                    <View style={{ gap: GAP.tight }}>
                                      <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("启动参数（以空格或换行分隔）")}</Text>
                                      <Input multiline testID="edit-acp-args" accessibilityLabel={tr("启动参数（以空格或换行分隔）")}
                                        value={editArgs()} onChange={({ value }) => editArgs.set(value)} style={{ ...multilineInputStyle(p), fontFamily: FONT_MONO }} />
                                    </View>
                                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.group }}>
                                      <View style={{ flex: 1 }} />
                                      <Btn p={p} label="取消" small onPress={() => editId.set("")} />
                                      <Btn p={p} label="保存" tone="primary" small disabled={busy() === "edit"} onPress={saveEdit} />
                                    </View>
                                  </View>
                                </If>
                              </Card>
                            );
                          }}
                        </Each>
                      </If>
                      <Text style={{ fontSize: 11, lineHeight: 15, color: p.mist }}>
                        {tr("点击即保存，对新的审批请求生效。默认由你确认，只读自动拒绝，跳过审批自动允许。其他档位取决于代理支持，当前会话可在输入框单独调整。")}
                      </Text>
                    </View>
                  </If>

                  <If when={acpTab() === "presets"}>
                    <View style={{ gap: GAP.block }}>
                      <If
                        when={filteredPresets().length > 0}
                        else={
                          <View style={{ paddingVertical: SPACE.xl, alignItems: "center" }}>
                            <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite }}>{tr("没有匹配的预设。")}</Text>
                          </View>
                        }
                      >
                        <Each of={filteredPresets()} key={(item) => item.id}>
                          {(preset) => {
                            const item = preset();
                            const added = () => !!item.added;
                            return (
                              <Card p={p} style={{ padding: SPACE.md, flexDirection: "row", alignItems: "center", gap: GAP.group }}>
                                <View style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: p.ash, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                                  <Icon icon={item.installKind === "manual" ? Wrench : Terminal} size={14} style={{ color: p.slate }} />
                                </View>
                                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                                  <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                    <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.charcoal }}>{tr(item.name)}</Text>
                                    <StatusPill p={p} status={item.status} />
                                    <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_MONO }}>{item.id}</Text>
                                  </View>
                                  <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>{tr(item.description)}</Text>
                                  <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_MONO, numberOfLines: 1 }}>
                                    {item.installPackage ? `${item.command} ${(item.args ?? []).join(" ")}` : tr("%{command} · 需手动安装", { command: `${item.command} ${(item.args ?? []).join(" ")}` })}
                                  </Text>
                                </View>
                                <If
                                  when={!added()}
                                  else={<Text style={{ fontSize: 11.5, lineHeight: 16, color: p.mist, flexShrink: 0 }}>{tr("已添加")}</Text>}
                                >
                                  <Btn p={p} label="添加" tone="primary" small icon={Plus} disabled={busy() === `add-${item.id}`} onPress={() => addPreset(item)} />
                                </If>
                              </Card>
                            );
                          }}
                        </Each>
                      </If>
                      <Text style={{ fontSize: 11, lineHeight: 15, color: p.mist }}>
                        {tr("预设来自 PiDeck 内置目录；npx 类会在首次启动时自动下载，npm / 手动安装类需要本机已安装对应 CLI 并完成登录。")}
                      </Text>
                    </View>
                  </If>
                </View>
              </Scroll>
            </View>
          </If>

          {/* 会话导入 */}
          <If when={category() === "imports"}>
            <View style={{ flex: 1, minHeight: 0 }}>
              <View style={{ paddingHorizontal: SPACE.xl, paddingTop: SPACE.xl, gap: GAP.block, flexShrink: 0 }}>
                <View style={{ gap: GAP.related }}>
                  <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.graphite }}>{tr("导入到项目")}</Text>
                  <List horizontal each={wb.projects()} keyExtractor={(project) => project.id} estimatedItemSize={88}
                    style={{ height: 26 }} contentStyle={{ gap: GAP.related }}>
                    {(item) => {
                      const active = () => importProjectId() === item().id;
                      return (
                        <View
                          role="button"
                          focusable
                          accessible
                          accessibilityLabel={tr("导入到项目 %{name}", { name: item().name })}
                          onPress={() => chooseImportProject(item().id)}
                          style={{
                            paddingHorizontal: SPACE.sm,
                            paddingVertical: SPACE.xs,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: active() ? p.accentBorder : p.hairline,
                            backgroundColor: active() ? p.accentSoft : p.paper,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: GAP.tight,
                          }}
                          hoverStyle={{ borderColor: p.hairlineBold }}
                        >
                          <Text style={{ fontSize: 12, lineHeight: 16, color: active() ? p.inkStrong : p.charcoal }}>
                            {item().kind === "chat" ? tr("Chat · 聊天") : item().name}
                          </Text>
                          <Text style={{ fontSize: 10, lineHeight: 13, color: p.mist, fontFamily: FONT_MONO }}>{item().sessionCount}</Text>
                        </View>
                      );
                    }}
                  </List>
                  <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}>
                    {tr("当前目录：%{path} · 导入文件保存在 %{directory}", { path: project()?.path || tr("请选择项目"), directory: importSources()?.importDir ?? tr("本地状态目录") })}
                  </Text>
                </View>

                <View style={{ gap: GAP.related }}>
                  <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.graphite }}>{tr("选择来源")}</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
                    {(importSources()?.sources ?? []).map((item) => {
                      const active = () => importSource() === item.id;
                      return (
                        <View
                          role="button"
                          focusable
                          accessible
                          accessibilityLabel={tr("导入来源 %{name}", { name: tr(item.name) })}
                          tooltip={tip(p, `${tr(item.description)} · ${item.root}`)}
                          onPress={() => chooseSource(item.id)}
                          style={{
                            paddingHorizontal: SPACE.sm,
                            paddingVertical: SPACE.xs,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: active() ? p.accentBorder : p.hairline,
                            backgroundColor: active() ? p.accentSoft : p.paper,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: GAP.tight,
                            opacity: item.available ? 1 : 0.55,
                          }}
                          hoverStyle={{ borderColor: p.hairlineBold }}
                        >
                          <View style={{ width: 5, height: 5, borderRadius: 999, backgroundColor: item.available ? p.success : p.mist }} />
                          <Text style={{ fontSize: 11.5, lineHeight: 15, color: active() ? p.inkStrong : p.charcoal }}>{tr(item.name)}</Text>
                          <If when={item.imported > 0}>
                            <Text style={{ fontSize: 10, lineHeight: 13, color: p.mist, fontFamily: FONT_MONO }}>{item.imported}</Text>
                          </If>
                        </View>
                      );
                    })}
                  </View>
                  <If when={!!source()}>
                    <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}>
                      {source()?.available ? `${tr(source()?.note ?? "")} · ${source()?.root}` : tr("未检测到来源目录：%{root}（%{note}）", { root: source()?.root ?? "", note: tr(source()?.note ?? "") })}
                      {importSource() === "doubaowork" && project()?.kind !== "chat" ? tr(" · 豆包工作会话未记录项目归属，请切换到 Chat 项目导入") : ""}
                    </Text>
                  </If>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                  <Btn
                    p={p}
                    label={scanBusy() ? "正在扫描…" : "扫描会话"}
                    icon={scanBusy() ? undefined : Search}
                    tone="primary"
                    small
                    disabled={scanBusy() || importBusy() || !importProjectId()}
                    onPress={() => void scanImports()}
                  />
                  <If when={!!scanState()}>
                    <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                      {tr("找到 %{total} 个会话 · 已选 %{selected} 个", { total: scanState()?.total ?? 0, selected: selectedPaths().length })}
                    </Text>
                    <View style={{ flex: 1 }} />
                    <Btn p={p} label="全选可导入" small tone="ghost" onPress={() => selectAllImport(true)} />
                    <Btn p={p} label="清空" small tone="ghost" onPress={() => selectAllImport(false)} />
                    <Btn
                      p={p}
                      label={importBusy() ? tr("正在导入…") : tr("导入所选 (%{count})", { count: selectedPaths().length })}
                      tone="primary"
                      small
                      disabled={importBusy() || scanBusy() || selectedPaths().length === 0}
                      onPress={() => void runImport()}
                    />
                  </If>
                  <If when={scanBusy()}>
                    <Spinner p={p} size={13} />
                  </If>
                </View>
              </View>

              <Scroll style={{ flex: 1, minHeight: 0 }}>
                <View style={{ padding: SPACE.xl, gap: GAP.section }}>
                  <If when={!!importReport()}>
                    <View style={{ gap: GAP.tight, padding: SPACE.sm, borderRadius: 8, backgroundColor: importReport()?.failed.length ? p.dangerBg : p.successBg }}>
                      <Text style={{ fontSize: 12, lineHeight: 17, fontWeight: 600, color: importReport()?.failed.length ? p.danger : p.success }}>
                        {tr("导入完成：成功 %{imported} 个，跳过 %{skipped} 个，失败 %{failed} 个", { imported: importReport()?.imported ?? 0, skipped: importReport()?.skipped ?? 0, failed: importReport()?.failed.length ?? 0 })}
                      </Text>
                      {(importReport()?.failed ?? []).slice(0, 3).map((item) => (
                        <Text style={{ fontSize: 11, lineHeight: 15, color: p.danger, numberOfLines: 2 }}>
                          {item.title || item.sourcePath}：{item.error}
                        </Text>
                      ))}
                    </View>
                  </If>

                  <If
                    when={!!scanState() && (scanState()?.sessions.length ?? 0) > 0}
                    else={
                      <If when={!!scanState() && (scanState()?.sessions.length ?? 0) === 0}>
                        <View style={{ paddingVertical: SPACE.xxl, alignItems: "center", gap: GAP.tight }}>
                          <Icon icon={Archive} size={22} style={{ color: p.mist }} />
                          <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.charcoal }}>{tr("当前项目在该来源下没有找到会话")}</Text>
                          <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                            {tr("确认来源目录存在且会话属于项目目录 %{path}；豆包工作会话请选择 Chat 项目。", { path: project()?.path ? tailPath(project()?.path ?? "", 2) : "" })}
                          </Text>
                        </View>
                      </If>
                    }
                  >
                    <List
                      each={scanState()?.sessions ?? []}
                      estimatedItemSize={86}
                      contentStyle={{ gap: GAP.block }}
                      style={{ height: Math.max(0, Math.min(3, scanState()?.sessions.length ?? 0) * (86 + GAP.block) - GAP.block) }}
                      keyExtractor={(item) => `${item.source}:${item.sessionId}:${item.sourcePath}`}
                    >
                      {(item) => {
                        const checked = () => selectedPathSet().has(item().sourcePath);
                        return (
                          <View
                            role="checkbox"
                            focusable
                            accessible
                            accessibilityLabel={tr("选择导入 %{title}", { title: item().title })}
                            onPress={() => {
                              if (!importBusy()) toggleImportPath(item().sourcePath);
                            }}
                            style={{
                              flexDirection: "row",
                              alignItems: "flex-start",
                              gap: GAP.group,
                              padding: SPACE.md,
                              borderRadius: 9,
                              borderWidth: 1,
                              borderColor: checked() ? p.accentBorder : p.hairline,
                              backgroundColor: checked() ? p.accentSoft : p.paper,
                            }}
                            hoverStyle={{ borderColor: p.hairlineBold }}
                          >
                            <View
                              style={{
                                width: 16,
                                height: 16,
                                borderRadius: 4,
                                alignItems: "center",
                                justifyContent: "center",
                                borderWidth: 1,
                                borderColor: checked() ? p.ink : p.hairlineBold,
                                backgroundColor: checked() ? p.ink : p.canvas,
                                flexShrink: 0,
                              }}
                            >
                              <If when={checked()}>
                                <Icon icon={Check} size={11} style={{ color: p.paper }} />
                              </If>
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.charcoal, numberOfLines: 1 }}>{item().title}</Text>
                                <ImportStatusPill p={p} status={item().status} />
                              </View>
                              <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite, numberOfLines: 1 }}>{item().preview || tr("（无文本预览）")}</Text>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist }}>{tr("%{count} 条消息", { count: item().messageCount })}</Text>
                                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist }}>{relTime(item().updatedAt)}</Text>
                                <Text style={{ flex: 1, minWidth: 0, fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_MONO, numberOfLines: 1 }}>{item().cwd || tr("未记录目录")}</Text>
                              </View>
                            </View>
                          </View>
                        );
                      }}
                    </List>
                  </If>

                  {/* 外部 ACP 会话发现 */}
                  <View style={{ paddingTop: SPACE.lg, borderTopWidth: 1, borderTopColor: p.hairline, gap: GAP.related }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                        <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 600, color: p.charcoal }}>{tr("外部 ACP 会话（session/list）")}</Text>
                        <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite, numberOfLines: 2 }}>
                          {tr("扫描已启用的标准 ACP 工具在目标项目目录下的外部会话；导入后登记为 PiDeck ACP 会话，可通过 session/load 恢复续聊。")}
                        </Text>
                      </View>
                      <Btn
                        p={p}
                        label={acpScanBusy() ? "正在扫描 ACP…" : "扫描 ACP 会话"}
                        accessibilityLabel={acpScanBusy() ? tr("正在扫描 ACP 会话") : tr("扫描 ACP 会话")}
                        icon={acpScanBusy() ? undefined : Search}
                        small
                        disabled={acpScanBusy() || acpImportBusy() || !importProjectId()}
                        onPress={() => void scanAcpSessions()}
                      />
                    </View>

                    <If when={!!acpReport()}>
                      <View style={{ gap: GAP.tight, padding: SPACE.sm, borderRadius: 8, backgroundColor: (acpReport()?.failed ?? 0) > 0 ? p.dangerBg : p.successBg }}>
                        <Text style={{ fontSize: 12, lineHeight: 17, fontWeight: 600, color: (acpReport()?.failed ?? 0) > 0 ? p.danger : p.success }}>
                          {tr("ACP 导入完成：成功 %{imported} 个，跳过 %{skipped} 个，失败 %{failed} 个", { imported: acpReport()?.imported ?? 0, skipped: acpReport()?.skipped ?? 0, failed: acpReport()?.failed ?? 0 })}
                        </Text>
                        {(acpReport()?.errors ?? []).slice(0, 3).map((item) => (
                          <Text style={{ fontSize: 11, lineHeight: 15, color: p.danger, numberOfLines: 2 }}>
                            {item.sessionId || tr("未知会话")}：{item.error}
                          </Text>
                        ))}
                      </View>
                    </If>

                    <If when={!!acpScanState()}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                        <Text style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                          {tr("找到 %{total} 个会话 · 未导入 %{remaining} 个 · 已选 %{selected} 个", { total: (acpScanState()?.sessions ?? []).length, remaining: (acpScanState()?.sessions ?? []).filter((item) => !item.imported).length, selected: acpSelected().length })}
                        </Text>
                        <Btn p={p} label="全选未导入" small tone="ghost" onPress={() => selectAllAcp(true)} />
                        <Btn p={p} label="清空" small tone="ghost" onPress={() => selectAllAcp(false)} />
                        <Btn
                          p={p}
                          label={acpImportBusy() ? tr("正在导入 ACP…") : tr("导入 ACP 会话 (%{count})", { count: acpSelected().length })}
                          accessibilityLabel={acpImportBusy() ? tr("正在导入 ACP 会话") : tr("导入 ACP 会话 (%{count})", { count: acpSelected().length })}
                          tone="primary"
                          small
                          disabled={acpImportBusy() || acpScanBusy() || acpSelected().length === 0}
                          onPress={() => void runAcpImport()}
                        />
                        <If when={acpImportBusy()}>
                          <Spinner p={p} size={13} />
                        </If>
                      </View>
                    </If>

                    {(acpScanState()?.errors ?? []).length > 0 ? (
                      <View style={{ gap: GAP.tight, padding: SPACE.sm, borderRadius: 8, backgroundColor: p.warningBg }}>
                        <Text style={{ fontSize: 11.5, lineHeight: 16, fontWeight: 600, color: p.warning }}>{tr("部分 ACP 工具扫描失败")}</Text>
                        {(acpScanState()?.errors ?? []).map((item) => (
                          <Text style={{ fontSize: 11, lineHeight: 15, color: p.charcoal, numberOfLines: 3 }}>
                            {item.toolName}：{item.message}
                          </Text>
                        ))}
                      </View>
                    ) : null}

                    <If when={!!acpScanState() && (acpScanState()?.sessions ?? []).length === 0 && (acpScanState()?.errors ?? []).length === 0}>
                      <View style={{ paddingVertical: SPACE.lg, alignItems: "center", gap: GAP.tight }}>
                        <Text style={{ fontSize: 12, lineHeight: 17, color: p.charcoal }}>{tr("没有发现属于当前项目目录的外部 ACP 会话")}</Text>
                        <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite }}>{tr("请确认目标项目目录正确，且对应 ACP 工具已添加并启用。")}</Text>
                      </View>
                    </If>

                    <List each={acpScanState()?.sessions ?? []} viewport="parent" keyExtractor={acpSessionKey}
                      estimatedItemSize={66} contentStyle={{ gap: GAP.related }}>
                      {(item) => {
                        const checked = () => !item().imported && acpSelection().has(acpSessionKey(item()));
                        const when = () => {
                          const timestamp = item().updatedAt || item().createdAt;
                          return timestamp ? relTime(timestamp) : tr("未知时间");
                        };
                        return (
                          <View
                            role="checkbox"
                            focusable
                            accessible
                            accessibilityLabel={tr("选择 ACP 会话 %{title}", { title: item().title })}
                            onPress={() => {
                              if (!item().imported && !acpImportBusy() && !acpScanBusy()) toggleAcpSession(acpSessionKey(item()));
                            }}
                            style={{
                              flexDirection: "row",
                              alignItems: "flex-start",
                              gap: GAP.group,
                              padding: SPACE.md,
                              borderRadius: 9,
                              borderWidth: 1,
                              borderColor: checked() ? p.accentBorder : p.hairline,
                              backgroundColor: checked() ? p.accentSoft : p.paper,
                              opacity: item().imported ? 0.72 : 1,
                            }}
                            hoverStyle={{ borderColor: p.hairlineBold }}
                          >
                            <View
                              style={{
                                width: 16,
                                height: 16,
                                borderRadius: 4,
                                alignItems: "center",
                                justifyContent: "center",
                                borderWidth: 1,
                                borderColor: item().imported ? p.hairline : checked() ? p.ink : p.hairlineBold,
                                backgroundColor: item().imported ? p.ash : checked() ? p.ink : p.canvas,
                                flexShrink: 0,
                              }}
                            >
                              <If when={checked() || item().imported}>
                                <Icon icon={Check} size={11} style={{ color: item().imported ? p.mist : p.paper }} />
                              </If>
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.charcoal, numberOfLines: 1 }}>{item().title || tr("（无标题会话）")}</Text>
                                <StatusPill p={p} status="outline" label={item().toolName} />
                                <If when={item().imported}>
                                  <StatusPill p={p} status="success" label="已导入" />
                                </If>
                              </View>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_MONO }}>{item().sessionId.slice(0, 12)}</Text>
                                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist }}>{when()}</Text>
                                <Text style={{ flex: 1, minWidth: 0, fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_MONO, numberOfLines: 1 }}>{item().cwd}</Text>
                              </View>
                            </View>
                          </View>
                        );
                      }}
                    </List>
                  </View>
                </View>
              </Scroll>
            </View>
          </If>

          {/* 数据与索引 */}
          <If when={category() === "data"}>
            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <View style={SETTINGS_PAGE}>
                <ConfigSync p={p} wb={wb} />

                <View>
                  <SectionTitle p={p} title="会话内容索引" desc="后台扫描会话 JSONL 建立的全文索引，用于全局搜索定位会话内容" />
                  <Card p={p}>
                    <Row p={p} title="索引状态" desc={
                      wb.indexState().indexing
                        ? tr("正在后台建立索引：%{indexed} / %{total}", { indexed: wb.indexState().indexed, total: wb.indexState().total })
                        : wb.indexState().ready
                          ? tr("已索引 %{indexed} / %{total} 个会话文件，%{errors} 个失败", { indexed: wb.indexState().indexed, total: wb.indexState().total, errors: wb.indexState().errors })
                          : "索引尚未建立，首次启动后会在后台自动扫描会话目录。"
                    }>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.group }}>
                        <View style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: wb.indexState().indexing ? p.info : wb.indexState().ready ? p.success : p.mist }} />
                        <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.charcoal }}>
                          {wb.indexState().indexing ? tr("索引中") : wb.indexState().ready ? tr("就绪") : tr("未建立")}
                        </Text>
                      </View>
                    </Row>
                    <Row p={p} title="维护索引" desc="重建会清空现有内容索引并重新后台扫描全部会话，期间搜索仍可用但结果可能逐步补齐。" last>
                      <View style={{ flexDirection: "row", gap: GAP.related }}>
                        <Btn p={p} label="刷新状态" icon={RefreshCw} small onPress={() => wb.refreshIndex()} />
                        <Btn p={p} label="重建索引" small disabled={wb.indexState().indexing} onPress={() => wb.rebuildIndex()} />
                      </View>
                    </Row>
                  </Card>
                </View>

                <View>
                  <SectionTitle p={p} title="额外会话目录" desc="用于“会话导入”扫描默认目录之外的位置" />
                  <Card p={p}>
                    <Row p={p} title="自定义 pi 会话目录" desc="来源“PiDeck 外置目录”会同时扫描 ~/.pi/agent/sessions 与此目录下的 JSONL。">
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, width: 330 }}>
                        <Input value={customPiDir()} onChange={({ value }) => customPiDir.set(value)} placeholder={tr("例如 D:\\pi\\sessions")} style={{ ...inputStyle(p), flex: 1, minWidth: 0, fontFamily: FONT_MONO }} />
                        <Btn p={p} label="保存" small tone="primary" disabled={busy() === "piDir"} onPress={savePiDir} />
                      </View>
                    </Row>
                    <Row p={p} title="Kimi Work 共享目录" desc="留空时自动探测 daimon-storage.json 与常见 daimon-share 位置。" last>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, width: 330 }}>
                        <Input value={kimiShareRoot()} onChange={({ value }) => kimiShareRoot.set(value)} placeholder={tr("例如 D:\\daimon-share")} style={{ ...inputStyle(p), flex: 1, minWidth: 0, fontFamily: FONT_MONO }} />
                        <Btn p={p} label="保存" small tone="primary" disabled={busy() === "kimiShare"} onPress={saveKimiShare} />
                      </View>
                    </Row>
                  </Card>
                </View>

                <View>
                  <SectionTitle p={p} title="本地存储位置" desc="本地数据单独存储，不会修改旧版 PiDeck 的数据" />
                  <Card p={p}>
                    {(
                      [
                        ["状态目录", data()?.paths.stateDir ?? "—", "data"],
                        ["安装目录", data()?.paths.installDir ?? wb.info()?.installDir ?? "—", "install"],
                        ["pi 配置目录", data()?.paths.piAgentDir ?? wb.info()?.piAgentDir ?? "—", "piAgent"],
                        ["设置文件", data()?.paths.settingsFile ?? "—", null],
                        ["工作区数据", data()?.paths.workspaceFile ?? "—", null],
                        ["内容索引", data()?.paths.indexFile ?? "—", null],
                        ["ACP 会话归档", data()?.paths.acpArchiveDir ?? "—", null],
                        ["导入登记表", data()?.paths.importCatalogFile ?? "—", null],
                        ["导入副本目录", data()?.paths.importsDir ?? "—", null],
                        ["旧版 PiDeck 数据（只读）", data()?.paths.legacyDataDir ?? "—", "legacyData"],
                      ] as Array<[string, string, AppDirectoryKind | null]>
                    ).map(([label, value, dirKind], index) => (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: GAP.group,
                          paddingHorizontal: SPACE.lg,
                          paddingVertical: SPACE.sm,
                          borderTopWidth: index === 0 ? 0 : 1,
                          borderTopColor: p.hairline,
                        }}
                      >
                        <Text style={{ width: 150, fontSize: 11.5, lineHeight: 16, color: p.graphite }}>{tr(label)}</Text>
                        <Text style={{ flex: 1, minWidth: 0, fontSize: 11, lineHeight: 15, color: p.charcoal, fontFamily: FONT_MONO, numberOfLines: 1 }}>{value}</Text>
                        {dirKind ? (
                          <Btn
                            p={p}
                            small
                            tone="ghost"
                            icon={FolderOpen}
                            label="打开"
                            accessibilityLabel={tr("打开%{label}", { label: tr(label) })}
                            onPress={() => void wb.openAppDir(dirKind)}
                          />
                        ) : null}
                      </View>
                    ))}
                  </Card>
                </View>
              </View>
            </Scroll>
          </If>

          {/* 软件更新 */}
          <If when={category() === "update"}>
            {() => {
              return (
                <Scroll style={{ flex: 1, minHeight: 0 }}>
                  <View style={SETTINGS_PAGE}>
                    <Card p={p} style={{ padding: SPACE.lg, flexDirection: "row", alignItems: "center", gap: GAP.group }}>
                      <View style={{ width: 40, height: 40, borderRadius: 11, backgroundColor: p.ink, alignItems: "center", justifyContent: "center" }}>
                        <Icon icon={CloudDownload} size={19} style={{ color: p.paper }} />
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                          <Text style={{ fontSize: 15, lineHeight: 20, fontWeight: 700, color: p.inkStrong }}>PiDeck</Text>
                          <View style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 999, backgroundColor: isNativeUpdater() ? p.brandSoft : p.ash }}>
                            <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 600, color: isNativeUpdater() ? p.brand : p.graphite }}>
                              {isNativeUpdater() ? tr("在线更新") : tr("模拟发布")}
                            </Text>
                          </View>
                        </View>
                        <Text style={{ fontSize: 12, lineHeight: 16, color: p.graphite }}>
                          {tr("当前版本 v%{version} · 构建 %{build}", { version: up()?.currentVersion ?? wb.info()?.version ?? "0.1.0", build: up()?.build ?? 1 })}
                          <If when={isNativeUpdater() && !!up()?.runningPackage}>
                            {tr(" · 热更包已激活（主程序 v%{version} · b%{build}）", { version: up()?.shellVersion ?? up()?.actualVersion ?? "", build: up()?.shellBuild ?? 1 })}
                          </If>
                          <If when={!isNativeUpdater() && !!up() && up()?.actualVersion !== up()?.currentVersion}>
                            {tr(" · 真实程序版本 v%{version}", { version: up()?.actualVersion ?? "" })}
                          </If>
                        </Text>
                      </View>
                      <Btn
                        p={p}
                        tone="primary"
                        label={upBusy() === "check" ? "检测中…" : "检测更新"}
                        icon={RefreshCw}
                        disabled={upBusy() !== "" || upRelease()?.phase === "downloading" || upRelease()?.phase === "ready"}
                        onPress={() => void wb.checkUpdate()}
                        accessibilityLabel={tr("检测更新")}
                      />
                    </Card>

                    <Card p={p} style={{ padding: SPACE.md, flexDirection: "row", alignItems: "flex-start", gap: GAP.related, backgroundColor: p.ash }}>
                      <Icon icon={Info} size={14} style={{ color: p.graphite }} />
                      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                        <Text style={{ fontSize: 12, lineHeight: 17, fontWeight: 600, color: p.charcoal }}>
                          {isNativeUpdater()
                            ? tr("当前更新源 · %{source}", { source: activeUpdateSource() })
                            : tr("本地模拟发布通道")}
                        </Text>
                        <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite, fontFamily: up()?.customFeedUrl ? FONT_MONO : FONT_SANS }}>
                          {isNativeUpdater()
                            ? (up()?.updateSource === "custom" ? up()?.customFeedUrl : tr("更新包经过 Ed25519 签名校验，支持增量下载。"))
                            : tr(up()?.feed ?? "所有检测、下载、安装与重启都在本地模拟，不发起网络请求、不下载真实安装包，也不会替换当前程序。")}
                        </Text>
                      </View>
                    </Card>

                    <If when={!!wb.updater.notice()}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm, borderRadius: 8, backgroundColor: p.successBg }}>
                        <Icon icon={CircleCheck} size={14} style={{ color: p.success }} />
                        <Text style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 16, color: p.success }}>{wb.updater.notice()}</Text>
                      </View>
                    </If>

                    <If when={!!wb.updater.error()}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm, borderRadius: 8, backgroundColor: p.dangerBg }}>
                        <Icon icon={CircleAlert} size={14} style={{ color: p.danger }} />
                        <Text style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 16, color: p.danger }}>{wb.updater.error()}</Text>
                      </View>
                    </If>

                    <View>
                      <SectionTitle
                        p={p}
                        title="更新状态"
                        desc={isNativeUpdater()
                          ? "优先使用热更新，必要时更新主程序。"
                          : "通道决定模拟生成的下一版本号；可随时重置回真实应用版本。"}
                        right={
                          <If when={!isNativeUpdater()}>
                            <Btn
                              p={p}
                              tone="ghost"
                              small
                              label="重置模拟"
                              icon={RotateCcw}
                              disabled={upBusy() !== ""}
                              onPress={() => void wb.resetUpdate()}
                              accessibilityLabel="重置模拟更新"
                            />
                          </If>
                        }
                      />
                      <Card p={p}>
                        <If when={!up()}>
                          <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.lg, flexDirection: "row", alignItems: "center", gap: GAP.group }}>
                            <Spinner p={p} size={13} />
                            <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.graphite }}>{tr("正在读取更新状态…")}</Text>
                          </View>
                        </If>
                        <If when={!!up()}>
                          <Row
                            p={p}
                            title="发布通道"
                            desc={isNativeUpdater()
                              ? (up()?.channel === "beta" ? "测试版：提前体验新功能，可能不够稳定。" : "稳定版：只接收正式发布的版本。")
                              : (up()?.channel === "beta" ? "测试版：按 beta 序号递增，可转正为同核心版本号的稳定版" : "稳定版：每次检测生成下一个次版本号（如 0.1.0 → 0.2.0）")}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                              <View
                                role="button"
                                focusable
                                accessible
                                accessibilityLabel={tr("更新通道 稳定版")}
                                onPress={() => {
                                  if (upBusy() === "" && up()?.channel !== "stable") void wb.updateUpdaterPrefs({ channel: "stable" });
                                }}
                                style={{
                                  paddingHorizontal: SPACE.sm,
                                  paddingVertical: SPACE.xs,
                                  borderRadius: 6,
                                  backgroundColor: up()?.channel === "stable" ? p.ink : "transparent",
                                  borderWidth: 1,
                                  borderColor: up()?.channel === "stable" ? p.ink : p.hairline,
                                }}
                              >
                                <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 500, color: up()?.channel === "stable" ? p.paper : p.graphite }}>{tr("稳定版")}</Text>
                              </View>
                              <View
                                role="button"
                                focusable
                                accessible
                                accessibilityLabel={tr("更新通道 测试版")}
                                onPress={() => {
                                  if (upBusy() === "" && up()?.channel !== "beta") void wb.updateUpdaterPrefs({ channel: "beta" });
                                }}
                                style={{
                                  paddingHorizontal: SPACE.sm,
                                  paddingVertical: SPACE.xs,
                                  borderRadius: 6,
                                  backgroundColor: up()?.channel === "beta" ? p.ink : "transparent",
                                  borderWidth: 1,
                                  borderColor: up()?.channel === "beta" ? p.ink : p.hairline,
                                }}
                              >
                                <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 500, color: up()?.channel === "beta" ? p.paper : p.graphite }}>{tr("测试版")}</Text>
                              </View>
                            </View>
                          </Row>

                          <If when={isNativeUpdater()}>
                            <UpdateSourceSettings wb={wb} p={p} />
                          </If>

                          <If when={upBusy() === "check"}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, borderTopWidth: 1, borderTopColor: p.hairline }}>
                              <Spinner p={p} size={13} />
                              <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.charcoal }}>
                                {isNativeUpdater() ? tr("正在拉取并验签更新清单…") : tr("正在检测模拟发布通道…")}
                              </Text>
                            </View>
                          </If>

                          <If when={upBusy() === "install"}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.group, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, borderTopWidth: 1, borderTopColor: p.hairline }}>
                              <Spinner p={p} size={13} />
                              <View style={{ flex: 1, gap: GAP.tight }}>
                                <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.charcoal }}>
                                  {isNativeUpdater()
                                    ? (upRelease()?.kind === "package" ? tr("正在切换热更代码包并重启…") : tr("正在安装主程序更新并重启…"))
                                    : tr("正在安装并重启（模拟）…")}
                                </Text>
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                                  {isNativeUpdater()
                                    ? tr("应用将自动重启并加载已校验的新版本。")
                                    : tr("不会退出或替换当前程序，仅写入模拟安装记录。")}
                                </Text>
                              </View>
                            </View>
                          </If>

                          <If when={upBusy() !== "check" && upBusy() !== "install"}>
                            <If when={!upRelease()}>
                              <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, gap: GAP.tight, borderTopWidth: 1, borderTopColor: p.hairline }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                  <Icon
                                    icon={up()?.lastCheckResult === "installed" || up()?.lastCheckResult === "up-to-date" ? CircleCheck : Info}
                                    size={14}
                                    style={{ color: up()?.lastCheckResult === "installed" || up()?.lastCheckResult === "up-to-date" ? p.success : p.graphite }}
                                  />
                                  <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.charcoal }}>
                                    {up()?.lastCheckResult === "installed"
                                      ? tr("已通过模拟安装切换到 v%{version}", { version: up()?.currentVersion ?? "" })
                                      : up()?.lastCheckAt
                                        ? tr("已是最新版本")
                                        : tr("尚未检测更新")}
                                  </Text>
                                </View>
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                                  {isNativeUpdater()
                                    ? (up()?.lastCheckAt
                                        ? tr("当前运行版本已是更新源中的最新版本。")
                                        : tr("点击右上角「检测更新」，检查热更新和主程序更新。"))
                                    : (up()?.lastCheckResult === "installed"
                                        ? tr("模拟安装记录已保存；再次检测会基于当前模拟版本生成下一版本。")
                                        : up()?.lastCheckAt
                                          ? tr("模拟通道当前没有可用更新。")
                                          : tr("点击右上角「检测更新」，按当前通道生成一个模拟新版本。"))}
                                </Text>
                              </View>
                            </If>

                            <If when={upRelease()?.phase === "available"}>
                              <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, gap: GAP.group, borderTopWidth: 1, borderTopColor: p.hairline }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <View style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 999, backgroundColor: "rgba(29,78,216,0.08)" }}>
                                    <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 600, color: p.info }}>
                                      {isNativeUpdater()
                                        ? (upRelease()?.kind === "package" ? tr("代码热更新") : tr("主程序更新"))
                                        : tr("发现新版本")}
                                    </Text>
                                  </View>
                                  <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_MONO }}>
                                    v{upRelease()?.version}
                                    <If when={isNativeUpdater() && upRelease()?.kind === "package" && !!upRelease()?.build}>
                                      {" "}· build {upRelease()?.build}
                                    </If>
                                  </Text>
                                </View>
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                                  {isNativeUpdater()
                                    ? (upRelease()?.kind === "package"
                                        ? tr("完整包 %{size} · 本地已有上一版热更包时，优先下载增量补丁", { size: bytesText(upRelease()?.size ?? 0) })
                                        : tr("主程序更新 · 支持增量下载与签名校验%{suffix}", { suffix: upRelease()?.shellOnly ? tr("（仅更新主程序）") : "" }))
                                    : tr("约 %{size} · 模拟发布于 %{date}%{suffix}", { size: bytesText(upRelease()?.size ?? 0), date: new Date(upRelease()?.releasedAt ?? 0).toLocaleDateString(), suffix: up()?.autoDownload ? tr(" · 自动下载已开启") : "" })}
                                </Text>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <Btn
                                    p={p}
                                    tone="primary"
                                    small
                                    label={upBusy() === "download" ? "下载中…" : "立即下载"}
                                    icon={CloudDownload}
                                    disabled={upBusy() !== "" || upRelease()?.canInstall === false}
                                    onPress={() => void wb.downloadUpdate()}
                                    accessibilityLabel={isNativeUpdater() ? "下载更新" : "下载模拟更新"}
                                  />
                                </View>
                              </View>
                            </If>

                            <If when={upRelease()?.phase === "downloading"}>
                              <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, gap: GAP.group, borderTopWidth: 1, borderTopColor: p.hairline }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.charcoal }}>
                                    {isNativeUpdater()
                                      ? tr("正在下载 v%{version}%{kind}", { version: upRelease()?.version ?? "", kind: upRelease()?.kind === "package" ? tr("（热更包）") : tr("（主程序）") })
                                      : tr("正在下载 v%{version}（模拟）", { version: upRelease()?.version ?? "" })}
                                  </Text>
                                  <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_MONO }}>
                                    {Math.round(upRelease()?.progress ?? 0)}%
                                  </Text>
                                </View>
                                <Progress
                                  value={Math.max(0, Math.min(100, upRelease()?.progress ?? 0))}
                                  accessibilityLabel={tr("更新下载进度 %{percent}%", { percent: Math.round(upRelease()?.progress ?? 0) })}
                                  trackStyle={{ height: 6, borderRadius: 999, backgroundColor: p.ash, overflow: "hidden" }}
                                  indicatorStyle={{
                                    height: 6,
                                    borderRadius: 999,
                                    backgroundColor: p.brand,
                                    transitionProperty: "all",
                                    transitionDuration: 220,
                                    transitionTimingFunction: "ease-out",
                                  }}
                                />
                                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
                                  <Text style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 16, color: p.graphite, fontFamily: isNativeUpdater() ? FONT_MONO : FONT_SANS }}>
                                    {isNativeUpdater()
                                      ? (upRelease()?.totalBytes
                                          ? `${bytesText(upRelease()?.receivedBytes ?? 0)} / ${bytesText(upRelease()?.totalBytes ?? 0)}`
                                          : tr("已接收 %{size}", { size: bytesText(upRelease()?.receivedBytes ?? 0) }))
                                      : tr("进度由本地状态机推进，不会发起网络请求。")}
                                  </Text>
                                  <If when={!isNativeUpdater() || upRelease()?.kind === "shell"}>
                                    <Btn
                                      p={p}
                                      tone="ghost"
                                      small
                                      label="取消下载"
                                      disabled={!isNativeUpdater() && upBusy() !== ""}
                                      onPress={() => void wb.cancelUpdateDownload()}
                                      accessibilityLabel={isNativeUpdater() ? "取消下载更新" : "取消下载模拟更新"}
                                    />
                                  </If>
                                </View>
                              </View>
                            </If>

                            <If when={upRelease()?.phase === "ready"}>
                              <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, gap: GAP.group, borderTopWidth: 1, borderTopColor: p.hairline }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                  <Icon icon={PackageCheck} size={15} style={{ color: p.success }} />
                                  <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.charcoal }}>
                                    {isNativeUpdater()
                                      ? tr("v%{version}%{build} 已下载并完成 Ed25519 签名校验", { version: upRelease()?.version ?? "", build: upRelease()?.build ? ` (build ${upRelease()?.build})` : "" })
                                      : tr("v%{version} 已下载并完成模拟校验", { version: upRelease()?.version ?? "" })}
                                  </Text>
                                </View>
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                                  {isNativeUpdater()
                                    ? (deltaSavedPercent() !== null
                                        ? tr("增量补丁生效：实际仅下载 %{transferred}（完整包 %{size}，节省 %{percent}%）。", { transferred: bytesText(upRelease()?.transferredBytes ?? 0), size: bytesText(upRelease()?.size ?? 0), percent: deltaSavedPercent() ?? 0 })
                                        : upRelease()?.transferredBytes
                                          ? tr("实际下载 %{size}，校验通过，重启后立即生效。", { size: bytesText(upRelease()?.transferredBytes ?? 0) })
                                          : tr("校验通过，重启后立即生效。"))
                                    : tr("点击「重启并安装」会写入模拟安装记录并切换到新版本号，不会关闭应用或修改真实文件。")}
                                </Text>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <Btn
                                    p={p}
                                    tone="primary"
                                    small
                                    label={isNativeUpdater()
                                      ? (upRelease()?.kind === "package" ? "立即重启生效" : "安装并重启")
                                      : "重启并安装（模拟）"}
                                    icon={PackageCheck}
                                    disabled={upBusy() !== ""}
                                    onPress={() => {
                                      if (isNativeUpdater() && wb.runningSessionCount() > 0) {
                                        restartConfirm.set(true);
                                        return;
                                      }
                                      void wb.installUpdate();
                                    }}
                                    accessibilityLabel={isNativeUpdater() ? "立即重启并应用更新" : "重启并安装模拟更新"}
                                  />
                                  <If when={isNativeUpdater() && upRelease()?.kind === "shell"}>
                                    <Btn
                                      p={p}
                                      tone="ghost"
                                      small
                                      label="退出时安装"
                                      disabled={upBusy() !== ""}
                                      onPress={() => void wb.installUpdateOnQuit()}
                                      accessibilityLabel="退出时安装更新"
                                    />
                                  </If>
                                  <If when={!isNativeUpdater()}>
                                    <Btn
                                      p={p}
                                      tone="ghost"
                                      small
                                      label="稍后安装"
                                      disabled={upBusy() !== ""}
                                      onPress={() => wb.showToast(tr("已保留下载完成的模拟更新，可随时回来安装"), "info")}
                                      accessibilityLabel="稍后安装模拟更新"
                                    />
                                  </If>
                                </View>
                              </View>
                            </If>
                          </If>
                        </If>
                      </Card>
                    </View>

                    <If when={!!upRelease() && (upRelease()?.notes?.length ?? 0) > 0}>
                      <View>
                        <SectionTitle
                          p={p}
                          title={tr("更新内容 · v%{version}", { version: upRelease()?.version ?? "" })}
                          desc={isNativeUpdater() ? "来自已验签的更新清单发布说明。" : "模拟发布说明，仅用于演练更新流程与展示。"}
                        />
                        <Card p={p}>
                          <Each of={upRelease()?.notes ?? []} key={(note) => note}>
                            {(getNote, index) => (
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "flex-start",
                                  gap: GAP.related,
                                  paddingHorizontal: SPACE.lg,
                                  paddingVertical: SPACE.sm,
                                  borderTopWidth: index() === 0 ? 0 : 1,
                                  borderTopColor: p.hairline,
                                }}
                              >
                                <View style={{ width: 4, height: 4, borderRadius: 999, backgroundColor: p.mist, marginTop: SPACE.xs }} />
                                <Text style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 17, color: p.charcoal }}>{isNativeUpdater() ? getNote() : tr(getNote())}</Text>
                              </View>
                            )}
                          </Each>
                        </Card>
                      </View>
                    </If>

                    <View>
                      <SectionTitle p={p} title="自动更新" desc="控制启动自动检查与发现更新后自动下载行为。" />
                      <Card p={p}>
                        <Row p={p} title="启动时自动检查更新" desc="应用启动后静默检测一次；有新版本时按下方偏好处理。">
                          <Toggle
                            p={p}
                            checked={!!up()?.autoCheck}
                            disabled={upBusy() !== ""}
                            label="启动时自动检查更新"
                            onChange={(next) => void wb.updateUpdaterPrefs({ autoCheck: next })}
                          />
                        </Row>
                        <Row p={p} title="检测到更新后自动下载" desc="发现可用版本后自动下载，完成后等待你确认重启生效。" last>
                          <Toggle
                            p={p}
                            checked={!!up()?.autoDownload}
                            disabled={upBusy() !== ""}
                            label="检测到更新后自动下载"
                            onChange={(next) => void wb.updateUpdaterPrefs({ autoDownload: next })}
                          />
                        </Row>
                      </Card>
                    </View>

                    <View>
                      <SectionTitle
                        p={p}
                        title="版本记录"
                        desc={isNativeUpdater()
                          ? "热更新不会改变主程序版本号。"
                          : "模拟安装只影响这里的版本号，不会改变打包版本元数据。"}
                      />
                      <Card p={p}>
                        <Row
                          p={p}
                          title={isNativeUpdater() ? "当前运行版本" : "模拟当前版本"}
                          desc={isNativeUpdater()
                            ? (up()?.runningPackage ? "正在使用热更新版本。" : "正在使用主程序自带的版本。")
                            : "安装模拟更新后递增；重置模拟可回到真实应用版本。"}
                        >
                          <Text style={{ fontSize: 12, lineHeight: 16, color: p.charcoal, fontFamily: FONT_MONO }}>
                            v{up()?.currentVersion ?? wb.info()?.version ?? "0.1.0"} · b{up()?.build ?? 1}
                          </Text>
                        </Row>
                        <Row
                          p={p}
                          title={isNativeUpdater() ? "主程序版本" : "真实应用版本"}
                          desc={isNativeUpdater()
                            ? (up()?.packagesSupported ? "支持热更新。" : "不支持热更新。")
                            : "来自打包元数据，模拟安装不会修改它。"}
                          last
                        >
                          <Text style={{ fontSize: 12, lineHeight: 16, color: p.graphite, fontFamily: FONT_MONO }}>
                            v{up()?.shellVersion ?? up()?.actualVersion ?? wb.info()?.version ?? "0.1.0"}
                            <If when={isNativeUpdater()}>
                              {" "}· b{up()?.shellBuild ?? 1}
                            </If>
                          </Text>
                        </Row>
                      </Card>
                    </View>

                    <If when={up()?.lastCheckAt}>
                      <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist }}>
                        {tr("上次检查：%{time} · 上次结果：%{result}", { time: relTime(up()?.lastCheckAt ?? 0), result: up()?.lastCheckResult === "installed" ? tr("模拟安装完成") : up()?.lastCheckResult === "available" ? tr("发现可用更新") : tr("已是最新版本") })}
                      </Text>
                    </If>
                  </View>
                </Scroll>
              );
            }}
          </If>

          {/* 关于 */}
          <If when={category() === "about"}>
            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <View style={SETTINGS_PAGE}>
                <Card p={p} style={{ padding: SPACE.lg, flexDirection: "row", alignItems: "center", gap: GAP.group }}>
                  <Image src={appIcon} style={{ width: 40, height: 40, objectFit: "contain", flexShrink: 0 }} />
                  <View style={{ flex: 1, gap: GAP.tight }}>
                    <Text style={{ fontSize: 15, lineHeight: 20, fontWeight: 700, color: p.inkStrong }}>PiDeck</Text>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: p.graphite }}>{tr("版本 %{version}", { version: appVersion() ?? "—" })}</Text>
                  </View>
                </Card>

                <View>
                  <SectionTitle p={p} title="问题反馈" />
                  <Card p={p}>
                    <Row p={p} title="报告问题" desc="在 GitHub 打开草稿，只预填 PiDeck 版本和平台信息；不会附上日志或会话。" last>
                      <Btn p={p} small tone="outline" icon={ExternalLink} label="报告问题" onPress={() => void wb.openFileLink(nshFeedbackUrl(appVersion(), platform.os, platform.version))} />
                    </Row>
                    <Row p={p} title="已知问题" desc="新版和两个版本共有的未解决问题。">
                      <Btn p={p} small tone="outline" icon={ExternalLink} label="查看已知问题" onPress={() => void wb.openFileLink(NSH_KNOWN_ISSUES_URL)} />
                    </Row>
                  </Card>
                </View>

                <View>
                  <SectionTitle p={p} title="架构说明" />
                  <Card p={p}>
                    <Row p={p} title="Rust 核心" desc="pideck-core 提供项目与会话读取、内容索引、本地项目与分组、会话导入、ACP 运行时与设置存储。" />
                    <Row p={p} title="ACP 协议" desc="实现标准 Agent Client Protocol v1：initialize / session/new / session/load / session/prompt / session/cancel 与权限请求自动代答。" />
                    <Row p={p} title="会话归档" desc="新建的 ACP 会话可从归档中恢复，旧版归档仅供读取。" />
                    <Row p={p} title="旧版数据只读" desc="旧版 Electron PiDeck 的 projects.json、session-catalog.json 与 acp-sessions 只读复用，不会被改写。" last />
                  </Card>
                </View>

                <View>
                  <SectionTitle p={p} title="运行环境" />
                  <Card p={p}>
                    <Row p={p} title="状态目录" desc={wb.info()?.stateDir ?? data()?.paths.stateDir ?? "—"}>
                      <Btn p={p} small tone="outline" icon={FolderOpen} label="打开" accessibilityLabel="打开状态目录" onPress={() => void wb.openAppDir("data")} />
                    </Row>
                    <Row p={p} title="安装目录" desc={wb.info()?.installDir ?? data()?.paths.installDir ?? "—"}>
                      <Btn p={p} small tone="outline" icon={FolderOpen} label="打开" accessibilityLabel="打开安装目录" onPress={() => void wb.openAppDir("install")} />
                    </Row>
                    <Row p={p} title="旧版 PiDeck 数据（只读复用）" desc={data()?.paths.legacyDataDir ?? wb.info()?.dataDir ?? "—"} last>
                      <Btn p={p} small tone="outline" icon={FolderOpen} label="打开" accessibilityLabel="打开旧版数据目录" onPress={() => void wb.openAppDir("legacyData")} />
                    </Row>
                  </Card>
                </View>
              </View>
            </Scroll>
          </If>
        </View>
      </View>
    </Dialog>
    <If when={restartConfirm()}>
      <Dialog
        open
        animation={dialogAnimation(props.wb)}
        accessibilityLabel={tr("确认重启并停止会话")}
        style={{
          width: 420, maxWidth: "92%",
          alignSelf: "center", marginHorizontal: "auto", marginVertical: "auto",
          borderRadius: 12, backgroundColor: p.paper,
          borderWidth: 1, borderColor: p.hairlineStrong,
          boxShadow: p.shadowModal,
          padding: SPACE.lg,
          gap: GAP.group,
        }}
        onCancel={() => restartConfirm.set(false)}
        onOpenChange={({ open }) => {
          if (!open) restartConfirm.set(false);
        }}
      >
        <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: 650, color: p.inkStrong }}>
          {tr("有 %{count} 个会话正在运行", { count: wb.runningSessionCount() })}
        </Text>
        <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite }}>
          {tr("重启会停止这些会话。未完成的回复不会继续，已写入的内容会保留。")}
        </Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: GAP.related }}>
          <Btn p={p} tone="ghost" small label="取消" onPress={() => restartConfirm.set(false)} accessibilityLabel={tr("取消重启")} />
          <Btn
            p={p}
            tone="primary"
            small
            label="停止并重启"
            disabled={upBusy() !== ""}
            onPress={() => {
              restartConfirm.set(false);
              void wb.installUpdate();
            }}
            accessibilityLabel={tr("确认停止会话并重启")}
          />
        </View>
      </Dialog>
    </If>
    </>
  );
}
