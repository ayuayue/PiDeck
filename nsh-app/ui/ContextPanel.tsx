import { tr } from './i18n';
import { computed, Scroll, Text, View } from "nsh";
import { ChevronRight, CircleAlert, Copy, FolderOpen } from "nsh-icon-lucide";
import { AcpToolLogo } from "./BackendPicker";
import {
  extraAcpConfigOptions,
  findAcpThoughtOption,
  formatAcpConfigOptionValue,
  ProviderBadge,
  providerLabel,
  THINKING_LEVELS,
} from "./ComposerPickers";
import { Icon } from "./icon";
import type { AcpConfigOption, AcpToolInfo, ModelInfo, Project, Session } from "./api";
import {
  formatCostCny,
  formatCostUsd,
  formatDurationMs,
  formatPercent,
  formatRate,
  formatTokens,
  formatTokensExact,
  sessionCacheRate,
  type SessionMetricsSnapshot,
} from "./sessionMetrics";
import type { Palette } from "./theme";
import {
  basename,
  EASE_OUT,
  FONT_MONO,
  FONT_SANS,
  GAP,
  RADIUS,
  SPACE,
  TABULAR_NUMS,
  TYPE,
} from "./theme";
import { fileManagerAction, type ViewMode, type Workbench } from "./workbench";
import { Dot, IconButton, Pill, tip } from "./widgets";

export type EngineBadgeTone = "running" | "success" | "warning" | "danger" | "neutral";

export interface EngineBadge {
  label: string;
  tone: EngineBadgeTone;
  pulse?: boolean;
}

export interface ContextViewModelInput {
  view: ViewMode;
  project: Project | null;
  session: Session | null;
  newSessionTitle: string;
  usesAcp: boolean;
  acpTools: AcpToolInfo[];
  draftToolId: string;
  chatModel: ModelInfo | null;
  hasModels: boolean;
  chatThinkingLevel: string;
  chatConfigOptions?: AcpConfigOption[];
  chatStatus: string;
  chatStreaming: boolean;
  chatPreparing: boolean;
  chatSending: boolean;
  chatStopping: boolean;
  chatCompacting: boolean;
  chatRetrying: boolean;
  chatError: string;
  chatSessionFile: string | null;
}

export interface ContextViewModel {
  title: string;
  subtitle: string;
  engineBadge: EngineBadge;
  chatError: string;
  backendKind: "pi" | "acp" | "dsh";
  backendLabel: string;
  acpTool: AcpToolInfo | null;
  acpReadOnly: boolean;
  modelDisplay: string;
  modelFull: string;
  modelProvider: string;
  modelId: string;
  canPickModel: boolean;
  showThinking: boolean;
  thinkingLabel: string;
  thinkingRaw: string;
  canPickThinking: boolean;
  acpPresets: Array<{ id: string; name: string; value: string }>;
  sessionFileLabel: string;
  sessionFilePath: string;
  sessionFilePlaceholder: string;
}

const THINKING_LABEL_MAP = new Map(THINKING_LEVELS.map((item) => [item.level, item.label]));

export function formatThinkingLevel(level: string | null | undefined): string {
  const clean = (level ?? "").trim();
  if (!clean) return "—";
  const label = THINKING_LABEL_MAP.get(clean);
  return label ? tr(label) : clean;
}

/** 保留完整可读模型名供原生单行省略自适应抽屉宽度，仅剥离纯斜杠路由前缀。 */
export function formatModelDisplay(nameOrId: string | null | undefined): string {
  const clean = (nameOrId ?? "").trim();
  if (!clean) return "—";
  if (!/\s/.test(clean) && clean.includes("/")) {
    return clean.split("/").filter(Boolean).pop() ?? clean;
  }
  return clean;
}

export function formatSessionFileDisplay(path: string): string {
  const clean = path.trim();
  if (!clean) return "—";
  const name = basename(clean);
  if (name.length <= 30) return name;
  const dot = name.lastIndexOf(".");
  if (dot > 16 && name.length - dot <= 8) {
    const ext = name.slice(dot);
    const stem = name.slice(0, dot);
    return `${stem.slice(0, 16)}…${stem.slice(-6)}${ext}`;
  }
  return `${name.slice(0, 18)}…${name.slice(-8)}`;
}

function resolveEngineBadge(input: ContextViewModelInput, acpReadOnly: boolean): EngineBadge {
  if (input.view === "home") {
    return { label: "未选会话", tone: "neutral" };
  }
  if (input.chatCompacting) {
    return { label: "压缩中", tone: "running", pulse: true };
  }
  if (input.chatRetrying) {
    return { label: "重试中", tone: "warning", pulse: true };
  }
  if (input.chatStopping || input.chatStatus === "stopping") {
    return { label: "停止中", tone: "warning" };
  }
  if (input.chatPreparing || input.chatStatus === "preparing") {
    return { label: "准备中", tone: "running", pulse: true };
  }
  if (input.chatStreaming || input.chatStatus === "streaming") {
    return { label: "正在生成", tone: "running", pulse: true };
  }
  if (input.chatSending || input.chatStatus === "sending") {
    return { label: "发送中", tone: "running", pulse: true };
  }
  if (input.chatStatus === "error" || !!input.chatError.trim()) {
    return { label: "出错", tone: "danger" };
  }
  if (input.chatStatus === "ready") {
    return { label: "已就绪", tone: "success" };
  }
  if (input.view === "new") {
    return { label: "待发送", tone: "neutral" };
  }
  if (acpReadOnly) {
    return { label: "只读归档", tone: "neutral" };
  }
  return { label: "空闲", tone: "neutral" };
}

/** 统一推导上下文面板的视图状态，隔离首页残留、ACP 差异与原始英文枚举。 */
export function resolveContextViewModel(input: ContextViewModelInput): ContextViewModel {
  const session = input.view === "session" ? input.session : null;
  const backendKind: "pi" | "acp" | "dsh" =
    session?.backend === "acp" || (input.view === "new" && input.usesAcp)
      ? "acp"
      : session?.backend === "dsh"
        ? "dsh"
        : "pi";

  const activeAcpToolId = session?.acpToolId || (input.view === "new" ? input.draftToolId : "");
  const acpTool =
    backendKind === "acp"
      ? input.acpTools.find((item) => item.id === activeAcpToolId) ??
        input.acpTools.find((item) => item.enabled && (item.protocol === "acp" || item.protocol === "codex-app-server")) ??
        null
      : null;
  const acpReadOnly = backendKind === "acp" && !!session && session.acpResumable === false;
  const backendLabel =
    backendKind === "acp"
      ? acpTool?.name
        ? `ACP · ${acpTool.name}`
        : session?.provider
          ? `ACP · ${session.provider}`
          : "ACP"
      : backendKind === "dsh"
        ? "DSH"
        : "pi";

  const title =
    input.view === "session"
      ? session?.title?.trim() || tr("未命名会话")
      : input.view === "new"
        ? input.newSessionTitle.trim() || tr("新会话")
        : tr("未选择会话");
  const subtitle =
    input.view === "home"
      ? input.project
        ? tr('%{project} · 从左侧打开或新建会话', { project: input.project.name })
        : tr("请先在左侧选择工作区项目")
      : input.project?.name || tr("未选择项目");

  let modelDisplay = "—";
  let modelFull = "";
  let modelProvider = "";
  let modelId = "";

  const acpOptions = backendKind === "acp" ? (input.chatConfigOptions ?? []) : [];
  const acpThoughtOption = backendKind === "acp" ? findAcpThoughtOption(acpOptions) : null;
  const acpPresets =
    backendKind === "acp"
      ? extraAcpConfigOptions(acpOptions).map((opt) => ({
          id: opt.id,
          name: opt.name,
          value: formatAcpConfigOptionValue(opt),
        }))
      : [];

  if (input.view !== "home") {
    if (backendKind === "acp") {
      if (!acpReadOnly && input.chatModel) {
        modelDisplay = formatModelDisplay(input.chatModel.name || input.chatModel.id);
        modelFull = `${acpTool?.name || input.chatModel.provider || "ACP"} / ${input.chatModel.name || input.chatModel.id}`;
        modelProvider = input.chatModel.provider || acpTool?.presetId || acpTool?.id || "acp";
        modelId = input.chatModel.id;
      } else {
        const acpName = acpTool?.name || session?.model || session?.provider || tr("ACP 代理");
        modelDisplay = acpName;
        modelFull = session?.model && session.model !== acpName ? `${acpName} / ${session.model}` : acpName;
        modelProvider = acpTool?.presetId || acpTool?.id || session?.provider || "acp";
        modelId = acpTool?.id || session?.model || "acp";
      }
    } else if (input.chatModel) {
      modelDisplay = formatModelDisplay(input.chatModel.name || input.chatModel.id);
      modelFull = `${providerLabel(input.chatModel)} / ${input.chatModel.name || input.chatModel.id}`;
      modelProvider = input.chatModel.providerName || input.chatModel.provider;
      modelId = input.chatModel.id;
    } else if (session?.model) {
      modelDisplay = formatModelDisplay(session.model);
      modelFull = session.provider ? `${session.provider} / ${session.model}` : session.model;
      modelProvider = session.provider || "";
      modelId = session.model;
    }
  }

  const showThinking =
    input.view !== "home" && (backendKind === "pi" || (backendKind === "acp" && !acpReadOnly && !!acpThoughtOption));
  const nonReasoning = backendKind === "pi" && input.chatModel?.reasoning === false;
  const thinkingRaw = showThinking
    ? backendKind === "acp"
      ? input.chatThinkingLevel || String(acpThoughtOption?.currentValue ?? "")
      : input.chatThinkingLevel
    : "";
  const thinkingLabel = !showThinking
    ? "—"
    : nonReasoning
      ? tr("不支持")
      : backendKind === "acp" && acpThoughtOption
        ? formatAcpConfigOptionValue({ ...acpThoughtOption, currentValue: thinkingRaw || acpThoughtOption.currentValue })
        : formatThinkingLevel(thinkingRaw);

  const sessionFileLabel = tr(backendKind === "acp" ? "归档文件" : "会话文件");
  const sessionFilePath =
    input.view === "home"
      ? ""
      : backendKind === "acp"
        ? (session?.archivePath || session?.filePath || "").trim()
        : (session?.filePath || input.chatSessionFile || "").trim();
  const sessionFilePlaceholder =
    input.view === "new"
      ? tr("发送首条消息后生成")
      : backendKind === "acp"
        ? tr("暂无本地归档")
        : "—";

  return {
    title,
    subtitle,
    engineBadge: resolveEngineBadge(input, acpReadOnly),
    chatError: input.view === "home" ? "" : input.chatError.trim(),
    backendKind,
    backendLabel,
    acpTool,
    acpReadOnly,
    modelDisplay,
    modelFull,
    modelProvider,
    modelId,
    canPickModel: input.view !== "home" && (backendKind === "pi" || (backendKind === "acp" && !acpReadOnly)) && input.hasModels,
    showThinking,
    thinkingLabel,
    thinkingRaw,
    canPickThinking: showThinking && !nonReasoning,
    acpPresets,
    sessionFileLabel,
    sessionFilePath,
    sessionFilePlaceholder,
  };
}

function SectionHeader(props: { p: Palette; title: string }) {
  const p = props.p;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: SPACE.xs,
        marginBottom: SPACE.xs,
      }}
    >
      <Text
        style={{
          fontSize: TYPE.micro,
          lineHeight: 15,
          fontWeight: 600,
          letterSpacing: 0.4,
          color: p.graphite,
          fontFamily: FONT_SANS,
        }}
      >
        {tr(props.title)}
      </Text>
    </View>
  );
}

function CardSurface(props: { p: Palette; children?: any }) {
  return (
    <View
      style={{
        backgroundColor: props.p.paper,
        borderWidth: 1,
        borderColor: props.p.hairline,
        borderRadius: RADIUS.panel,
        borderCurve: "continuous",
        overflow: "hidden",
      }}
    >
      {props.children}
    </View>
  );
}

function StatusChip(props: { p: Palette; badge: () => EngineBadge }) {
  const p = props.p;
  const color = () => {
    const tone = props.badge().tone;
    if (tone === "running") return p.statusRunning;
    if (tone === "success") return p.success;
    if (tone === "warning") return p.warning;
    if (tone === "danger") return p.danger;
    return p.graphite;
  };
  const bg = () => {
    const tone = props.badge().tone;
    if (tone === "running") return p.warningBg;
    if (tone === "success") return p.successBg;
    if (tone === "warning") return p.warningBg;
    if (tone === "danger") return p.dangerBg;
    return p.ash;
  };
  const fg = () => {
    const tone = props.badge().tone;
    if (tone === "running") return p.warning;
    if (tone === "success") return p.success;
    if (tone === "warning") return p.warning;
    if (tone === "danger") return p.danger;
    return p.slate;
  };
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: SPACE.sm,
        paddingVertical: 3,
        borderRadius: RADIUS.pill,
        backgroundColor: bg(),
        flexShrink: 0,
      }}
    >
      <Dot color={color()} size={6} pulse={!!props.badge().pulse} />
      <Text
        style={{
          fontSize: TYPE.micro,
          lineHeight: 14,
          fontWeight: 600,
          color: fg(),
          fontFamily: FONT_SANS,
          numberOfLines: 1,
        }}
      >
        {tr(props.badge().label)}
      </Text>
    </View>
  );
}

function KeyValueRow(props: {
  p: Palette;
  label: string;
  first?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
  tooltip?: string;
  children?: any;
}) {
  const p = props.p;
  const interactive = () => !!props.onPress;
  return (
    <View
      role={interactive() ? "button" : undefined}
      focusable={interactive() || undefined}
      accessible={interactive() || undefined}
      accessibilityLabel={props.accessibilityLabel}
      tooltip={props.tooltip ? tip(p, props.tooltip, { placement: "left", offset: SPACE.sm }) : undefined}
      onPress={props.onPress ? () => props.onPress?.() : undefined}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: GAP.related,
        minHeight: 34,
        paddingHorizontal: SPACE.md,
        paddingVertical: 7,
        borderTopWidth: props.first ? 0 : 1,
        borderTopColor: p.hairline,
        ...EASE_OUT,
      }}
      hoverStyle={interactive() ? { backgroundColor: p.ash } : undefined}
      activeStyle={interactive() ? { backgroundColor: p.ashActive } : undefined}
    >
      <Text
        style={{
          fontSize: 11.5,
          lineHeight: 16,
          fontWeight: 500,
          color: p.graphite,
          fontFamily: FONT_SANS,
          flexShrink: 0,
        }}
      >
        {props.label}
      </Text>
      <View
        style={{
          flex: 1,
          minWidth: 0,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: GAP.tight,
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

function PathRow(props: {
  p: Palette;
  wb: Workbench;
  label: string;
  fullPath: string;
  displayPath?: string;
  placeholder?: string;
  kind?: "file" | "directory";
  lines?: number;
  first?: boolean;
  canReveal?: boolean;
  copyNotice?: string;
}) {
  const p = props.p;
  const wb = props.wb;
  // NSH 为细粒度响应式，所有随会话/运行时变化的 props 必须通过函数读取，避免切会话后残留旧值。
  const full = () => props.fullPath.trim();
  const display = () => (full() ? props.displayPath ?? full() : props.placeholder ?? "—");
  const revealable = () => !!full() && props.canReveal !== false;
  const kind = () => props.kind ?? "directory";
  const revealTip = () => fileManagerAction(kind());

  return (
    <View
      style={{
        gap: 3,
        paddingHorizontal: SPACE.md,
        paddingVertical: SPACE.sm,
        borderTopWidth: props.first ? 0 : 1,
        borderTopColor: p.hairline,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
        <Text
          style={{
            fontSize: 11.5,
            lineHeight: 15,
            fontWeight: 500,
            color: p.graphite,
            fontFamily: FONT_SANS,
          }}
        >
          {props.label}
        </Text>
        <If when={!!full()}>
          {() => (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
              <If when={revealable()}>
                {() => (
                  <IconButton
                    p={p}
                    icon={FolderOpen}
                    size={22}
                    iconSize={12}
                    tooltip={revealTip()}
                    accessibilityLabel={`${props.label}：${revealTip()}`}
                    onPress={() => {
                      const target = full();
                      if (!target) return;
                      void wb.openTargetInEditor(
                        { path: target, kind: kind(), label: basename(target) || props.label },
                        { editorId: "file-manager" },
                      );
                    }}
                  />
                )}
              </If>
              <IconButton
                p={p}
                icon={Copy}
                size={22}
                iconSize={12}
                tooltip={tr('复制%{label}', { label: props.label })}
                accessibilityLabel={tr('复制%{label}', { label: props.label })}
                onPress={() => {
                  const target = full();
                  if (!target) return;
                  void wb.copyText(target, props.copyNotice ?? tr('已复制%{label}', { label: props.label }));
                }}
              />
            </View>
          )}
        </If>
      </View>
      <Text
        tooltip={full() ? tip(p, full(), { placement: "left", offset: SPACE.sm }) : undefined}
        style={{
          fontSize: 11.5,
          lineHeight: 16,
          color: full() ? p.charcoal : p.graphite,
          fontFamily: full() ? FONT_MONO : FONT_SANS,
          numberOfLines: props.lines ?? 1,
        }}
      >
        {display()}
      </Text>
    </View>
  );
}

function MetricCell(props: { p: Palette; label: string; value: string; tooltip?: string }) {
  const p = props.p;
  return (
    <View
      tooltip={props.tooltip ? tip(p, props.tooltip, { placement: "left", offset: SPACE.sm }) : undefined}
      style={{
        flexGrow: 1,
        flexBasis: 96,
        gap: 2,
        paddingHorizontal: SPACE.sm,
        paddingVertical: 6,
        borderRadius: RADIUS.control,
        borderCurve: "continuous",
        backgroundColor: p.ash,
      }}
    >
      <Text
        style={{
          fontSize: 10.5,
          lineHeight: 14,
          fontWeight: 500,
          color: p.graphite,
          fontFamily: FONT_SANS,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
      <Text
        style={{
          fontSize: 12.5,
          lineHeight: 16,
          fontWeight: 600,
          color: p.inkStrong,
          fontFamily: FONT_SANS,
          fontVariant: TABULAR_NUMS,
          numberOfLines: 1,
        }}
      >
        {props.value}
      </Text>
    </View>
  );
}

function SessionMetricsCard(props: { p: Palette; metrics: () => SessionMetricsSnapshot }) {
  const p = props.p;
  const m = props.metrics;

  const barColor = () => {
    const tone = m().tone;
    if (tone === "danger") return p.danger;
    if (tone === "warn") return p.warning;
    return p.ink;
  };
  const pctColor = () => {
    const tone = m().tone;
    if (tone === "danger") return p.danger;
    if (tone === "warn") return p.warning;
    return p.inkStrong;
  };
  const barWidth = () => {
    const pct = m().contextPercent;
    if (pct === null) return 0;
    return Math.min(100, Math.max(pct > 0 ? 2 : 0, pct));
  };
  const contextDetailTip = () => {
    const s = m();
    const parts: string[] = [];
    if (s.contextTokens !== null) parts.push(tr('当前占用：%{tokens} tokens', { tokens: formatTokensExact(s.contextTokens) }));
    if (s.contextWindow !== null) parts.push(tr('模型窗口：%{tokens} tokens', { tokens: formatTokensExact(s.contextWindow) }));
    if (s.contextMessageTokens !== null) parts.push(tr('对话内容：%{tokens}', { tokens: formatTokensExact(s.contextMessageTokens) }));
    if (s.systemOverheadTokens !== null && s.systemOverheadTokens > 0) {
      parts.push(tr('系统开销：%{tokens}', { tokens: formatTokensExact(s.systemOverheadTokens) }));
    }
    return parts.join(" · ");
  };

  const cells = computed(() => {
    const s = m();
    const list: { key: string; label: string; value: string; tooltip?: string }[] = [];
    if (s.turns > 0 || s.modelCalls > 0) {
      list.push({
        key: "turns",
        label: tr("对话 / 调用"),
        value: tr('%{turns} 轮 · %{calls} 次', { turns: s.turns, calls: s.modelCalls }),
      });
    }
    if (s.totalTokens !== null) {
      const ioTip = [
        s.inputTokens !== null ? tr('输入 %{tokens}', { tokens: formatTokensExact(s.inputTokens) }) : "",
        s.outputTokens !== null ? tr('输出 %{tokens}', { tokens: formatTokensExact(s.outputTokens) }) : "",
        s.cacheRead !== null ? tr('缓存读 %{tokens}', { tokens: formatTokensExact(s.cacheRead) }) : "",
        s.cacheWrite !== null ? tr('缓存写 %{tokens}', { tokens: formatTokensExact(s.cacheWrite) }) : "",
      ]
        .filter(Boolean)
        .join(" · ");
      list.push({
        key: "tokens",
        label: tr("累计 Token"),
        value: formatTokens(s.totalTokens),
        tooltip: ioTip || undefined,
      });
    }
    if (s.cacheHitPercent !== null) {
      list.push({
        key: "cache",
        label: tr("缓存命中"),
        value: formatPercent(s.cacheHitPercent, 1),
      });
    }
    const rate = sessionCacheRate(s);
    if (rate.percent !== null) {
      list.push({
        key: "session-cache",
        label: tr(rate.label),
        value: formatPercent(rate.percent, 1),
        tooltip: s.cacheHitAveragePercent !== null && s.cacheHitSampleCount > 0
          ? tr('均 %{percent}（%{count} 次采样）', { percent: formatPercent(rate.percent, 1), count: s.cacheHitSampleCount })
          : tr(rate.hint),
      });
    }
    if (s.costUsd !== null) {
      list.push({
        key: "cost",
        label: tr("估算费用"),
        value: formatCostUsd(s.costUsd),
        tooltip: s.costCny !== null ? tr('约 %{cost}', { cost: formatCostCny(s.costCny) }) : undefined,
      });
    }
    if (s.tps !== null) {
      list.push({
        key: "speed",
        label: tr("生成速度"),
        value: formatRate(s.tps),
        tooltip: s.ttftMs !== null ? tr('首字延迟 %{duration}', { duration: formatDurationMs(s.ttftMs) }) : undefined,
      });
    }
    return list;
  });

  const hasContextHeader = () => m().contextPercent !== null || m().contextWindow !== null;
  const singleCompactCell = () => (!hasContextHeader() && cells().length === 1 ? cells()[0] : null);

  return (
    <View>
      <SectionHeader p={p} title={tr("上下文用量")} />
      <CardSurface p={p}>
        <If
          when={!!singleCompactCell()}
          else={
            <View style={{ padding: SPACE.md, gap: GAP.related }}>
              <If when={hasContextHeader()}>
                {() => (
                  <View
                    tooltip={contextDetailTip() ? tip(p, contextDetailTip(), { placement: "left", offset: SPACE.sm }) : undefined}
                    style={{ gap: 6 }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: GAP.related }}>
                      <Text
                        style={{
                          fontSize: 11.5,
                          lineHeight: 15,
                          fontWeight: 500,
                          color: p.graphite,
                          fontFamily: FONT_SANS,
                        }}
                      >
                        {tr('上下文窗口')}
                      </Text>
                      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
                        <Text
                          style={{
                            fontSize: 11.5,
                            lineHeight: 15,
                            color: p.graphite,
                            fontFamily: FONT_SANS,
                            fontVariant: TABULAR_NUMS,
                          }}
                        >
                          {m().contextTokens !== null && m().contextWindow !== null
                            ? `${formatTokens(m().contextTokens)} / ${formatTokens(m().contextWindow)}`
                            : m().contextWindow !== null
                              ? tr('上限 %{tokens}', { tokens: formatTokens(m().contextWindow) })
                              : formatTokens(m().contextTokens)}
                        </Text>
                        <If when={m().contextPercent !== null}>
                          {() => (
                            <Text
                              style={{
                                fontSize: 12,
                                lineHeight: 15,
                                fontWeight: 600,
                                color: pctColor(),
                                fontFamily: FONT_SANS,
                                fontVariant: TABULAR_NUMS,
                              }}
                            >
                              {formatPercent(m().contextPercent)}
                            </Text>
                          )}
                        </If>
                      </View>
                    </View>
                    <If when={m().contextPercent !== null}>
                      {() => (
                        <View
                          style={{
                            width: "100%",
                            height: 5,
                            borderRadius: RADIUS.pill,
                            backgroundColor: p.ash,
                            overflow: "hidden",
                          }}
                        >
                          <View
                            style={{
                              height: 5,
                              width: `${barWidth()}%`,
                              borderRadius: RADIUS.pill,
                              backgroundColor: barColor(),
                            }}
                          />
                        </View>
                      )}
                    </If>
                  </View>
                )}
              </If>

              <If when={cells().length > 0}>
                {() => (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.tight }}>
                    <Each of={cells()} key={(item) => item.key}>
                      {(item) => (
                        <MetricCell p={p} label={item().label} value={item().value} tooltip={item().tooltip} />
                      )}
                    </Each>
                  </View>
                )}
              </If>
            </View>
          }
        >
          {() => (
            <KeyValueRow p={p} first label={singleCompactCell()!.label} tooltip={singleCompactCell()!.tooltip}>
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 16,
                  fontWeight: 600,
                  color: p.inkStrong,
                  fontFamily: FONT_SANS,
                  fontVariant: TABULAR_NUMS,
                  numberOfLines: 1,
                }}
              >
                {singleCompactCell()!.value}
              </Text>
            </KeyValueRow>
          )}
        </If>
      </CardSurface>
    </View>
  );
}

export function ContextTab(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;

  const vm = computed(() =>
    resolveContextViewModel({
      view: wb.view(),
      project: wb.selectedProject(),
      session: wb.selectedSession(),
      newSessionTitle: wb.newSessionTitle(),
      usesAcp: wb.usesAcp(),
      acpTools: wb.settings()?.acp.tools ?? [],
      draftToolId: wb.draftToolId(),
      chatModel: wb.chat.model() ? wb.presentedModel(wb.chat.model()!) : null,
      hasModels: wb.chat.models().length > 0,
      chatThinkingLevel: wb.chat.thinkingLevel(),
      chatConfigOptions: wb.chat.configOptions(),
      chatStatus: wb.chat.status(),
      chatStreaming: wb.chat.streaming(),
      chatPreparing: wb.chat.preparing(),
      chatSending: wb.chat.sending(),
      chatStopping: wb.chat.stopping(),
      chatCompacting: wb.chat.compacting(),
      chatRetrying: wb.chat.retry() !== null,
      chatError: wb.chat.error(),
      chatSessionFile: wb.chat.sessionFile(),
    }),
  );

  const metrics = wb.sessionMetrics;
  const showMetrics = computed(
    () => wb.view() === "session" && (metrics().hasAnyMetric || metrics().contextWindow !== null),
  );
  const projectPath = () => wb.selectedProject()?.path ?? "";

  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View
        style={{
          paddingHorizontal: SPACE.md,
          paddingTop: SPACE.md,
          paddingBottom: SPACE.panel,
          gap: GAP.block,
        }}
      >
        {/* 区块一：当前上下文 */}
        <View>
          <SectionHeader p={p} title={tr("当前上下文")} />
          <CardSurface p={p}>
            {/* 会话标题与引擎状态 */}
            <View style={{ paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm, gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: GAP.related }}>
                <Text
                  tooltip={tip(p, vm().title, { placement: "left", offset: SPACE.sm })}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 13,
                    lineHeight: 19,
                    fontWeight: 600,
                    color: wb.view() === "home" ? p.graphite : p.inkStrong,
                    fontFamily: FONT_SANS,
                    numberOfLines: 2,
                  }}
                >
                  {vm().title}
                </Text>
                <StatusChip p={p} badge={() => vm().engineBadge} />
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                <Text
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 11.5,
                    lineHeight: 15,
                    color: p.graphite,
                    fontFamily: FONT_SANS,
                    numberOfLines: 1,
                  }}
                >
                  {vm().subtitle}
                </Text>
                <If when={wb.view() !== "home"}>
                  {() => (
                    <Pill p={p} tone={vm().acpReadOnly ? "outline" : "neutral"}>
                      {vm().backendLabel}
                    </Pill>
                  )}
                </If>
              </View>

              <If when={!!vm().chatError}>
                {() => (
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "flex-start",
                      gap: GAP.tight,
                      paddingHorizontal: SPACE.sm,
                      paddingVertical: 6,
                      borderRadius: RADIUS.control,
                      backgroundColor: p.dangerBg,
                    }}
                  >
                    <Icon icon={CircleAlert} size={13} style={{ color: p.danger, flexShrink: 0, marginTop: 1 }} />
                    <Text
                      tooltip={tip(p, vm().chatError, { placement: "left", offset: SPACE.sm })}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 11.5,
                        lineHeight: 16,
                        color: p.danger,
                        fontFamily: FONT_SANS,
                        numberOfLines: 2,
                      }}
                    >
                      {vm().chatError}
                    </Text>
                  </View>
                )}
              </If>
            </View>

            {/* 模型 */}
            <If when={wb.view() !== "home"}>
              {() => (
                <KeyValueRow
                  p={p}
                  label={tr(vm().backendKind === "acp" && !vm().canPickModel ? "代理" : "模型")}
                  tooltip={vm().modelFull || undefined}
                  accessibilityLabel={vm().canPickModel ? tr("切换模型") : undefined}
                  onPress={vm().canPickModel ? () => wb.picker.set("model") : undefined}
                >
                  <If
                    when={vm().backendKind === "acp" && !vm().canPickModel}
                    else={
                      <If when={!!vm().modelProvider}>
                        {() => (
                          <ProviderBadge
                            provider={vm().modelProvider}
                            modelId={vm().modelId}
                            name={vm().modelDisplay}
                            size={14}
                          />
                        )}
                      </If>
                    }
                  >
                    {() => <AcpToolLogo wb={wb} toolId={vm().acpTool?.id} provider={vm().modelProvider} />}
                  </If>
                  <Text
                    style={{
                      flexShrink: 1,
                      fontSize: 12,
                      lineHeight: 16,
                      fontWeight: 500,
                      color: p.inkStrong,
                      fontFamily: FONT_SANS,
                      numberOfLines: 1,
                    }}
                  >
                    {vm().modelDisplay}
                  </Text>
                  <If when={vm().canPickModel}>
                    {() => <Icon icon={ChevronRight} size={12} style={{ color: p.graphite, flexShrink: 0 }} />}
                  </If>
                </KeyValueRow>
              )}
            </If>

            {/* 思考强度（仅 pi 会话 / 新会话） */}
            <If when={vm().showThinking}>
              {() => (
                <KeyValueRow
                  p={p}
                  label={tr("思考强度")}
                  accessibilityLabel={vm().canPickThinking ? tr("切换思考强度") : undefined}
                  onPress={vm().canPickThinking ? () => wb.picker.set("thinking") : undefined}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      lineHeight: 16,
                      fontWeight: 500,
                      color: vm().canPickThinking ? p.charcoal : p.graphite,
                      fontFamily: FONT_SANS,
                    }}
                  >
                    {vm().thinkingLabel}
                  </Text>
                  <If when={vm().canPickThinking}>
                    {() => <Icon icon={ChevronRight} size={12} style={{ color: p.graphite, flexShrink: 0 }} />}
                  </If>
                </KeyValueRow>
              )}
            </If>

            {/* ACP 预设参数 */}
            <Each of={vm().acpPresets} key={(item) => item.id}>
              {(item) => (
                <KeyValueRow p={p} label={item().name}>
                  <Text
                    style={{
                      flexShrink: 1,
                      fontSize: 12,
                      lineHeight: 16,
                      fontWeight: 500,
                      color: p.charcoal,
                      fontFamily: FONT_SANS,
                      numberOfLines: 1,
                    }}
                  >
                    {item().value}
                  </Text>
                </KeyValueRow>
              )}
            </Each>

            {/* 工作目录 */}
            <PathRow
              p={p}
              wb={wb}
              label={tr("工作目录")}
              fullPath={projectPath()}
              displayPath={projectPath()}
              placeholder={tr("未选择项目")}
              kind="directory"
              lines={2}
            />

            {/* 会话文件 / ACP 归档文件 */}
            <If when={wb.view() !== "home"}>
              {() => (
                <PathRow
                  p={p}
                  wb={wb}
                  label={vm().sessionFileLabel}
                  fullPath={vm().sessionFilePath}
                  displayPath={vm().sessionFilePath ? formatSessionFileDisplay(vm().sessionFilePath) : undefined}
                  placeholder={vm().sessionFilePlaceholder}
                  kind="file"
                  lines={1}
                />
              )}
            </If>
          </CardSurface>
        </View>

        {/* 区块二：上下文用量（仅会话且有指标/窗口信息时显示） */}
        <If when={showMetrics()}>
          {() => <SessionMetricsCard p={p} metrics={metrics} />}
        </If>
      </View>
    </Scroll>
  );
}
