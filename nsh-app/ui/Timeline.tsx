import { tr } from "./i18n";
import { cleanup, computed, effect, fontScale, Image, linkedSignal, List, pixelRatio, Scroll, signal, Text, View, type JSX, type ScrollRef, type ViewRef, type WheelEvent } from "nsh";
import { ContextMenu, MenuItem, MenuSeparator, Scrollbar, TextView, type TextViewCodeBlock, type TextViewImage, type TextViewImageContext, type TextViewTable } from "nsh/base";
import { linkActions, linkMenu, ResourceMenu } from "./LinkActions";
import { pluginActions, runPluginAction } from "./plugins/actions";
import { PluginActions, pluginActionLabel } from "./plugins/PluginActions";
import { ReadingSurface } from "./ReadingSurface";
import { ChatImages } from "./ImageStrip";
import { matchQuickReplies } from "./quickReplies";
import { quickReplyRules } from "./quickReplyRules";
import { createActivityClock, formatElapsed } from "./activityClock";
import { createShareSelection, MessageShareBar, ShareAction, SharePreview } from "./MessageShareBar";
import { turnCopyText } from "./messageShare";
import { TaskPanel } from "./TaskPanel";
import { SessionProgressBar } from "./SessionProgressBar";
import { deriveSessionProgress, progressEvents } from "./sessionProgress";
import {
  extractMarkdownImages,
  isLocalImageSrc,
  createStreamingFileLinker,
  linkifyLocalFilePaths,
  linkifyUserFilePaths,
} from "./fileLinks";
import {
  computeTableLayout,
  createStreamingDocumentParser,
  MARKDOWN_TABLE_NODE,
  parseManagedDocument,
} from "./markdownTable";
import { Icon } from "./icon";
import { FileIcon } from "./FileIcon";
import {
  ArrowDown,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Copy,
  CornerDownRight,
  ExternalLink,
  Eye,
  FileCode,
  FileDiff,
  FilePenLine,
  FilePlus,
  FileText,
  FolderSearch,
  GitBranch,
  Globe,
  History,
  Layers,
  Lightbulb,
  ListTodo,
  Search,
  Terminal,
  Wrench,
  X,
} from "nsh-icon-lucide";
import type { ChatImage, ChatRetryState, LocalImageData, ToolBlock } from "./api";
import type { Palette } from "./theme";
import { GAP, CONTROL, EASE_OUT, FONT_MONO, FONT_SANS, formatDuration, LAYOUT, RADIUS, SPACE, TABULAR_NUMS, TYPE } from "./theme";
import {
  buildTimelineEntries,
  buildTurnFileDiffLines,
  classifyTool,
  collectTurnFileChanges,
  computeRulerTickVisual,
  computeSendPinSpacer,
  computeTimelinePaddingRight,
  createTurnProjection,
  deriveLiveActivity,
  estimateFileChipWidth,
  extractToolFileChanges,
  extractTurnAnchors,
  findMessageEntry,
  fitOneRow,
  mergeTurnAnchors,
  RULER_TICK_BASE_SCALE,
  RULER_TICK_MAX_WIDTH,
  rulerTickTransform,
  RULER_TICK_SLOT,
  sameTurnAnchors,
  SEND_PIN_OVERFLOW_EPSILON,
  SEND_PIN_TOP_GAP,
  sampleRulerTicks,
  type AssistantTurnEntry,
  type LiveActivityState,
  type ProcessGroupSegment,
  type ProcessStep,
  type TextSegment,
  type TimelineEntry,
  type ToolCategory,
  type TurnAnchor,
  type TurnFileChange,
  type TurnFileDiffLine,
} from "./timelineModel";
import type { HistoryGap, LightboxImageItem, UiMessage, Workbench } from "./workbench";
import { IconButton, Spinner, tip } from "./widgets";

const TOOL_CATEGORY_ICON: Record<ToolCategory, any> = {
  command: Terminal,
  read: FileText,
  write: FilePlus,
  edit: FilePenLine,
  search: Search,
  find: FolderSearch,
  web: Globe,
  todo: ListTodo,
  agent: Bot,
  code: FileCode,
  other: Wrench,
};

function toolMeta(name: string): { icon: any; label: string } {
  const info = classifyTool(name);
  return { icon: TOOL_CATEGORY_ICON[info.category], label: info.label };
}

function safeStringify(value: unknown, max = 1400): string {
  if (value === undefined || value === null) return "";
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  return text.length > max ? `${text.slice(0, max)}\n…` : text;
}

const toolResultLabels = {
  get expand() { return tr("展开工具结果"); },
  get collapse() { return tr("收起工具结果"); },
  get less() { return tr("收起"); },
  more: (count: number) => tr("展开全部 %{count} 行", { count }),
  get copy() { return tr("复制工具结果"); },
  get copied() { return tr("已复制工具结果"); },
};

// 同时限制行数和单行 JSON 的长度；首尾共享预算，复制始终取原文。
function outputPreview(text: string) {
  const maxLines = 160, tailLines = 6;
  const maxChars = 16384, tailChars = 768;
  const sample = text.slice(0, maxChars);
  const lines = sample.split(/\r?\n/, maxLines + 1);
  const long = sample.length < text.length || lines.length > maxLines;
  const compact = lines.length > 12 || sample.length > 2048;
  const prefix = (count: number, limit: number) => lines.slice(0, count).join("\n").slice(0, limit)
    .replace(/[\uD800-\uDBFF]$|\r$/, "");
  return {
    more: !compact ? "" : long || lines.length <= 12 ? tr("展开预览") : toolResultLabels.more(lines.length),
    summary: compact ? `${prefix(12, 2048)}\n…` : text,
    head: long ? prefix(maxLines - tailLines, maxChars - tailChars) : text,
    tail: long ? text.slice(-tailChars).split(/\r?\n/).slice(-tailLines).join("\n").replace(/^[\uDC00-\uDFFF]/, "") : null,
  };
}

// 避免把数万行文本一次交给原生布局；页边界不拆代理对，复制始终来自原文。
function ToolOutputPages(props: { p: Palette; text: string }) {
  const p = props.p;
  const pages = computed(() => props.text.match(/[\s\S]{1,6000}/gu) ?? []);
  const page = signal(0);
  return (
    <View style={{ gap: GAP.tight }}>
      <If when={pages().length > 1}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
          <MessageAction p={p} icon={ChevronLeft} label={tr("上一页")} tipText={tr("上一页")} disabled={!page()} onPress={() => page.set(page() - 1)} />
          <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{`${page() + 1} / ${pages().length}`}</Text>
          <MessageAction p={p} icon={ChevronRight} label={tr("下一页")} tipText={tr("下一页")} disabled={page() >= pages().length - 1} onPress={() => page.set(page() + 1)} />
        </View>
      </If>
      <Text style={{ fontSize: TYPE.caption, lineHeight: 18, fontFamily: FONT_MONO, color: p.slate }}>{pages()[page()]}</Text>
    </View>
  );
}

function ExpandMiddle(props: { p: Palette; onPress: () => void }) {
  const p = props.p;
  return (
    <View role="button" accessible focusable accessibilityLabel={tr("展开中间内容")} onPress={props.onPress}
      style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: GAP.tight,
        minHeight: CONTROL.md, backgroundColor: p.ash, borderRadius: RADIUS.control }}
      focusVisibleStyle={{ backgroundColor: p.ashActive }}
      hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}>
      <Icon icon={ChevronDown} size={TYPE.caption} style={{ color: p.graphite }} />
      <Text style={{ fontSize: TYPE.caption, fontFamily: FONT_SANS, color: p.graphite }}>{tr("展开中间内容")}</Text>
    </View>
  );
}

function normalizeThoughtText(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function ToolRow(props: { wb: Workbench; p: Palette; block: () => ToolBlock; onInspect?: () => void }) {
  const p = props.p;
  const block = props.block;
  const expanded = signal(false);
  const mode = signal<"summary" | "preview" | "full">("summary");
  const args = computed(() => safeStringify(block().args));
  const output = () => block().result ?? "";
  const imageSession = computed(() => expanded() && block().done !== false && !block().isError
    && classifyTool(block().name).category === "read" && /(?:^|\n)\[图片\](?:\r?\n|$)/.test(output())
    ? props.wb.selectedSessionId() : null);
  const callId = computed(() => block().id);
  const images = linkedSignal<ChatImage[]>(() => {
    void imageSession();
    void callId();
    return [];
  });
  effect(() => {
    const session = imageSession();
    const id = callId();
    const readImages = props.wb.api.toolImages;
    if (!session || !id || !readImages) return;
    // tool_end 可能早于会话写入。只短暂重试会话内的图片，不打开输出中的文件路径。
    const delays = [200, 800];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    const load = async (attempt: number) => {
      const items = await readImages(session, id).catch(() => []);
      if (!active || session !== imageSession() || id !== callId()) return;
      if (items.length) images.set(items);
      else if (attempt < delays.length) timer = setTimeout(() => void load(attempt + 1), delays[attempt]);
    };
    void load(0);
    cleanup(() => {
      active = false;
      clearTimeout(timer);
    });
  });
  // Rust 的历史和实时结果均按 Unicode 字符截取，不能用 JS 的 UTF-16 长度判定。
  const truncated = computed(() => block().done !== false && output().endsWith("…")
    && output().length >= 4001 && output().length <= 8001 && Array.from(output()).length === 4001);
  const availableSession = computed(() => block().done !== false && truncated() ? props.wb.selectedSessionId() : null);
  const requestKey = computed(() => expanded() ? availableSession() : null);
  const full = linkedSignal<string | null>(() => {
    void requestKey(); void callId(); void output();
    return null;
  });
  const fetching = signal(false);
  let revision = 0;
  effect(() => {
    void availableSession(); void callId(); void output();
    cleanup(() => { revision++; });
  });
  const copyResult = (text: string) => props.wb.copyText(text, toolResultLabels.copied);
  const fetchOutput = async (copy: boolean) => {
    const session = availableSession();
    if (!session || fetching()) return;
    const token = revision;
    fetching.set(true);
    try {
      const text = full() ?? (await props.wb.api.toolOutput?.(session, callId()))?.text;
      if (token !== revision) return;
      if (!text || !text.startsWith(output().slice(0, -1)) || text === output()) throw new Error();
      if (copy) await copyResult(text);
      else full.set(text);
    } catch {
      if (token === revision) props.wb.showToast(tr("未能读取对应的工具全文，已保留预览"), "danger");
    } finally {
      fetching.set(false);
    }
  };
  const displayed = computed(() => images().length ? output().replace(/(?:^|\r?\n)\[图片\](?=\r?\n|$)/g, "").trim() : output());
  const preview = computed(() => outputPreview(displayed()));
  const resultText = () => mode() === "full" ? displayed() : mode() === "summary" ? preview().summary : preview().head;
  const resultStyle = { fontSize: TYPE.caption, lineHeight: 18, fontFamily: FONT_MONO, color: p.slate };
  const detailLabel = { fontSize: TYPE.caption, lineHeight: 16, fontWeight: 600, color: p.graphite } as const;
  const meta = () => toolMeta(block().name);
  const done = () => block().done ?? true;
  const failed = () => !!block().isError;
  const running = () => !done();
  const statusColor = () => failed() ? p.danger : p.info;

  return (
    <View>
      <View
        role="button"
        accessible
        focusable
        accessibilityLabel={`${meta().label} ${block().summary ?? ""}`}
        accessibilityState={{ expanded: expanded() }}
        onPress={() => {
          const next = !expanded();
          expanded.set(next);
          if (next) props.onInspect?.();
        }}
        style={{
          minHeight: CONTROL.md,
          borderRadius: RADIUS.control,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
          paddingHorizontal: SPACE.sm,
          paddingVertical: SPACE.xs,
          ...EASE_OUT,
        }}
        focusVisibleStyle={{ backgroundColor: p.ashActive }}
        hoverStyle={{ backgroundColor: p.ashHover }}
        activeStyle={{ backgroundColor: p.ashActive }}
      >
        <View style={{ width: 16, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Icon icon={meta().icon} size={14} style={{ color: statusColor() }} />
        </View>
        <Text
          tooltip={tip(p, meta().label)}
          style={{
            fontSize: TYPE.control,
            maxWidth: "46%",
            numberOfLines: 1,
            textOverflow: "ellipsis",
            lineHeight: 16,
            fontWeight: 600,
            letterSpacing: -0.1,
            color: p.charcoal,
            fontFamily: FONT_SANS,
            flexShrink: 0,
          }}
        >
          {meta().label}
        </Text>
        <If when={!!(block().summary ?? "").trim()}>
          <Text
            tooltip={tip(p, block().summary ?? "")}
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: TYPE.caption,
              lineHeight: 16,
              color: p.graphite,
              fontFamily: FONT_MONO,
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {block().summary ?? ""}
          </Text>
        </If>
        <If when={!(block().summary ?? "").trim()}>
          <View style={{ flex: 1 }} />
        </If>
        <If when={running()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
            <Spinner p={p} color={p.info} size={10.5} />
            <Text style={{ fontSize: TYPE.micro, lineHeight: 14, color: p.info, fontFamily: FONT_SANS }}>{tr("运行中")}</Text>
          </View>
        </If>
        <If when={done() && failed()}>
          <Text style={{ fontSize: TYPE.micro, lineHeight: 14, fontWeight: 500, color: p.danger, flexShrink: 0 }}>{tr("失败")}</Text>
        </If>
        <If when={done() && (block().durationMs ?? 0) > 0}>
          <Text
            style={{
              fontSize: TYPE.micro,
              lineHeight: 14,
              color: p.graphite,
              fontFamily: FONT_SANS,
              fontVariant: TABULAR_NUMS,
              flexShrink: 0,
            }}
          >
            {formatDuration(block().durationMs ?? 0)}
          </Text>
        </If>
        <Icon
          icon={expanded() ? ChevronDown : ChevronRight}
          size={12}
          style={{
            color: p.graphite,
            flexShrink: 0,
          }}
        />
      </View>

      <If when={expanded()}>
        {() => (
          <View
            style={{
              marginLeft: SPACE.lg,
              borderLeftWidth: 1,
              borderLeftColor: statusColor(),
              paddingLeft: SPACE.lg,
              paddingRight: SPACE.sm,
              marginVertical: SPACE.xs,
              gap: GAP.related,
            }}
          >
            <If when={args().trim().length > 2}>
              {() => (
                <View style={{ gap: GAP.tight }}>
                  <Text style={detailLabel}>
                    {tr("参数")}
                  </Text>
                  <View style={{ backgroundColor: p.ash, borderRadius: RADIUS.control, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs }}>
                    <Text style={resultStyle}>
                      {args()}
                    </Text>
                  </View>
                </View>
              )}
            </If>
            <View style={{ gap: GAP.tight }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                <Text style={{ flex: 1, ...detailLabel }}>
                  {tr("结果")}
                </Text>
                <If when={!!requestKey()}>
                  <View role="button" accessible focusable accessibilityLabel={full() ? tr("收起全文") : tr("查看全文")}
                    onPress={() => full() ? full.set(null) : void fetchOutput(false)}
                    style={{ minHeight: CONTROL.sm, justifyContent: "center", paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }}
                    hoverStyle={{ backgroundColor: p.ashHover }} focusVisibleStyle={{ backgroundColor: p.ashActive }}>
                    <Text style={{ fontSize: TYPE.caption, color: p.info }}>
                      {fetching() ? tr("读取中…") : full() ? tr("收起全文") : tr("查看全文")}
                    </Text>
                  </View>
                </If>
                <If when={!!preview().more && !requestKey()}>
                  <View
                    role="button"
                    accessible
                    focusable
                    accessibilityLabel={mode() === "summary" ? toolResultLabels.expand : toolResultLabels.collapse}
                    accessibilityState={{ expanded: mode() !== "summary" }}
                    onPress={() => mode.set(mode() === "summary" ? "preview" : "summary")}
                    style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: RADIUS.control }}
                    focusVisibleStyle={{ backgroundColor: p.ashActive }}
                    hoverStyle={{ backgroundColor: p.ashHover }}
                  >
                    <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.graphite }}>
                      {mode() === "summary" ? preview().more : toolResultLabels.less}
                    </Text>
                  </View>
                </If>
                <If when={!!output().trim()}>
                  <MessageAction
                    p={p}
                    icon={Copy}
                    label={availableSession() ? tr("复制全文") : toolResultLabels.copy}
                    tipText={availableSession() ? tr("复制全文") : toolResultLabels.copy}
                    busy={fetching()}
                    onPress={() => availableSession() ? void fetchOutput(true) : void copyResult(output())}
                  />
                </If>
              </View>
              <View
                style={{
                  gap: GAP.related,
                }}
              >
                <If when={!!full()}>
                  {() => <ToolOutputPages p={p} text={full()!} />}
                </If>
                <If when={!full() && (!!displayed().trim() || !images().length)}>
                  <Text style={resultStyle}>
                    {displayed().trim() ? resultText() : running() ? tr("等待工具返回…") : tr("（无输出）")}
                  </Text>
                  <If when={mode() === "preview" && preview().tail !== null}>
                    <ExpandMiddle p={p} onPress={() => mode.set("full")} />
                    <Text style={resultStyle}>{preview().tail}</Text>
                  </If>
                </If>
                <If when={images().length > 0}>
                  {() => <ChatImages wb={props.wb} p={p} images={images()} toolPreview onError={() => images.set([])} />}
                </If>
              </View>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

/** 合并连续的思考过程与工具调用，避免一轮对话被拆成多块零散卡片。 */
function ProcessGroupView(props: {
  wb: Workbench;
  p: Palette;
  segment: () => ProcessGroupSegment;
  onInspect: () => void;
}) {
  const p = props.p;
  const seg = props.segment;
  const override = signal<boolean | null>(null);
  const open = () => override() ?? seg().live;
  const setOpen = (value: boolean) => {
    props.onInspect();
    override.set(value);
  };
  const stepLimit = signal(24);
  const hiddenSteps = () => Math.max(0, seg().steps.length - stepLimit());
  const pureThinking = () => seg().isPureThinking;
  const hasFailure = () => seg().failedCount > 0;
  const headerToneColor = () =>
    pureThinking() ? p.thinking : seg().live ? p.inkStrong : p.slate;

  return (
    <View
      style={{
        alignSelf: pureThinking() && !open() ? "flex-start" : "stretch",
        maxWidth: "100%",
      }}
    >
      <View
        role="button"
        accessible
        focusable
        accessibilityLabel={pureThinking() ? tr("思考过程") : tr("执行过程 %{summary}", { summary: seg().summary })}
        accessibilityState={{ expanded: open() }}
        onPress={() => setOpen(!open())}
        style={{
          minHeight: CONTROL.md,
          borderRadius: RADIUS.control,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
          paddingHorizontal: SPACE.sm,
          paddingVertical: SPACE.xs,
          ...EASE_OUT,
        }}
        focusVisibleStyle={{ backgroundColor: p.ashActive }}
        hoverStyle={{ backgroundColor: pureThinking() ? p.thinkingBg : p.ashHover }}
        activeStyle={{ backgroundColor: p.ashActive }}
      >
        <View style={{ width: 16, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <If
            when={seg().live}
            else={
              <Icon
                icon={pureThinking() ? Lightbulb : Layers}
                size={14}
                style={{ color: pureThinking() ? p.thinking : p.graphite }}
              />
            }
          >
            {() => <Spinner p={p} color={pureThinking() ? p.thinking : p.info} size={11.5} />}
          </If>
        </View>

        <Text
          style={{
            flex: pureThinking() && !open() ? undefined : 1,
            minWidth: 0,
            fontSize: TYPE.control,
            lineHeight: 18,
            fontWeight: 600,
            letterSpacing: -0.1,
            color: headerToneColor(),
            fontFamily: FONT_SANS,
            numberOfLines: 1,
          }}
        >
          {seg().summary}
        </Text>

        <If when={!seg().live && hasFailure()}>
          <View
            style={{
              paddingHorizontal: SPACE.sm,
              borderRadius: RADIUS.control,
              backgroundColor: p.dangerBg,
              flexShrink: 0,
            }}
          >
            <Text style={{ fontSize: TYPE.micro, lineHeight: 16, fontWeight: 500, color: p.danger }}>
              {tr("%{count} 项异常", { count: seg().failedCount })}
            </Text>
          </View>
        </If>

        <If when={!seg().live && seg().totalDurationMs > 0}>
          <Text
            style={{
              fontSize: TYPE.micro,
              lineHeight: 14,
              color: p.graphite,
              fontFamily: FONT_SANS,
              fontVariant: TABULAR_NUMS,
              flexShrink: 0,
            }}
          >
            {formatDuration(seg().totalDurationMs)}
          </Text>
        </If>

        <Icon
          icon={open() ? ChevronDown : ChevronRight}
          size={12}
          style={{
            color: pureThinking() ? p.thinking : p.graphite,
            flexShrink: 0,
          }}
        />
      </View>

      <If when={open()}>
        {() => (
          <View
            style={{
              marginLeft: SPACE.lg,
              borderLeftWidth: 1,
              borderLeftColor: pureThinking() ? p.thinking : p.hairlineStrong,
              paddingLeft: pureThinking() ? SPACE.lg : SPACE.sm,
              paddingVertical: SPACE.xs,
              gap: GAP.tight,
            }}
          >
            <If when={hiddenSteps() > 0}>
              <View
                role="button"
                accessible
                focusable
                accessibilityLabel={tr("显示更早的执行步骤")}
                onPress={() => {
                  props.onInspect();
                  stepLimit.set(stepLimit() + 24);
                }}
                style={{ alignItems: "center", paddingVertical: SPACE.xs, borderRadius: RADIUS.control }}
                focusVisibleStyle={{ backgroundColor: p.ashActive }}
                hoverStyle={{ backgroundColor: p.ashHover }}
              >
                <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr("显示更早的步骤（还有 %{count} 步）", { count: hiddenSteps() })}</Text>
              </View>
            </If>
            <Each of={seg().steps.slice(hiddenSteps())} key={(step) => step.key}>
              {(step) => (
                <If
                  when={step().kind === "thinking"}
                  else={
                    <ToolRow
                      wb={props.wb}
                      p={p}
                      block={() => (step() as Extract<ProcessStep, { kind: "tool" }>).block}
                      onInspect={() => setOpen(true)}
                    />
                  }
                >
                  {() => {
                    const thought = () => normalizeThoughtText((step() as Extract<ProcessStep, { kind: "thinking" }>).block.text);
                    const showThought = () => thought().length > 0 || (seg().live && seg().steps.length === 1);
                    return (
                      <If when={showThought()}>
                        {() => (
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "flex-start",
                              paddingHorizontal: pureThinking() ? 0 : SPACE.sm,
                              gap: GAP.related,
                            }}
                          >
                            <If when={!pureThinking()}>
                              <View style={{ width: 16, alignItems: "center", paddingTop: SPACE.xs, flexShrink: 0 }}>
                                <Icon icon={Lightbulb} size={14} style={{ color: p.thinking }} />
                              </View>
                            </If>
                            <Text
                              style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: TYPE.control,
                                lineHeight: 20,
                                color: p.slate,
                                fontFamily: FONT_SANS,
                              }}
                            >
                              {thought() || tr("正在整理思路…")}
                            </Text>
                          </View>
                        )}
                      </If>
                    );
                  }}
                </If>
              )}
            </Each>
          </View>
        )}
      </If>
    </View>
  );
}

function MarkdownCodeBlock(props: { wb: Workbench; p: Palette; block: TextViewCodeBlock }) {
  const { p, wb } = props;
  const copied = signal(false);
  let reset: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(reset));
  const copy = async () => {
    const ok = await wb.copyText(props.block.code, tr("已复制代码"));
    clearTimeout(reset);
    copied.set(ok);
    if (ok) reset = setTimeout(() => copied.set(false), 2000);
  };
  const color = () => copied() ? p.success : p.slate;
  const styles = textViewStyles(p);
  const full = signal(false);
  const preview = computed(() => outputPreview(props.block.code));
  const renderCode = (code: () => string) => (
    <TextView
      selectable
      document={{ blocks: [{ ...props.block, type: "codeBlock", code: code(), wrap: true }] }}
      codeBlockLanguageLabel={false}
      styles={{
        codeBlock: { backgroundColor: p.codeSurface, borderWidth: 0, padding: 0 },
        codeBlockCode: styles.codeBlockCode,
      }}
    />
  );
  return (
    <View style={{ ...styles.codeBlock, minWidth: 0, overflow: "hidden" }}>
      <View style={{
        flexDirection: "row", alignItems: "center", paddingLeft: SPACE.lg, paddingRight: SPACE.sm,
        height: CONTROL.lg, borderBottomWidth: 1, borderBottomColor: p.hairline,
      }}>
        <Text style={{ flex: 1, minWidth: 0, numberOfLines: 1, fontFamily: FONT_MONO, fontSize: TYPE.caption, color: p.slate }}>
          {props.block.language || "text"}
        </Text>
        <View
          role="button" accessible accessibilityLabel={copied() ? tr("已复制代码") : tr("复制代码")}
          onPress={() => void copy()}
          style={{
            flexDirection: "row", alignItems: "center", gap: GAP.tight, height: CONTROL.sm,
            paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={copied() ? Check : Copy} size={TYPE.control} style={{ color: color() }} />
          <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.caption, color: color() }}>
            {copied() ? tr("已复制") : tr("复制代码")}
          </Text>
        </View>
      </View>
      {renderCode(() => full() ? props.block.code : preview().head)}
      <If when={!full() && preview().tail !== null}>
        <ExpandMiddle p={p} onPress={() => full.set(true)} />
        {renderCode(() => preview().tail ?? "")}
      </If>
    </View>
  );
}

export function textViewStyles(p: Palette) {
  return {
    // TextView 自身已对 root / list / listItemContent 按列排布，间距统一由 gap 控节奏，
    // 避免 paragraph.marginBottom 在列表项与引用块内双重叠加出大片空行。
    root: { fontFamily: FONT_SANS, fontSize: TYPE.chat, lineHeight: TYPE.chatLine, color: p.charcoal, gap: GAP.group },
    paragraph: { marginBottom: 0 },
    heading: { color: p.inkStrong, fontWeight: 600 },
    heading1: { fontSize: 19, lineHeight: 26, marginTop: SPACE.sm, marginBottom: 0 },
    heading2: { fontSize: 16.5, lineHeight: 23, marginTop: SPACE.xs, marginBottom: 0 },
    heading3: { fontSize: 15, lineHeight: 22, marginTop: SPACE.xs, marginBottom: 0 },
    heading4: { fontSize: 14.5, lineHeight: 21, marginTop: SPACE.xs, marginBottom: 0 },
    strong: { fontWeight: 600, color: p.inkStrong },
    link: { color: p.info, textDecorationLine: "underline" as const },
    code: {
      fontFamily: FONT_MONO,
      fontSize: 13,
      color: p.inkStrong,
      backgroundColor: p.ash,
      borderRadius: 5,
    },
    codeBlock: {
      backgroundColor: p.codeSurface,
      borderRadius: RADIUS.panel,
      borderWidth: 1,
      borderColor: p.hairlineStrong,
      padding: 0,
      marginTop: 0,
      marginBottom: 0,
    },
    codeBlockCode: {
      fontFamily: FONT_MONO,
      fontSize: TYPE.control,
      lineHeight: TYPE.chatLine,
      color: p.codeInk,
    },
    blockquote: { borderLeftColor: p.hairlineBold, color: p.slate, marginTop: 0, marginBottom: 0, gap: GAP.tight },
    list: { marginTop: 0, marginBottom: 0, gap: GAP.related },
    listItem: { marginBottom: 0 },
    listItemContent: { gap: GAP.tight },
    table: { marginTop: 0, marginBottom: 0 },
    tableGrid: { borderColor: p.hairlineStrong },
    tableHead: { backgroundColor: p.ash },
    tableCell: { fontSize: 13, lineHeight: 20, borderColor: p.hairline, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs },
    tableHeaderCell: { fontSize: 13, lineHeight: 20, fontWeight: 600, color: p.inkStrong },
    rule: { backgroundColor: p.hairline, marginTop: SPACE.xs, marginBottom: SPACE.xs },
  };
}

function createMessagePlugins(wb: Workbench, p: Palette) {
  const actions = computed(() => pluginActions(wb, "message"));
  const menuActions = computed(() => pluginActions(wb, "messageMenu"));
  const menu = computed(() => {
    const items = menuActions();
    return items.length ? [...linkMenu, ...items.map(action => ({
      id: `plugin:${action.key}`, label: pluginActionLabel(action),
    }))] : linkMenu;
  });
  // 共用操作列表，但每个正文视图仍独立维护链接与选区。
  const links = () => {
    const base = linkActions(wb, p);
    const select: typeof base.select = event => {
      if (!event.id.startsWith("plugin:")) return base.select(event);
      const action = menuActions().find(item => `plugin:${item.key}` === event.id);
      if (action) void runPluginAction(wb, action.key);
    };
    return { ...base, menu, select };
  };
  return { actions, links };
}

type MessagePlugins = ReturnType<typeof createMessagePlugins>;

function MarkdownTableNode(props: {
  p: Palette;
  table: TextViewTable;
  initialWidth?: number;
  renderImage: (image: TextViewImage, context: TextViewImageContext) => JSX.Element;
  onImagePress: (event: { image: TextViewImage }) => void;
  links: ReturnType<MessagePlugins["links"]>;
}) {
  const trackHeight = 8;
  const thumbHeight = 6;
  const containerWidth = signal<number>(
    props.initialWidth && props.initialWidth > 0 ? props.initialWidth : LAYOUT.contentMax,
  );
  const scrollRef = signal<ScrollRef | undefined>(undefined);
  const plan = computed(() => computeTableLayout(props.table, containerWidth()));
  const tableDoc = computed(() => ({
    blocks: [{ type: "table" as const, ...props.table }],
  }));

  const stylesFor = () => {
    const base = textViewStyles(props.p);
    const current = plan();
    return {
      ...base,
      root: { ...base.root, gap: 0 },
      table: { marginTop: 0, marginBottom: 0 },
      tableGrid: {
        ...base.tableGrid,
        minWidth: 0,
        width: "100%" as const,
        gridTemplateColumns: current.gridTemplateColumns,
      },
    };
  };

  return (
    <View
      testID="markdown-table"
      onLayout={(e) => {
        const w = Math.floor(e.bounds.size.width);
        if (w > 0 && Math.abs(w - containerWidth()) > 1) {
          containerWidth.set(w);
        }
      }}
      style={{ width: "100%", minWidth: 0 }}
    >
      <If
        when={plan().overflows}
        else={
          <TextView
            document={tableDoc()}
            selectable
            tableScrollbar={false}
            styles={stylesFor()}
            renderImage={props.renderImage}
            onImagePress={props.onImagePress}
            contextMenu={props.links.menu()}
            renderCustom={props.links.render}
            onSelectionChange={props.links.selection}
            onContextMenuSelect={props.links.select}
            onLinkPress={props.links.press}
          />
        }
      >
        {() => (
          <View style={{ width: "100%", minWidth: 0, gap: GAP.tight }}>
            <Scroll
              ref={(ref) => scrollRef.set(ref)}
              horizontal
              scrollbar={false}
              style={{ width: "100%" }}
            >
              <View style={{ width: plan().totalWidth }}>
                <TextView
                  document={tableDoc()}
                  selectable
                  tableScrollbar={false}
                  styles={stylesFor()}
                  renderImage={props.renderImage}
                  onImagePress={props.onImagePress}
                  contextMenu={props.links.menu()}
                  renderCustom={props.links.render}
                  onSelectionChange={props.links.selection}
                  onContextMenuSelect={props.links.select}
                  onLinkPress={props.links.press}
                />
              </View>
            </Scroll>
            <Scrollbar
              scroll={scrollRef()}
              axis="horizontal"
              mode="always"
              accessibilityLabel={tr("表格横向滚动条")}
              style={{
                width: "100%",
                height: trackHeight,
                padding: (trackHeight - thumbHeight) / 2,
                borderRadius: 999,
                backgroundColor: props.p.ash,
              }}
              thumbStyle={{
                height: thumbHeight,
                borderRadius: 999,
                backgroundColor: props.p.scrollThumb,
              }}
            />
          </View>
        )}
      </If>
    </View>
  );
}

function MarkdownSegmentView(props: {
  wb: Workbench;
  p: Palette;
  segment: () => TextSegment;
  plugins: MessagePlugins;
  imagesReady?: () => boolean;
}) {
  const segmentWidth = signal<number>(LAYOUT.contentMax);
  const live = computed(() => props.segment().live);
  const linkify = createStreamingFileLinker();
  const linked = computed(() => linkify(props.segment().block.text, live()));
  const parse = createStreamingDocumentParser();
  const managedDoc = computed(() => parse(linked(), live()));

  // 正文已持有的图片即使被工作台缓存淘汰，也可直接交给灯箱。
  let previews: MarkdownPreviews | undefined;
  const openImage = (clicked: TextViewImage) => {
    const refs = extractMarkdownImages(props.segment().block.text);
    let index = refs.findIndex(ref => ref.src === clicked.src && ref.alt === clicked.alt);
    if (index < 0) index = refs.findIndex(ref => ref.src === clicked.src);
    if (index < 0) index = refs.push({ src: clicked.src, alt: clicked.alt ?? "", title: clicked.title }) - 1;
    const ready = new Map<string, LocalImageData | null | undefined>();
    previews?.forEach((read, image) => ready.set(image.src, read()));
    const items = refs.map(({ src, alt, title }): LightboxImageItem => {
      const meta = { rawSrc: src, name: title || alt, alt };
      if (!isLocalImageSrc(src)) return { ...meta, src };
      const data = ready.get(src);
      if (data) return { ...meta, src: data.dataUrl, path: data.path, name: meta.name || data.name };
      return { ...meta, src: "", pendingProject: data === null ? undefined : props.wb.selectedProjectId() };
    });
    props.wb.openImageLightbox(items, index);
  };
  const renderImage = (image: TextViewImage, context: TextViewImageContext) => (
    <MarkdownImageNode
      wb={props.wb}
      p={props.p}
      image={image}
      context={context}
      imagesReady={props.imagesReady}
      previews={previews ??= new Map()}
      onOpen={openImage}
    />
  );

  const onImagePress = ({ image }: { image: TextViewImage }) => {
    openImage(image);
  };

  const links = props.plugins.links();

  return (
    <View
      onLayout={(e) => {
        const w = Math.floor(e.bounds.size.width);
        if (w > 0 && Math.abs(w - segmentWidth()) > 1) {
          segmentWidth.set(w);
        }
      }}
    >
      <TextView
        markdown={managedDoc() ? undefined : linked()}
        document={managedDoc() ?? undefined}
        selectable
        options={{ streaming: live() }}
        renderCodeBlock={(block) => <MarkdownCodeBlock wb={props.wb} p={props.p} block={block} />}
        styles={textViewStyles(props.p)}
        streamingCaret={
          live() ? (
            <View
              style={{
                width: 7,
                height: 15,
                marginLeft: SPACE.xs,
                borderRadius: 2,
                backgroundColor: props.p.ink,
              }}
            />
          ) : undefined
        }
        renderCustom={(node) => {
          if (node.name === MARKDOWN_TABLE_NODE && node.data) {
            return (
              <MarkdownTableNode
                p={props.p}
                table={node.data as TextViewTable}
                initialWidth={segmentWidth()}
                renderImage={renderImage}
                onImagePress={onImagePress}
                links={links}
              />
            );
          }
          return links.render(node);
        }}
        onSelectionChange={links.selection}
        renderImage={renderImage}
        onImagePress={onImagePress}
        contextMenu={links.menu()}
        onContextMenuSelect={links.select}
        onLinkPress={links.press}
      />
    </View>
  );
}

type MarkdownPreviews = Map<TextViewImage, () => LocalImageData | null | undefined>;

export function MarkdownImageNode(props: {
  previews?: MarkdownPreviews;
  wb: Workbench;
  p: Palette;
  image: TextViewImage;
  context: TextViewImageContext;
  projectOnly?: boolean;
  imagesReady?: () => boolean;
  onOpen: (image: TextViewImage) => void;
}) {
  const { wb, p, image, context } = props;
  const local = isLocalImageSrc(image.src);
  const ready = () => props.imagesReady?.() ?? true;
  const resolved = linkedSignal<LocalImageData | undefined>(() => {
    void ready();
    return undefined;
  });
  const failed = signal(false);

  if (local) {
    if (props.previews) {
      props.previews.set(image, () => failed() ? null : resolved());
      cleanup(() => { props.previews?.delete(image); });
    }
    effect(() => {
      if (!ready() || failed()) return;
      // 跨轮滚动会短暂经过多屏，只读取停留在预渲染区的图片。
      let current = true;
      const load = () => {
        void wb.readLocalImage(image.src, props.projectOnly).then((data) => {
          if (!current) return;
          if (data?.dataUrl) resolved.set(data);
          else failed.set(true);
        });
      };
      const timer = props.imagesReady ? setTimeout(load, 80) : undefined;
      if (timer === undefined) load();
      cleanup(() => {
        current = false;
        clearTimeout(timer);
      });
    });
  }

  const label = () => image.alt || image.title || (image.src.startsWith("data:") ? tr("图片") : image.src);
  const width = typeof image.width === "number" && image.width > 0 ? Math.min(image.width, 520) : 340;
  const height = typeof image.height === "number" && image.height > 0 ? Math.min(image.height, 320) : 210;

  const trigger = (
    <If
      when={!failed()}
      else={
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel={tr("打开图片文件 %{name}", { name: label() })}
          tooltip={tip(p, tr("无法直接预览，点击打开 %{path}", { path: image.src }))}
          onPress={() => {
            if (context.link?.url) {
              void wb.openFileLink(context.link.url);
            } else {
              void wb.openFileLink(image.src);
            }
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.related,
            alignSelf: "flex-start",
            paddingHorizontal: SPACE.sm,
            paddingVertical: SPACE.xs,
            borderRadius: 8,
            backgroundColor: p.ash,
            borderWidth: 1,
            borderColor: p.hairline,
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover, borderColor: p.hairlineBold }}
        >
          <FileIcon path={label()} p={p} size={13.5} fallbackColor={p.graphite} />
          <Text style={{ fontSize: 12, lineHeight: 16, color: p.charcoal, fontFamily: FONT_MONO }}>
            {label()}
          </Text>
        </View>
      }
    >
      <If
        when={ready() && (!local || !!resolved())}
        else={
          <View
            style={{
              alignSelf: "flex-start",
              borderRadius: 8,
              borderWidth: 1,
              borderColor: p.hairline,
              backgroundColor: p.ash,
            }}
          >
            <View style={{ width, height, maxWidth: "100%", alignItems: "center", justifyContent: "center" }}>
              <If when={ready()}>
                <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.mist }}>{tr("正在加载图片…")}</Text>
              </If>
            </View>
          </View>
        }
      >
        <View
          role={context.link ? undefined : "button"}
          focusable={!context.link}
          accessible
          accessibilityLabel={tr("预览图片 %{name}", { name: label() })}
          tooltip={tip(p, context.link ? context.link.url : tr("点击查看大图"))}
          onPress={
            context.link
              ? undefined
              : () => {
                  props.onOpen(image);
                }
          }
          style={{
            alignSelf: "flex-start",
            borderRadius: 8,
            overflow: "hidden",
            borderWidth: 1,
            borderColor: p.hairline,
            backgroundColor: p.ash,
            ...EASE_OUT,
          }}
          hoverStyle={{ borderColor: p.hairlineBold }}
        >
          <Image
            src={local ? resolved()?.dataUrl ?? "" : image.src}
            onError={() => failed.set(true)}
            style={{
              width,
              height,
              maxWidth: "100%",
              objectFit: "contain",
            }}
          />
        </View>
      </If>
    </If>
  );
  return <ResourceMenu wb={wb} p={p} url={image.src} trigger={trigger} />;
}

function turnHasRunningTool(turn: AssistantTurnEntry): boolean {
  return turn.segments.some((seg) => seg.kind === "process-group" && seg.runningTool !== null);
}

const FILE_CHIP_GAP = GAP.related;
const FILE_BAR_LAYOUT = { borderWidth: 1, paddingVertical: SPACE.sm, marginTop: SPACE.xs, gap: GAP.related };
const FILE_CHIP_LAYOUT = { borderWidth: 1, paddingVertical: SPACE.xs };
const FILE_LABEL = { fontSize: TYPE.caption, lineHeight: 16, fontFamily: FONT_SANS };
const DIFF_INITIAL_LINE_CAP = 600;

function openTurnFile(wb: Workbench, entry: TurnFileChange) {
  void wb.openInEditorPane({ path: entry.absolutePath, relativePath: entry.relativePath, label: entry.label });
}

// 收起态只有标题和一行文件。离屏实测沿用同一行高，不做差异统计或创建文件菜单。
function MeasureTurnFileChanges(props: { turn: () => AssistantTurnEntry }) {
  const hasChanges = () => props.turn().messages.some((m) =>
    m.blocks?.some((b) => b.type === "tool" && extractToolFileChanges(b).length > 0));
  return (
    <If when={hasChanges()}>
      <View style={{ ...FILE_BAR_LAYOUT, opacity: 0 }}>
        <Text style={FILE_LABEL}>{" "}</Text>
        <View style={FILE_CHIP_LAYOUT}><Text style={FILE_LABEL}>{" "}</Text></View>
      </View>
    </If>
  );
}

function TurnFileChangesBar(props: {
  wb: Workbench;
  p: Palette;
  turn: () => AssistantTurnEntry;
  onInspect: () => void;
}) {
  const { wb, p } = props;
  const files = computed(() => collectTurnFileChanges(props.turn(), wb.selectedProject()?.path));
  const expandedLimit = signal(0);
  const expanded = () => expandedLimit() > 0;
  const rowWidth = signal(0);

  const visibleCount = computed(() => {
    const list = files();
    if (list.length <= 1) return list.length;
    const available = rowWidth() > 0 ? rowWidth() : 560;
    const widths = list.map(estimateFileChipWidth);
    const moreWidthFor = (remaining: number) => 40 + (String(remaining).length + 1) * 7.6;
    return fitOneRow(widths, FILE_CHIP_GAP, available, moreWidthFor);
  });

  const shown = computed(() => files().slice(0, Math.max(visibleCount(), expandedLimit())));
  const hiddenCount = () => files().length - shown().length;
  const totalDelta = computed(() => {
    let added = 0;
    let removed = 0;
    let hasAny = false;
    for (const item of files()) {
      if (!item.hasPayload) continue;
      hasAny = true;
      added += item.added;
      removed += item.removed;
    }
    return { hasAny, added, removed };
  });

  const handleChipPress = (entry: TurnFileChange, index: number) => {
    if (!entry.hasPayload) return openTurnFile(wb, entry);
    const id = `turn:${wb.selectedSessionId()}:${props.turn().id}`;
    wb.editorPane.openTurnDiff(id, files(), index);
  };

  return (
    <If when={files().length > 0}>
      {() => (
        <View
          testID="turn-file-changes"
          style={{
            borderRadius: RADIUS.panel,
            borderCurve: "continuous",
            ...FILE_BAR_LAYOUT,
            borderColor: p.hairline,
            backgroundColor: p.canvasRaised,
            paddingHorizontal: SPACE.md,
            minWidth: 0,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, minWidth: 0 }}>
            <Icon icon={FileDiff} size={12.5} style={{ color: p.mist, flexShrink: 0 }} />
            <Text
              style={{
                ...FILE_LABEL,
                fontWeight: 400,
                color: p.graphite,
                fontVariant: ["tabular-nums"],
              }}
            >
              {tr("本轮修改 · %{count} 个文件", { count: files().length })}
            </Text>
            <View style={{ flex: 1 }} />
            <If when={totalDelta().hasAny && (totalDelta().added > 0 || totalDelta().removed > 0)}>
              {() => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
                  <If when={totalDelta().added > 0}>
                    <Text
                      style={{
                        fontSize: TYPE.micro,
                        lineHeight: 15,
                        fontWeight: 500,
                        color: p.success,
                        fontFamily: FONT_MONO,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      +{totalDelta().added}
                    </Text>
                  </If>
                  <If when={totalDelta().removed > 0}>
                    <Text
                      style={{
                        fontSize: TYPE.micro,
                        lineHeight: 15,
                        fontWeight: 500,
                        color: p.danger,
                        fontFamily: FONT_MONO,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      −{totalDelta().removed}
                    </Text>
                  </If>
                </View>
              )}
            </If>
            <If when={expanded() && !hiddenCount()}>
              {() => (
                <View
                  testID="turn-file-changes-more"
                  role="button"
                  accessible
                  accessibilityLabel={tr("收起修改的文件")}
                  tooltip={tip(p, tr("收起多余文件"))}
                  onPress={() => expandedLimit.set(0)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.tight,
                    flexShrink: 0,
                    marginLeft: SPACE.xs,
                    paddingHorizontal: SPACE.xs + 2,
                    paddingVertical: 2,
                    borderRadius: RADIUS.control - 2,
                    borderCurve: "continuous",
                    backgroundColor: "transparent",
                    ...EASE_OUT,
                  }}
                  hoverStyle={{ backgroundColor: p.ashHover }}
                  activeStyle={{ backgroundColor: p.ashActive }}
                >
                  <Text
                    style={{
                      fontSize: TYPE.micro,
                      lineHeight: 15,
                      fontWeight: 400,
                      color: p.graphite,
                      fontFamily: FONT_SANS,
                    }}
                  >
                    {tr("收起")}
                  </Text>
                  <Icon icon={ChevronUp} size={11.5} style={{ color: p.graphite, flexShrink: 0 }} />
                </View>
              )}
            </If>
          </View>

          <View
            onLayout={(e) => {
              if (e.bounds.size.width > 0) rowWidth.set(e.bounds.size.width);
            }}
            style={{
              flexDirection: "row",
              flexWrap: expanded() ? "wrap" : "nowrap",
              alignItems: "center",
              gap: FILE_CHIP_GAP,
              minWidth: 0,
            }}
          >
            <Each of={shown()} key={(item) => item.key}>
              {(item, idx) => {
                const entry = item;
                const tipText = () =>
                  entry().hasPayload
                    ? tr("%{path} · 点击查看变更", { path: entry().path })
                    : tr("%{path} · 点击打开文件", { path: entry().path });
                const trigger = (
                  <View
                    role="button"
                    accessible
                    accessibilityLabel={tr("查看修改的文件 %{name}", { name: entry().label })}
                    tooltip={tip(p, tipText())}
                    onPress={() => handleChipPress(entry(), idx())}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: GAP.related,
                      minWidth: 0,
                      maxWidth: 260,
                      flexShrink: files().length === 1 ? 1 : 0,
                      ...FILE_CHIP_LAYOUT,
                      paddingHorizontal: SPACE.sm,
                      borderRadius: RADIUS.control,
                      borderCurve: "continuous",
                      borderColor: p.hairline,
                      backgroundColor: p.paper,
                      ...EASE_OUT,
                    }}
                    hoverStyle={{
                      backgroundColor: p.ashHover,
                      borderColor: p.hairlineStrong,
                    }}
                    activeStyle={{ backgroundColor: p.ashActive }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.tight,
                        minWidth: 0,
                        flexShrink: 1,
                      }}
                    >
                      <FileIcon
                        path={entry().path}
                        p={p}
                        size={14}
                        fallbackColor={entry().isNew ? p.success : p.graphite}
                      />
                      <Text
                        style={{
                          flexShrink: 1,
                          minWidth: 0,
                          ...FILE_LABEL,
                          fontWeight: 500,
                          color: p.charcoal,
                          numberOfLines: 1,
                          textOverflow: "ellipsis",
                        }}
                      >
                        {entry().label}
                      </Text>
                      <If when={entry().count > 1}>
                        <Text
                          style={{
                            fontSize: TYPE.micro,
                            lineHeight: 14,
                            color: p.mist,
                            fontFamily: FONT_SANS,
                            fontVariant: ["tabular-nums"],
                            flexShrink: 0,
                          }}
                        >
                          ×{entry().count}
                        </Text>
                      </If>
                    </View>
                    <If when={entry().hasPayload && (entry().added > 0 || entry().removed > 0)}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
                        <If when={entry().added > 0}>
                          <Text
                            style={{
                              fontSize: TYPE.micro,
                              lineHeight: 14,
                              fontWeight: 500,
                              color: p.success,
                              fontFamily: FONT_MONO,
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            +{entry().added}
                          </Text>
                        </If>
                        <If when={entry().removed > 0}>
                          <Text
                            style={{
                              fontSize: TYPE.micro,
                              lineHeight: 14,
                              fontWeight: 500,
                              color: p.danger,
                              fontFamily: FONT_MONO,
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            −{entry().removed}
                          </Text>
                        </If>
                      </View>
                    </If>
                  </View>
                );

                return (
                  <ContextMenu
                    trigger={trigger}
                    popupStyle={{
                      width: 186,
                      padding: SPACE.xs,
                      backgroundColor: p.paper,
                      borderWidth: 1,
                      borderColor: p.hairlineStrong,
                      borderRadius: 10,
                      boxShadow: p.shadowModal,
                    }}
                  >
                    <If when={entry().hasPayload}>
                      <MenuItem
                        onSelect={() => handleChipPress(entry(), idx())}
                        style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 6 }}
                        hoverStyle={{ backgroundColor: p.ash }}
                      >
                        <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.charcoal }}>{tr("查看本次变更")}</Text>
                      </MenuItem>
                    </If>
                    <MenuItem
                      onSelect={() => openTurnFile(wb, entry())}
                      style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 6 }}
                      hoverStyle={{ backgroundColor: p.ash }}
                    >
                      <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.charcoal }}>{tr("预览文件")}</Text>
                    </MenuItem>
                    <MenuSeparator style={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }} />
                    <MenuItem
                      onSelect={() =>
                        void wb.openTargetInEditor(
                          {
                            path: entry().absolutePath,
                            relativePath: entry().relativePath,
                            label: entry().label,
                            kind: "file",
                          },
                          { forceAsk: true },
                        )
                      }
                      style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 6 }}
                      hoverStyle={{ backgroundColor: p.ash }}
                    >
                      <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.charcoal }}>{tr("选择编辑器打开")}</Text>
                    </MenuItem>
                    <MenuItem
                      onSelect={() =>
                        void wb.openTargetInEditor(
                          {
                            path: entry().absolutePath,
                            relativePath: entry().relativePath,
                            label: entry().label,
                            kind: "file",
                          },
                          { editorId: "file-manager" },
                        )
                      }
                      style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 6 }}
                      hoverStyle={{ backgroundColor: p.ash }}
                    >
                      <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.charcoal }}>{tr("打开文件位置")}</Text>
                    </MenuItem>
                    <MenuItem
                      onSelect={() => void wb.copyText(entry().absolutePath, tr("已复制文件路径"))}
                      style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 6 }}
                      hoverStyle={{ backgroundColor: p.ash }}
                    >
                      <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.charcoal }}>{tr("复制文件路径")}</Text>
                    </MenuItem>
                    <If when={!!entry().relativePath}>
                      <MenuItem
                        onSelect={() => {
                          const rel = entry().relativePath;
                          if (rel) void wb.copyText(rel, tr("已复制相对路径"));
                        }}
                        style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 6 }}
                        hoverStyle={{ backgroundColor: p.ash }}
                      >
                        <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.charcoal }}>{tr("复制相对路径")}</Text>
                      </MenuItem>
                    </If>
                  </ContextMenu>
                );
              }}
            </Each>

            <If when={hiddenCount() > 0}>
              {() => (
                <View
                  testID="turn-file-changes-more"
                  role="button"
                  accessible
                  accessibilityLabel={tr("展开更多修改的文件，剩余 %{count} 个", { count: hiddenCount() })}
                  tooltip={tip(p, tr("还有 %{count} 个文件，点击展开", { count: hiddenCount() }))}
                  onPress={() => {
                    props.onInspect();
                    expandedLimit.set(shown().length + 24);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.tight,
                    flexShrink: 0,
                    paddingHorizontal: SPACE.sm,
                    paddingVertical: SPACE.xs,
                    borderRadius: RADIUS.control,
                    borderCurve: "continuous",
                    borderWidth: 1,
                    borderColor: "transparent",
                    backgroundColor: p.ash,
                    ...EASE_OUT,
                  }}
                  hoverStyle={{ backgroundColor: p.ashHover, borderColor: p.hairlineStrong }}
                  activeStyle={{ backgroundColor: p.ashActive }}
                >
                  <Text
                    style={{
                      fontSize: TYPE.micro,
                      lineHeight: 16,
                      fontWeight: 500,
                      color: p.slate,
                      fontFamily: FONT_SANS,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    +{hiddenCount()}
                  </Text>
                  <Icon
                    icon={ChevronDown}
                    size={12}
                    style={{ color: p.slate, flexShrink: 0 }}
                  />
                </View>
              )}
            </If>
          </View>
        </View>
      )}
    </If>
  );
}

function diffLineStyle(line: TurnFileDiffLine, p: Palette): { color: string; bg?: string; prefix: string } {
  if (line.type === "added") return { color: p.success, bg: p.successBg, prefix: "+" };
  if (line.type === "removed") return { color: p.danger, bg: p.dangerBg, prefix: "-" };
  return { color: p.charcoal, prefix: " " };
}

export function TurnFileDiffView(props: {
  wb: Workbench;
  p: Palette;
  state: () => { files: TurnFileChange[]; index: number } | null;
  onSelectIndex: (index: number) => void;
}) {
  const { wb, p } = props;
  const showAllLines = linkedSignal(() => {
    const s = props.state();
    void s?.index;
    void s?.files[s?.index ?? 0]?.key;
    return false;
  });

  const activeEntry = computed(() => {
    const s = props.state();
    if (!s || s.files.length === 0) return null;
    const clamped = Math.max(0, Math.min(s.files.length - 1, s.index));
    return s.files[clamped] ?? null;
  });

  const diffLines = computed(() => {
    const entry = activeEntry();
    if (!entry || !entry.hasPayload) return [] as TurnFileDiffLine[];
    return buildTurnFileDiffLines(entry);
  });

  const visibleLines = computed(() => {
    const all = diffLines();
    if (showAllLines() || all.length <= DIFF_INITIAL_LINE_CAP) return all;
    return all.slice(0, DIFF_INITIAL_LINE_CAP);
  });

  return (
      <If when={activeEntry() !== null}>
        {() => {
          const entry = () => activeEntry()!;
          const files = () => props.state()?.files ?? [];
          const activeIdx = () => props.state()?.index ?? 0;
          return (
            <View testID="turn-file-diff" accessibilityLabel={tr("本轮文件变更")} style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
              {/* 顶部文件标题与操作 */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.related,
                  paddingHorizontal: SPACE.sm,
                  paddingVertical: SPACE.sm,
                  borderBottomWidth: 1,
                  borderBottomColor: p.hairline,
                  backgroundColor: p.canvasRaised,
                }}
              >
                <FileIcon
                  path={entry().path}
                  p={p}
                  size={16}
                  fallbackColor={entry().isNew ? p.success : p.slate}
                />
                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, minWidth: 0 }}>
                    <Text
                      style={{
                        flexShrink: 1,
                        minWidth: 0,
                        fontSize: 13.5,
                        lineHeight: 18,
                        fontWeight: 600,
                        color: p.inkStrong,
                        fontFamily: FONT_SANS,
                        numberOfLines: 1,
                        textOverflow: "ellipsis",
                      }}
                    >
                      {entry().label}
                    </Text>
                    <If when={entry().count > 1}>
                      <Text
                        style={{
                          fontSize: 11,
                          lineHeight: 15,
                          color: p.graphite,
                          fontFamily: FONT_SANS,
                          fontVariant: ["tabular-nums"],
                          flexShrink: 0,
                        }}
                      >
                        {tr("×%{count} 次修改", { count: entry().count })}
                      </Text>
                    </If>
                    <If when={entry().hasPayload && (entry().added > 0 || entry().removed > 0)}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
                        <If when={entry().added > 0}>
                          <Text
                            style={{
                              fontSize: 11.5,
                              lineHeight: 15,
                              fontWeight: 600,
                              color: p.success,
                              fontFamily: FONT_MONO,
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            +{entry().added}
                          </Text>
                        </If>
                        <If when={entry().removed > 0}>
                          <Text
                            style={{
                              fontSize: 11.5,
                              lineHeight: 15,
                              fontWeight: 600,
                              color: p.danger,
                              fontFamily: FONT_MONO,
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            −{entry().removed}
                          </Text>
                        </If>
                      </View>
                    </If>
                  </View>
                  <Text
                    style={{
                      fontSize: 11,
                      lineHeight: 15,
                      color: p.graphite,
                      fontFamily: FONT_MONO,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                    }}
                  >
                    {entry().path}
                  </Text>
                </View>

                <IconButton p={p} icon={Eye} size={24} iconSize={13} tooltip={tr("在分屏编辑器查看完整文件")}
                  accessibilityLabel={tr("查看完整文件")} onPress={() => openTurnFile(wb, entry())} />
                <IconButton p={p} icon={ExternalLink} size={24} iconSize={13} tooltip={tr("用外部编辑器打开")}
                  onPress={() => {
                    const current = entry();
                    void wb.openTargetInEditor({ path: current.absolutePath, relativePath: current.relativePath, label: current.label, kind: "file" });
                  }} />
                <IconButton p={p} icon={Copy} size={24} iconSize={13} tooltip={tr("复制文件路径")}
                  onPress={() => void wb.copyText(entry().path, tr("已复制文件路径"))} />
              </View>

              {/* 多文件切换栏 */}
              <If when={files().length > 1}>
                {() => (
                  <List
                    horizontal
                    each={files()}
                    keyExtractor={(file) => file.key}
                    initialScrollIndex={activeIdx()}
                    estimatedItemSize={130}
                    contentStyle={{ gap: GAP.group, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm }}
                    style={{ height: 42, borderBottomWidth: 1, borderBottomColor: p.hairline, backgroundColor: p.rail }}
                  >
                    {(f, idx) => {
                      const selected = () => idx() === activeIdx();
                      return (
                        <View
                          role="button"
                          accessible
                          accessibilityLabel={tr("切换到 %{name}", { name: f().label })}
                          onPress={() => props.onSelectIndex(idx())}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: GAP.related,
                            paddingHorizontal: SPACE.sm,
                            paddingVertical: SPACE.xs,
                            borderRadius: RADIUS.control,
                            borderWidth: 1,
                            borderColor: selected() ? p.hairlineStrong : "transparent",
                            backgroundColor: selected() ? p.paper : "transparent",
                            ...EASE_OUT,
                          }}
                          hoverStyle={{ backgroundColor: selected() ? p.paper : p.ashHover }}
                        >
                          <FileIcon
                            path={f().path}
                            p={p}
                            size={13}
                            fallbackColor={selected() ? p.inkStrong : p.slate}
                          />
                          <Text
                            style={{
                              fontSize: 11.5,
                              lineHeight: 15,
                              fontWeight: selected() ? 600 : 400,
                              color: selected() ? p.inkStrong : p.slate,
                              fontFamily: FONT_SANS,
                            }}
                          >
                            {f().label}
                          </Text>
                          <If when={f().hasPayload && (f().added > 0 || f().removed > 0)}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                              <If when={f().added > 0}>
                                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.success, fontFamily: FONT_MONO }}>
                                  +{f().added}
                                </Text>
                              </If>
                              <If when={f().removed > 0}>
                                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.danger, fontFamily: FONT_MONO }}>
                                  −{f().removed}
                                </Text>
                              </If>
                            </View>
                          </If>
                        </View>
                      );
                    }}
                  </List>
                )}
              </If>

              {/* Diff 正文 */}
              <Scroll style={{ flex: 1, minHeight: 0, backgroundColor: p.paper }}>
                <If
                  when={entry().hasPayload && diffLines().length > 0}
                  else={
                    <View style={{ padding: SPACE.xl, alignItems: "center", gap: GAP.group }}>
                      <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite }}>
                        {tr("该次调用仅记录了文件路径，未附带文本差异内容。")}
                      </Text>
                    </View>
                  }
                >
                  {() => (
                    <View style={{ paddingVertical: SPACE.sm }}>
                      <List each={visibleLines()} viewport="parent" estimatedItemSize={19} keyExtractor={(line) => line.id}>
                        {(line) => {
                          const st = () => diffLineStyle(line(), p);
                          return (
                            <If
                              when={line().type === "separator"}
                              else={
                                <View
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "flex-start",
                                    paddingHorizontal: SPACE.md,
                                    backgroundColor: st().bg,
                                  }}
                                >
                                  <Text
                                    style={{
                                      width: 16,
                                      flexShrink: 0,
                                      fontSize: 12,
                                      lineHeight: 19,
                                      color: st().color,
                                      fontFamily: FONT_MONO,
                                    }}
                                  >
                                    {st().prefix}
                                  </Text>
                                  <Text
                                    style={{
                                      flex: 1,
                                      minWidth: 0,
                                      fontSize: 12,
                                      lineHeight: 19,
                                      color: st().color,
                                      fontFamily: FONT_MONO,
                                    }}
                                  >
                                    {line().content || " "}
                                  </Text>
                                </View>
                              }
                            >
                              {() => (
                                <View
                                  style={{
                                    paddingHorizontal: SPACE.md,
                                    paddingVertical: SPACE.xs,
                                    marginVertical: SPACE.xs,
                                    backgroundColor: p.ash,
                                    borderTopWidth: 1,
                                    borderBottomWidth: 1,
                                    borderColor: p.hairline,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 11,
                                      lineHeight: 15,
                                      fontWeight: 500,
                                      color: p.slate,
                                      fontFamily: FONT_SANS,
                                    }}
                                  >
                                    ··· {line().content} ···
                                  </Text>
                                </View>
                              )}
                            </If>
                          );
                        }}
                      </List>

                      <If when={!showAllLines() && diffLines().length > DIFF_INITIAL_LINE_CAP}>
                        {() => (
                          <View style={{ padding: SPACE.md, alignItems: "center" }}>
                            <View
                              role="button"
                              accessible
                              accessibilityLabel={tr("展开全部 %{count} 行变更", { count: diffLines().length })}
                              onPress={() => showAllLines.set(true)}
                              style={{
                                paddingHorizontal: SPACE.md,
                                paddingVertical: SPACE.xs,
                                borderRadius: RADIUS.control,
                                borderWidth: 1,
                                borderColor: p.hairlineStrong,
                                backgroundColor: p.canvasRaised,
                              }}
                              hoverStyle={{ backgroundColor: p.ashHover }}
                            >
                              <Text style={{ fontSize: 12, lineHeight: 16, color: p.charcoal }}>
                                {tr("展开全部 %{count} 行变更", { count: diffLines().length })}
                              </Text>
                            </View>
                          </View>
                        )}
                      </If>
                    </View>
                  )}
                </If>
              </Scroll>
            </View>
          );
        }}
      </If>
  );
}

function canForkTurn(wb: Workbench) {
  const current = wb.selectedSession();
  return current?.backend === "pi" && current.source === "pi" && current.provider !== "imported" && !!current.filePath;
}

function AssistantTurnView(props: {
  wb: Workbench;
  p: Palette;
  turn: () => AssistantTurnEntry;
  selection: ReturnType<typeof createShareSelection>;
  plugins: MessagePlugins;
  actionsReady: () => boolean;
  imagesReady?: () => boolean;
  onInspect: () => void;
  isLast?: () => boolean;
  readOnly?: boolean;
  activeMatch?: boolean;
}) {
  const p = props.p;
  const turn = props.turn;
  const streaming = () => turn().streaming;
  const turnInProgress = () =>
    streaming() ||
    turnHasRunningTool(turn()) ||
    (!!props.isLast?.() && (props.wb.chat.streaming() || !!props.wb.chat.retry()));
  const session = () => props.wb.selectedSession();
  // 回复操作栏可换行，逐个留出按钮的位置，确保窄列测得的行高不变。
  const actionSlot = (render: () => JSX.Element) => (
    <If when={props.actionsReady()} else={<View style={{ width: CONTROL.sm, height: CONTROL.sm }} />}>
      {render}
    </If>
  );
  const forkBusy = () => {
    const action = props.wb.sessionAction();
    return !!action && action.sessionId === session()?.id && action.kind === "fork";
  };
  const forkDisabled = () =>
    !!props.wb.sessionAction() || props.wb.chat.streaming() || props.wb.chat.preparing();
  const replies = computed(() => {
    const wb = props.wb;
    if (!props.isLast?.() || props.readOnly || turnInProgress() || wb.busy() ||
        wb.chat.compacting() || wb.chat.restarting() || wb.queued().length || wb.currentGoal()?.status === "active" ||
        wb.historyStatus() === "loading" || wb.historyStatus() === "error") return [];
    const t = turn();
    if (t.errorMessage || (t.stopReason && !["stop", "end_turn"].includes(t.stopReason))) return [];
    // 同一轮可能包含多次工具调用，不把早先的计划或工具输出当作最终提问。
    const last = t.segments[t.segments.length - 1];
    if (last?.kind !== "text" || last.messageId !== t.id) return [];
    return matchQuickReplies(last.block.text, quickReplyRules);
  });
  const awaitingNextStep = () => {
    if (props.wb.chat.compacting()) return false;
    const t = turn();
    if (t.errorMessage) return false;
    if (t.streaming && !t.hasVisibleBlocks) return true;
    const lastMsg = t.messages[t.messages.length - 1];
    const lastSeg = t.segments[t.segments.length - 1];
    // 已有正文后新起一轮 assistant 消息（尚未收到首块）时，在正文末尾补展示等待行，避免无反馈像卡死。
    return !!lastMsg?.streaming && !(lastMsg.blocks?.length) && !(lastSeg?.kind === "process-group" && lastSeg.live);
  };

  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        gap: GAP.related,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: props.activeMatch ? p.brandBorder : "transparent",
        backgroundColor: props.activeMatch ? p.brandSoft : "transparent",
        padding: props.activeMatch ? SPACE.sm : 0,
        margin: props.activeMatch ? -SPACE.sm : 0,
      }}
    >
      <If when={turn().segments.length > 0}>
        <View style={{ gap: GAP.block }}>
          <Each of={turn().segments} key={(seg) => seg.key}>
            {(seg) => (
              <If
                when={seg().kind === "process-group"}
                else={
                  <MarkdownSegmentView
                    wb={props.wb}
                    p={p}
                    segment={() => seg() as TextSegment}
                    plugins={props.plugins}
                    imagesReady={props.imagesReady}
                  />
                }
              >
                {() => (
                  <If
                    when={props.actionsReady() || fontScale() !== 1}
                    else={<View style={{ height: CONTROL.md }} />}
                  >
                    {() => (
                      <ProcessGroupView wb={props.wb} p={p} segment={() => seg() as ProcessGroupSegment}
                        onInspect={props.onInspect} />
                    )}
                  </If>
                )}
              </If>
            )}
          </Each>
        </View>
      </If>

      <If when={awaitingNextStep()}>
        <PendingThinkingRow wb={props.wb} p={p} />
      </If>

      <If when={!!turn().errorMessage}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            gap: GAP.related,
            backgroundColor: p.dangerBg,
            borderRadius: 8,
            paddingHorizontal: SPACE.sm,
            paddingVertical: SPACE.sm,
          }}
        >
          <Icon icon={CircleAlert} size={14} style={{ color: p.danger }} />
          <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 19, color: p.danger }}>
            {turn().errorMessage}
          </Text>
        </View>
      </If>

      <If when={!turnInProgress() && turn().hasVisibleBlocks && turn().stopReason === "length" && !turn().errorMessage}>
        <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.warning }}>
          {tr("回复达到长度上限，已截断。")}
        </Text>
      </If>

      <If when={!turnInProgress()}>
        {() => (
          <If when={props.actionsReady()} else={<MeasureTurnFileChanges turn={turn} />}>
            {() => <TurnFileChangesBar wb={props.wb} p={p} turn={turn} onInspect={props.onInspect} />}
          </If>
        )}
      </If>

      <If when={!turnInProgress() && (turn().hasVisibleBlocks || !!turn().errorMessage)}>
        <View style={{ gap: GAP.related }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.tight,
              flexWrap: "wrap",
              marginLeft: formatMessageTime(turn().timestamp) ? 0 : -SPACE.xs,
            }}
          >
            <If when={!!formatMessageTime(turn().timestamp)}>
              <Text style={{ ...messageTimeStyle(p), marginRight: SPACE.xs }}>
                {formatMessageTime(turn().timestamp)}
              </Text>
            </If>
            {actionSlot(() => (
              <MessageAction
                p={p}
                icon={Copy}
                label={tr("复制回复 %{index}", { index: turn().lastIndex + 1 })}
                tipText={tr("复制这条回复的正文")}
                onPress={() => void props.wb.copyText(turnCopyText(turn()), tr("已复制回复"))}
              />
            ))}
            <If when={turn().segments.some(segment => segment.kind === "text")}>
              {() => actionSlot(() => <ShareAction p={p} selection={props.selection} entry={turn()} index={turn().lastIndex} />)}
            </If>
            <If when={canForkTurn(props.wb)}>
              {() => actionSlot(() => (
                <MessageAction
                  p={p}
                  icon={GitBranch}
                  label={tr("从此处分叉 %{index}", { index: turn().lastIndex + 1 })}
                  tipText={
                    forkDisabled() ? tr("正在生成回答，结束后再分叉") : tr("从这里分叉出一个新会话，继续往下聊")
                  }
                  disabled={forkDisabled()}
                  busy={forkBusy()}
                  onPress={() => {
                    const current = session();
                    if (current) void props.wb.forkSessionAt(current, turn().id);
                  }}
                />
              ))}
            </If>
            <If when={props.plugins.actions().length > 0}>
              {() => actionSlot(() => (
                <PluginActions wb={props.wb} p={p} location="message" actions={props.plugins.actions}
                  index={turn().lastIndex + 1} align="start" />
              ))}
            </If>
          </View>

          <If when={replies().length > 0}>
            <View
              testID="turn-quick-replies"
              style={{
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: GAP.related,
              }}
            >
              <Each of={replies()} key={(reply) => reply.label}>
                {(reply) => (
                  <View
                    role="button"
                    focusable
                    accessible
                    accessibilityLabel={tr("快捷回复：%{label}", { label: tr(reply().label) })}
                    tooltip={tip(p, reply().prompt)}
                    onPress={() => {
                      const action = reply();
                      if (replies().includes(action)) void props.wb.send(action.prompt);
                    }}
                    style={{
                      height: CONTROL.sm,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: GAP.tight,
                      paddingHorizontal: SPACE.sm + 2,
                      borderRadius: RADIUS.control,
                      borderCurve: "continuous",
                      borderWidth: 1,
                      borderColor: p.hairlineStrong,
                      backgroundColor: p.paper,
                      ...EASE_OUT,
                    }}
                    hoverStyle={{ backgroundColor: p.ashHover, borderColor: p.hairlineBold }}
                    activeStyle={{ backgroundColor: p.ashActive }}
                  >
                    <Icon icon={CornerDownRight} size={12} style={{ color: p.mist, flexShrink: 0 }} />
                    <Text
                      style={{
                        numberOfLines: 1,
                        fontSize: TYPE.caption,
                        lineHeight: 16,
                        fontWeight: 400,
                        color: p.charcoal,
                        fontFamily: FONT_SANS,
                      }}
                    >
                      {tr(reply().label)}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}

export interface RetryReasonView {
  summary: string;
  full: string;
  expandable: boolean;
}

export function formatRetryReason(errorMessage?: string | null): RetryReasonView | null {
  const full = String(errorMessage ?? "")
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!full) return null;
  const summary = full.replace(/\s+/g, " ");
  const expandable = full.includes("\n") || summary.length > 110;
  return { summary, full, expandable };
}

export function formatRetryStatus(retry: ChatRetryState, now = Date.now()): string {
  const attempt = Math.max(1, Number(retry.attempt ?? 1));
  const maxAttempts = Number(retry.maxAttempts ?? 0);
  const progress = maxAttempts > 0
    ? tr("（%{attempt}/%{maxAttempts}）", { attempt, maxAttempts })
    : tr("（第 %{attempt} 次）", { attempt });
  if (retry.inFlight) return tr("正在重试%{progress}…", { progress });
  const delayMs = Math.max(0, Number(retry.delayMs ?? 0));
  const startedAt = typeof retry.startedAt === "number" && retry.startedAt > 0 ? retry.startedAt : now;
  const remainingMs = delayMs - Math.max(0, now - startedAt);
  if (remainingMs <= 0) return tr("正在重试%{progress}…", { progress });
  const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
  return tr("连接异常，%{seconds} 秒后重试%{progress}", { seconds, progress });
}

function PendingThinkingRow(props: { wb: Workbench; p: Palette; timing?: () => ActivityTiming | null }) {
  const p = props.p;
  const now = signal(Date.now());
  const retryActive = computed(() => props.wb.chat.retry() !== null);
  const reason = computed(() => formatRetryReason(props.wb.chat.retry()?.errorMessage));
  const expanded = linkedSignal(() => {
    void retryActive();
    return false;
  });
  let timer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
  cleanup(stopTimer);
  effect(() => {
    const retry = props.wb.chat.retry();
    stopTimer();
    if (!retry || retry.inFlight) return;
    timer = setInterval(() => {
      const current = props.wb.chat.retry();
      if (!current || current.inFlight) {
        stopTimer();
        return;
      }
      now.set(Date.now());
    }, 250);
  });
  const label = () => {
    const retry = props.wb.chat.retry();
    return retry ? formatRetryStatus(retry, Math.max(now(), Date.now())) : tr("正在思考…");
  };
  return (
    <If
      when={retryActive()}
      else={
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: GAP.related, paddingVertical: SPACE.xs }}>
          <Spinner p={p} color={p.graphite} size={13} pendingSend />
          <Text
            style={{
              fontSize: 12.5,
              lineHeight: 18,
              color: p.graphite,
              fontFamily: FONT_SANS,
            }}
          >
            {props.wb.chat.preparing() ? tr("正在启动 Agent，就绪后自动发送…") : tr("正在思考…")}
          </Text>
          <If when={!!props.timing?.()}>
            {() => <LiveTimingRow p={p} timing={() => props.timing!()!} />}
          </If>
        </View>
      }
    >
      {() => (
        <View
          style={{
            borderRadius: 10,
            borderCurve: "continuous",
            borderWidth: 1,
            borderColor: p.warningBorder,
            backgroundColor: p.warningBg,
            overflow: "hidden",
          }}
        >
          <View
            role={reason()?.expandable ? "button" : undefined}
            accessible={!!reason()?.expandable}
            accessibilityLabel={reason()?.expandable ? (expanded() ? tr("收起重试错误详情") : tr("展开重试错误详情")) : undefined}
            accessibilityState={reason()?.expandable ? { expanded: expanded() } : undefined}
            onPress={reason()?.expandable ? () => expanded.set(!expanded()) : undefined}
            style={{
              paddingHorizontal: SPACE.md,
              paddingVertical: SPACE.sm,
              gap: GAP.group,
              ...EASE_OUT,
            }}
            hoverStyle={reason()?.expandable ? { backgroundColor: p.warningBg } : undefined}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
              <View style={{ width: 15, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                <Spinner p={p} color={p.warning} size={12.5} />
              </View>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 12.5,
                  lineHeight: 18,
                  fontWeight: 500,
                  color: p.charcoal,
                  fontFamily: FONT_SANS,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {label()}
              </Text>
              <If when={!!reason()?.expandable}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
                  <Text style={{ fontSize: 11, lineHeight: 15, fontWeight: 500, color: p.warning, fontFamily: FONT_SANS }}>
                    {expanded() ? tr("收起") : tr("详情")}
                  </Text>
                  <Icon
                    icon={expanded() ? ChevronDown : ChevronRight}
                    size={12}
                    style={{ color: p.warning }}
                  />
                </View>
              </If>
            </View>
            <If when={!!reason() && (!expanded() || !reason()!.expandable)}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: GAP.tight, paddingLeft: SPACE.xl }}>
                <Text
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 11.5,
                    lineHeight: 17,
                    color: p.slate,
                    fontFamily: FONT_MONO,
                    numberOfLines: reason()?.expandable ? 2 : undefined,
                  }}
                >
                  {tr("上次失败原因：%{reason}", { reason: reason()!.summary })}
                </Text>
              </View>
            </If>
          </View>
          <If when={expanded() && !!reason()?.expandable}>
            {() => (
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: p.warningBorder,
                  backgroundColor: p.paper,
                  paddingHorizontal: SPACE.md,
                  paddingVertical: SPACE.sm,
                  gap: GAP.group,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                  <Text style={{ flex: 1, fontSize: 10.5, lineHeight: 14, fontWeight: 600, letterSpacing: 0.4, color: p.mist }}>
                    {tr("上次失败详情")}
                  </Text>
                  <View
                    role="button"
                    accessible
                    accessibilityLabel={tr("复制重试错误信息")}
                    onPress={() => void props.wb.copyText(reason()!.full, tr("已复制错误信息"))}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: GAP.tight,
                      paddingHorizontal: SPACE.sm,
                      paddingVertical: SPACE.xs,
                      borderRadius: 5,
                      ...EASE_OUT,
                    }}
                    hoverStyle={{ backgroundColor: p.ashHover }}
                    activeStyle={{ backgroundColor: p.ashActive }}
                  >
                    <Icon icon={Copy} size={11} style={{ color: p.graphite }} />
                    <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("复制")}</Text>
                  </View>
                </View>
                <Text
                  style={{
                    fontSize: 11.5,
                    lineHeight: 17,
                    color: p.charcoal,
                    fontFamily: FONT_MONO,
                  }}
                >
                  {reason()!.full}
                </Text>
              </View>
            )}
          </If>
        </View>
      )}
    </If>
  );
}

function messageTimeStyle(p: Palette) {
  return { fontSize: TYPE.micro, lineHeight: 16, color: p.graphite, fontFamily: FONT_SANS, fontVariant: TABULAR_NUMS };
}

function formatMessageTime(timestamp?: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function MessageAction(props: {
  p: Palette;
  icon: any;
  label: string;
  tipText: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const p = props.p;
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={props.label}
      tooltip={tip(p, props.busy ? tr("正在处理…") : props.tipText)}
      onPress={() => {
        if (!props.disabled && !props.busy) props.onPress();
      }}
      style={{
        width: CONTROL.sm,
        height: CONTROL.sm,
        borderRadius: RADIUS.xs,
        alignItems: "center",
        justifyContent: "center",
        opacity: props.disabled ? 0.35 : 1,
        ...EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: p.ashHover }}
      focusVisibleStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}
    >
      <If when={!!props.busy} else={<Icon icon={props.icon} size={13} style={{ color: p.graphite }} />}>
        {() => <Spinner p={p} size={11} />}
      </If>
    </View>
  );
}

function NoticeRow(props: { p: Palette; message: () => UiMessage }) {
  const p = props.p;
  const tone = () => props.message().tone ?? "muted";
  const isAlert = () => tone() === "danger" || tone() === "warning";
  return (
    <If
      when={isAlert()}
      else={
        <View style={{ alignItems: "center", paddingVertical: SPACE.xs }}>
          <View style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 999, backgroundColor: p.ash }}>
            <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>{props.message().text}</Text>
          </View>
        </View>
      }
    >
      {() => (
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            gap: GAP.related,
            backgroundColor: tone() === "danger" ? p.dangerBg : p.warningBg,
            borderRadius: 8,
            paddingHorizontal: SPACE.md,
            paddingVertical: SPACE.sm,
            alignSelf: "center",
            maxWidth: "92%",
          }}
        >
          <Icon
            icon={CircleAlert}
            size={14}
            style={{ color: tone() === "danger" ? p.danger : p.warning, marginTop: SPACE.xs }}
          />
          <Text style={{ flexShrink: 1, minWidth: 0, fontSize: 12.5, lineHeight: 19, color: tone() === "danger" ? p.danger : p.warning }}>
            {props.message().text}
          </Text>
        </View>
      )}
    </If>
  );
}

const reeditLabel = () => tr("重新编辑");

// 历史图片按需读取：未点开时只显示数量，不把原图塞进时间线或草稿。
function HistoryImages(props: { wb: Workbench; p: Palette; message: () => UiMessage }) {
  const p = props.p;
  const items = signal<ChatImage[] | null>(null);
  const loading = signal(false);
  const load = async () => {
    if (loading()) return;
    loading.set(true);
    const res = await props.wb.readImages(props.message());
    loading.set(false);
    if (res) items.set(res);
  };
  return (
    <If when={!!items()} else={
      <View
        role="button"
        accessible
        accessibilityLabel={tr("查看历史图片 %{count} 张", { count: props.message().imageCount ?? 0 })}
        tooltip={tip(p, tr("点开后读取原图"))}
        onPress={() => void load()}
        style={{ alignSelf: "flex-start", paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 8, backgroundColor: p.ash, opacity: loading() ? 0.6 : 1 }}
        hoverStyle={{ backgroundColor: p.ashHover }}
        activeStyle={{ backgroundColor: p.ashActive }}
      >
        <Text style={{ fontSize: 12, lineHeight: 17, color: p.inkStrong }}>
          {loading() ? tr("正在读取图片…") : tr("查看图片 · %{count} 张", { count: props.message().imageCount ?? 0 })}
        </Text>
      </View>
    }>
      {() => <ChatImages wb={props.wb} p={p} images={items() ?? []} />}
    </If>
  );
}

function ReeditRequest(props: { wb: Workbench; p: Palette; readOnly?: boolean }) {
  const { wb, p } = props;
  const reediting = signal(false);
  const request = computed(() => {
    const items = wb.timeline();
    const last = items[items.length - 1];
    const failed = last?.kind === "assistant" ? !!last.errorMessage && !last.streaming
      : last?.kind === "notice" && last.tone === "danger";
    if (!failed || props.readOnly || wb.busy() || wb.chat.retry() || wb.draft() || wb.images().length) return null;
    if (wb.historyStatus() === "loading" || wb.historyStatus() === "error") return null;
    for (let i = items.length - 2; i >= 0; i--) {
      if (items[i].kind === "user") return items[i];
    }
    return null;
  });
  const fill = async (item: UiMessage) => {
    let attached = item.images ?? [];
    if (!attached.length && item.imageCount) {
      reediting.set(true);
      const res = await wb.readImages(item);
      reediting.set(false);
      if (!res) return;
      if (wb.draft() || wb.images().length) {
        wb.showToast(tr("草稿已修改，未回填原消息"), "info");
        return;
      }
      attached = res;
    }
    wb.draft.set(item.text ?? "");
    wb.setImages(attached);
  };
  return (
    <If when={!!request()}>
      {() => (
        <View
          role="button"
          accessible
          accessibilityLabel={reeditLabel()}
          tooltip={tip(p, reediting() ? tr("正在读取图片…") : tr("把这条消息放回输入框"))}
          onPress={() => {
            const item = request();
            if (item && !reediting()) void fill(item);
          }}
          style={{ alignSelf: "flex-start", paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 8, backgroundColor: p.ash, opacity: reediting() ? 0.6 : 1 }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Text style={{ fontSize: 12, lineHeight: 17, color: p.inkStrong }}>{reediting() ? tr("正在读取图片…") : reeditLabel()}</Text>
        </View>
      )}
    </If>
  );
}

// 有独立滚动位置、异步图片或仍在更新的行不能销毁；过程和文件卡片在首次交互后常驻。
function canParkRow(entry: TimelineEntry) {
  const interactive = /!\[|<|\||```|~~~/;
  if (entry.kind === "user") {
    const m = entry.message;
    return !m.images?.length && !m.imageCount && !interactive.test(m.text ?? "");
  }
  return entry.kind === "assistant-turn" && !entry.streaming && entry.segments.every(
    (seg) => !seg.live && (seg.kind === "process-group" || !interactive.test(seg.block.text)),
  );
}

type RowSize = { width: number; height: number };
// 只在当前时间线保留约四个双页窗口，避免用长篇正文作为常驻键。
const ROW_SIZE_LIMIT = 384;
const ROW_TEXT_LIMIT = 4096;
const BAND_SCREENS = 6;

function rememberSize(sizes: Map<string, RowSize>, key: string, size: RowSize) {
  sizes.set(key, size);
  if (sizes.size > ROW_SIZE_LIMIT) sizes.delete(sizes.keys().next().value!);
}

// 只复用布局完全由正文和操作栏决定的行；历史重载后对象会换，同一 id 的正文也可能被改写。
function rowMeasureKey(entry: TimelineEntry, wb: Workbench) {
  if (entry.kind === "user") {
    const { text, timestamp } = entry.message;
    if (text && text.length <= ROW_TEXT_LIMIT) return `u:${timestamp ?? ""}:${text}`;
  } else if (entry.kind === "assistant-turn" && !entry.errorMessage && entry.segments.length === 1) {
    const segment = entry.segments[0];
    if (segment.kind === "text" && !segment.live && segment.block.text.length <= ROW_TEXT_LIMIT) {
      return `a:${entry.timestamp ?? ""}:${canForkTurn(wb)}:${entry.stopReason === "length"}:${segment.block.text}`;
    }
  }
  return entry;
}

// 让命中行在布局完成后自行定位，同时登记轮次坐标供右侧会话刻度跳转与高亮。
function TimelineRow(props: {
  sizes: Map<string, RowSize>;
  measureKey: string | TimelineEntry | undefined;
  columnWidth: number;
  matchIndex: number | null;
  parkable: boolean;
  band: { top: number; bottom: number } | null;
  anchorId?: string;
  anchorKey?: string;
  onRegisterRef?: (id: string, ref: ViewRef | undefined) => void;
  onRebindAnchor?: (prevId: string, nextId: string, ref: ViewRef | undefined, y: number | undefined) => void;
  onMeasureRow?: (id: string | undefined, key: string | undefined, y: number, height: number) => void;
  onUnmountKey?: (key: string) => void;
  children: (actionsReady: () => boolean, imagesReady: () => boolean) => JSX.Element;
}) {
  const bounds = signal<{ y: number; width: number; height: number } | null>(null);
  const measured = linkedSignal<RowSize | undefined>(() => {
    const sizes = props.sizes;
    const key = props.measureKey;
    return typeof key === "string" ? sizes.get(key) : undefined;
  });
  const measureBody = (size: RowSize) => {
    if (size.width <= 0 || size.height <= 0) return;
    measured.set(size);
    const key = props.measureKey;
    if (typeof key !== "string") return;
    rememberSize(props.sizes, key, size);
  };
  // 图片行即使需要保留交互状态，也只在预渲染区内读取和挂载原生图片。
  const inBand = computed(() => {
    if (props.matchIndex !== null) return true;
    const band = props.band;
    const rect = bounds();
    return !!rect && (!band || (rect.y + rect.height >= band.top && rect.y <= band.bottom));
  });
  const actionsReady = computed(() => !props.parkable || inBand());
  // 历史加载时刻度暂时隐藏，不能沿用空列表的列宽；外层完成布局后按真实行宽复核。
  const parkedHeight = computed(() => {
    if (actionsReady()) return 0;
    const size = measured();
    return size && size.width === (bounds()?.width ?? props.columnWidth) ? size.height : 0;
  });
  let row: ViewRef | undefined;
  let lastY: number | undefined;
  let lastAnchorId: string | undefined;
  effect(() => {
    if (props.matchIndex !== null) row?.reveal({ vertical: "start", animated: false });
  });
  effect(() => {
    const id = props.anchorId;
    if (id === lastAnchorId) return;
    const prev = lastAnchorId;
    lastAnchorId = id;
    if (prev && id) {
      props.onRebindAnchor?.(prev, id, row, lastY);
    } else {
      if (prev) props.onRegisterRef?.(prev, undefined);
      if (id && row) props.onRegisterRef?.(id, row);
    }
  });
  cleanup(() => {
    const id = lastAnchorId ?? props.anchorId;
    if (id) props.onRegisterRef?.(id, undefined);
    if (props.anchorKey) props.onUnmountKey?.(props.anchorKey);
  });
  return (
    <View
      ref={(ref) => {
        row = ref;
        const id = props.anchorId;
        lastAnchorId = id;
        if (id) props.onRegisterRef?.(id, ref);
      }}
      onLayout={(e) => {
        lastY = e.bounds.origin.y;
        bounds.set({ y: lastY, width: e.bounds.size.width, height: e.bounds.size.height });
        if (props.anchorId || props.anchorKey) {
          props.onMeasureRow?.(props.anchorId, props.anchorKey, lastY, e.bounds.size.height);
        }
      }}
    >
      <If when={!parkedHeight()} else={<View style={{ height: parkedHeight() }} />}>
        {() => (
          <View onLayout={(e) => measureBody(e.bounds.size)}>
            {props.children(actionsReady, inBand)}
          </View>
        )}
      </If>
    </View>
  );
}

/** 右侧会话刻度条 + 可滚动画册目录浮层：每轮一条刻度，支持点击跳转与滚轮滚动。 */
function TurnRuler(props: {
  p: Palette;
  turns: () => TurnAnchor[];
  activeIndex: () => number;
  viewportHeight: () => number;
  directoryOpen: () => boolean;
  loading: () => boolean;
  onToggleDirectory: () => void;
  onCloseDirectory: () => void;
  onJump: (turn: TurnAnchor) => void;
  onWheel: (e: WheelEvent) => void;
}) {
  const p = props.p;
  const maxTicks = computed(() => {
    const h = props.viewportHeight();
    if (h <= 0) return 20;
    return Math.max(3, Math.min(34, Math.floor((h - 96) / RULER_TICK_SLOT)));
  });
  const ticks = computed(() => sampleRulerTicks(props.turns(), props.activeIndex(), maxTicks()));
  const activeTickIndex = computed(() => {
    const active = props.activeIndex();
    return ticks().findIndex((item) => item.index === active);
  });
  const hoverPos = signal<number | null>(null);
  const total = () => props.turns().length;
  const displayCurrent = () => Math.min(total(), Math.max(1, props.activeIndex() + 1));

  return (
    <If when={total() > 0}>
      {() => (
        <>
          <If when={props.directoryOpen()}>
            {() => (
              <View
                style={{
                  position: "absolute",
                  top: 14,
                  right: 54,
                  width: 268,
                  maxHeight: Math.max(180, props.viewportHeight() - 36),
                  backgroundColor: p.paper,
                  borderWidth: 1,
                  borderColor: p.hairlineStrong,
                  borderRadius: 12,
                  borderCurve: "continuous",
                  boxShadow: p.shadowPopover,
                  overflow: "hidden",
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.tight,
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                    borderBottomWidth: 1,
                    borderBottomColor: p.hairline,
                  }}
                >
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 12,
                      lineHeight: 16,
                      fontWeight: 600,
                      color: p.inkStrong,
                      fontFamily: FONT_SANS,
                    }}
                  >
                    {tr("会话刻度 · %{count} 轮", { count: total() })}
                  </Text>
                  <View
                    role="button"
                    accessible
                    accessibilityLabel={tr("关闭会话目录")}
                    onPress={props.onCloseDirectory}
                    hoverStyle={{ backgroundColor: p.ashHover }}
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 6,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon icon={X} size={12} style={{ color: p.graphite }} />
                  </View>
                </View>

                <List
                  testID="turn-directory"
                  each={props.turns()}
                  keyExtractor={(item) => item.renderKey}
                  estimatedItemSize={44}
                  initialScrollIndex={Math.max(0, props.activeIndex() - 2)}
                  style={{ height: Math.min(total() * 46 + 12, Math.max(100, props.viewportHeight() - 88)) }}
                  contentStyle={{ padding: SPACE.xs }}
                >
                  {(item) => {
                    const isActive = () => item().index === props.activeIndex();
                    return (
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={tr("目录跳到第 %{index} 轮：%{preview}", { index: item().index + 1, preview: item().preview })}
                        onPress={() => {
                          props.onJump(item());
                          props.onCloseDirectory();
                        }}
                        hoverStyle={{ backgroundColor: isActive() ? p.ashActive : p.ashHover }}
                        activeStyle={{ backgroundColor: p.ashActive }}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: GAP.related,
                          paddingHorizontal: SPACE.sm,
                          paddingVertical: SPACE.sm,
                          borderRadius: 8,
                          borderCurve: "continuous",
                          backgroundColor: isActive() ? p.ash : "transparent",
                          ...EASE_OUT,
                        }}
                      >
                        <View
                          style={{
                            minWidth: 22,
                            height: 18,
                            paddingHorizontal: SPACE.xs,
                            borderRadius: 5,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: item().streaming
                              ? p.brandSoft
                              : item().hasError
                                ? p.dangerBg
                                : isActive()
                                  ? p.inkStrong
                                  : p.ash,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 10.5,
                              lineHeight: 13,
                              fontWeight: 600,
                              fontVariant: ["tabular-nums"],
                              color: item().streaming
                                ? p.info
                                : item().hasError
                                  ? p.danger
                                  : isActive()
                                    ? p.paper
                                    : p.graphite,
                            }}
                          >
                            {item().index + 1}
                          </Text>
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                          <Text
                            style={{
                              fontSize: 12,
                              lineHeight: 16,
                              fontWeight: isActive() ? 600 : 400,
                              color: isActive() ? p.inkStrong : p.charcoal,
                              fontFamily: FONT_SANS,
                              numberOfLines: 1,
                            }}
                          >
                            {item().preview}
                          </Text>
                          <If when={!!formatMessageTime(item().timestamp)}>
                            <Text style={messageTimeStyle(p)}>
                              {formatMessageTime(item().timestamp)}
                            </Text>
                          </If>
                        </View>
                      </View>
                    );
                  }}
                </List>
              </View>
            )}
          </If>

          <View
            onWheel={props.onWheel}
            style={{
              position: "absolute",
              top: 12,
              bottom: 12,
              right: 10,
              width: 42,
              alignItems: "flex-end",
              justifyContent: "center",
              gap: GAP.related,
            }}
          >
            <View
              role="button"
              accessible
              accessibilityLabel={tr("会话刻度目录")}
              accessibilityState={{ expanded: props.directoryOpen() }}
              tooltip={tip(p, tr("第 %{current} / %{total} 轮 · 点击展开会话目录", { current: displayCurrent(), total: total() }), { placement: "left", offset: SPACE.sm })}
              onPress={props.onToggleDirectory}
              hoverStyle={{ backgroundColor: p.ashHover, borderColor: p.hairlineStrong }}
              activeStyle={{ backgroundColor: p.ashActive }}
              style={{
                paddingHorizontal: SPACE.xs,
                paddingVertical: SPACE.xs,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: props.directoryOpen() ? p.hairlineBold : p.hairline,
                backgroundColor: props.directoryOpen() ? p.ash : p.paper,
                ...EASE_OUT,
              }}
            >
              <Text
                style={{
                  textAlign: "center",
                  fontSize: 9.5,
                  lineHeight: 13,
                  fontWeight: 600,
                  color: props.directoryOpen() ? p.inkStrong : p.graphite,
                  fontVariant: ["tabular-nums"],
                  fontFamily: FONT_SANS,
                }}
              >
                {props.loading() ? "…" : total() > 99 ? `${displayCurrent()}\n${total()}` : `${displayCurrent()}/${total()}`}
              </Text>
            </View>

            <View
              onMouseMove={(e) => {
                const count = ticks().length;
                if (count <= 0) return;
                const pos = (e.position.y - RULER_TICK_SLOT / 2) / RULER_TICK_SLOT;
                hoverPos.set(Math.max(0, Math.min(count - 1, pos)));
              }}
              onMouseLeave={() => hoverPos.set(null)}
              style={{ alignItems: "flex-end", gap: 0 }}
            >
              <Each of={ticks()} key="index">
                {(item, tickIndex) => {
                  const visual = computed(() => {
                    const count = ticks().length;
                    const rawHover = hoverPos();
                    const clampedHover =
                      rawHover === null || count <= 0 ? null : Math.max(0, Math.min(count - 1, rawHover));
                    return computeRulerTickVisual(tickIndex(), activeTickIndex(), clampedHover);
                  });
                  const tickColor = () => {
                    if (item().streaming) return p.info;
                    if (item().hasError) return p.danger;
                    const tone = visual().tone;
                    return tone === 2 ? p.inkStrong : tone === 1 ? p.slate : p.hairlineBold;
                  };
                  return (
                    <View
                      role="button"
                      accessible
                      accessibilityLabel={tr("跳到第 %{index} 轮：%{preview}", { index: item().index + 1, preview: item().preview })}
                      tooltip={tip(p, `#${item().index + 1} · ${item().preview}`, { placement: "left", offset: SPACE.sm, delay: 120 })}
                      onMouseEnter={() => hoverPos.set(tickIndex())}
                      onPress={() => props.onJump(item())}
                      style={{
                        width: 38,
                        height: RULER_TICK_SLOT,
                        alignItems: "flex-end",
                        justifyContent: "center",
                        paddingRight: SPACE.xs,
                      }}
                    >
                      <View
                        style={{
                          width: RULER_TICK_MAX_WIDTH * RULER_TICK_BASE_SCALE,
                          height: 2.5,
                          borderRadius: 999,
                          backgroundColor: tickColor(),
                          opacity: visual().opacity,
                          transformOrigin: "100% 50%",
                          transform: rulerTickTransform(visual()),
                          transitionProperty: "transform, opacity, background-color",
                          transitionDuration: 180,
                          transitionTimingFunction: "spring(420, 32)",
                        }}
                      />
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </>
      )}
    </If>
  );
}

function HistoryButton(props: { p: Palette; busy: boolean; gap?: HistoryGap; newer?: boolean; onPress: () => void }) {
  const p = props.p;
  const label = () => props.newer ? tr("加载较新消息") : props.gap ? tr("加载中间消息（还剩 %{count} 条）", { count: props.gap.end - props.gap.start }) : tr("加载更早消息");
  return (
    <View style={{ alignItems: "center" }}>
      <View
        role="button"
        accessible
        accessibilityLabel={label()}
        onPress={props.onPress}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.tight,
          paddingHorizontal: SPACE.md,
          paddingVertical: SPACE.xs,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: p.hairlineStrong,
          backgroundColor: p.paper,
        }}
        hoverStyle={{ borderColor: p.hairlineBold }}
        activeStyle={{ backgroundColor: p.ash }}
      >
        <If when={props.busy} else={<Icon icon={History} size={12} style={{ color: p.graphite }} />}>
          {() => <Spinner p={p} size={12} />}
        </If>
        <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
          {props.busy ? tr("正在加载…") : label()}
        </Text>
      </View>
    </View>
  );
}

type ActivityTiming = { totalStart: number; stepStart: number };

function LiveTimingRow(props: { p: Palette; timing: () => ActivityTiming }) {
  const { p } = props;
  const now = signal(Date.now());
  const tick = setInterval(() => now.set(Date.now()), 1000);
  cleanup(() => clearInterval(tick));
  const elapsed = (start: number) => formatElapsed(now() - start);
  const timeStyle = {
    fontSize: TYPE.micro, fontFamily: FONT_SANS, fontVariant: TABULAR_NUMS,
    color: p.slate, numberOfLines: 1, flexShrink: 1, textOverflow: "ellipsis" as const,
  };
  const total = () => tr("总计 %{time}", { time: elapsed(props.timing().totalStart) });
  const current = () => tr("当前 %{time}", { time: elapsed(props.timing().stepStart) });
  return (
    <View
      testID="timeline-live-timing"
      tooltip={tip(p, `${total()} · ${current()}`)}
      style={{ flexDirection: "row", alignItems: "center", flexShrink: 1, minWidth: 0, gap: GAP.related }}
    >
      <Text style={timeStyle}>{total()}</Text>
      <Text style={{ ...timeStyle, color: p.charcoal }}>{current()}</Text>
    </View>
  );
}

function LiveActivityBar(props: {
  wb: Workbench;
  p: Palette;
  activity: () => LiveActivityState;
  timing: () => ActivityTiming;
  showActivity: () => boolean;
  following: () => boolean;
  onJumpToLatest: () => void;
}) {
  const p = props.p;
  const now = signal(Date.now());
  let timer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
  cleanup(stopTimer);
  effect(() => {
    const retry = props.wb.chat.retry();
    stopTimer();
    if (!retry || retry.inFlight) return;
    timer = setInterval(() => {
      const current = props.wb.chat.retry();
      if (!current || current.inFlight) {
        stopTimer();
        return;
      }
      now.set(Date.now());
    }, 250);
  });

  const isWarning = () => props.activity().tone === "warning";
  const spinnerColor = () => {
    const tone = props.activity().tone;
    if (tone === "warning") return p.warning;
    if (tone === "thinking") return p.thinking;
    if (tone === "info") return p.info;
    return p.graphite;
  };
  const labelText = () => {
    const current = props.activity();
    if (current.kind === "retry") {
      const retry = props.wb.chat.retry();
      if (retry) return formatRetryStatus(retry, Math.max(now(), Date.now()));
    }
    return current.label;
  };
  const detailText = () => props.activity().detail ?? "";
  const isMonoDetail = () => props.activity().kind === "tool" || props.activity().kind === "retry";
  const jumpable = () => !props.following();
  const compact = signal(false);
  const progress = () => props.activity().progress;

  return (
    <View
      testID={props.showActivity() ? "timeline-live-activity-bar" : undefined}
      onLayout={({ bounds }) => compact.set(bounds.size.width < LAYOUT.actionMin * 2)}
      style={{
        minHeight: props.showActivity() ? CONTROL.sm : 0,
        paddingVertical: props.showActivity() ? 0 : SPACE.xs,
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.related,
        paddingHorizontal: SPACE.md,
        backgroundColor: props.showActivity() && isWarning() ? p.warningBg : "transparent",
      }}
    >
      <If when={props.showActivity()}>
        {() => (
          <View
            onPress={jumpable() ? props.onJumpToLatest : undefined}
            tooltip={tip(p, [labelText(), detailText(), progress()].filter(Boolean).join(" · "))}
            style={{ flex: 1, minWidth: CONTROL.lg * 2, flexDirection: "row", alignItems: "center", gap: GAP.related, overflow: "hidden" }}
          >
            <Spinner p={p} color={spinnerColor()} size={TYPE.caption} />
            <Text style={{
              flexShrink: 1, minWidth: 0, fontSize: TYPE.caption, fontWeight: 500,
              color: p.inkStrong, fontFamily: FONT_SANS, fontVariant: TABULAR_NUMS,
              numberOfLines: 1, textOverflow: "ellipsis",
            }}>
              {labelText()}
            </Text>
            <If when={!compact() && !!detailText()}>
              {() => (
                <Text style={{
                  flex: 1, minWidth: 0, fontSize: TYPE.micro, color: p.graphite,
                  fontFamily: isMonoDetail() ? FONT_MONO : FONT_SANS,
                  numberOfLines: 1, textOverflow: "ellipsis",
                }}>
                  {detailText()}
                </Text>
              )}
            </If>
          </View>
        )}
      </If>
      <If when={!!progress()}>
        {() => (
          <View style={{ flexShrink: 1, minWidth: 0, maxWidth: "30%", marginRight: props.showActivity() ? 0 : "auto" }} tooltip={tip(p, progress()!)}>
            <Text style={{ fontSize: TYPE.micro, color: p.graphite, fontFamily: FONT_SANS, numberOfLines: 1, textOverflow: "ellipsis" }}>
              {progress()}
            </Text>
          </View>
        )}
      </If>
      <LiveTimingRow p={p} timing={props.timing} />
      <If when={jumpable()}>
        {() => (
          <View
            role="button"
            accessible
            accessibilityLabel={tr("回到最新消息")}
            tooltip={tip(p, tr("跳到最新运行步骤"))}
            onPress={props.onJumpToLatest}
            style={{
              flexDirection: "row", alignItems: "center", justifyContent: "center", gap: GAP.tight,
              height: CONTROL.sm, minWidth: CONTROL.sm, paddingHorizontal: SPACE.xs,
              borderRadius: RADIUS.control, flexShrink: 0, ...EASE_OUT,
            }}
            hoverStyle={{ backgroundColor: p.ashHover }}
            activeStyle={{ backgroundColor: p.ashActive }}
          >
            <Icon icon={ArrowDown} size={TYPE.control} style={{ color: p.ink }} />
            <If when={!compact()}>
              {() => <Text style={{ fontSize: TYPE.caption, color: p.ink, fontFamily: FONT_SANS }}>{tr("回到最新")}</Text>}
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

export function Timeline(props: {
  wb: Workbench;
  p: Palette;
  activeMatchIndex?: () => number | null;
  readOnly?: boolean;
}) {
  const wb = props.wb;
  const p = props.p;
  let scrollRef: ScrollRef | undefined;
  let followFrame: number | undefined;
  let shortPinFrame: number | undefined;
  const clearShortPinCheck = () => {
    if (shortPinFrame !== undefined) {
      cancelAnimationFrame(shortPinFrame);
      shortPinFrame = undefined;
    }
  };
  cleanup(() => {
    cancelAnimationFrame(followFrame);
    clearShortPinCheck();
  });
  // 是否跟随最新消息：用户向上翻历史时暂停自动滚动，回到底部、点「回到最新」或发送新消息后恢复。
  // 会话切换与新发送通过 linkedSignal 自动恢复跟随，避免在 effect 里写信号。
  // 新会话首轮落盘（new → session）属于同一会话就地改名，保持上下文纪元不变，避免清空已测量行高与发送置顶。
  let prevSessionRaw = "";
  let prevSessionProject = "";
  let prevSessionView = "";
  let prevHistoryLoading = false;
  let prevFirstRowKey: string | undefined;
  let contextEpoch = 0;
  const contextKey = computed(() => {
    const projectId = wb.selectedProjectId?.() ?? "";
    const sessionId = wb.selectedSessionId() ?? "";
    const view = wb.view();
    const historyLoading = wb.historyStatus() === "loading";
    const raw = `${projectId}|${sessionId}|${view}`;
    const list = wb.timeline();
    const firstKey = list[0] ? (list[0].renderKey ?? list[0].id) : undefined;
    if (raw !== prevSessionRaw) {
      const adoptedNewSession =
        prevSessionProject === projectId &&
        prevSessionView === "new" &&
        view === "session" &&
        !!firstKey &&
        firstKey === prevFirstRowKey;
      prevSessionRaw = raw;
      prevSessionProject = projectId;
      prevSessionView = view;
      if (!adoptedNewSession) contextEpoch += 1;
    } else if (historyLoading && !prevHistoryLoading) {
      contextEpoch += 1;
    }
    prevHistoryLoading = historyLoading;
    prevFirstRowKey = firstKey;
    return `${contextEpoch}`;
  });
  const sendSeqSig = computed(() => wb.chat.lastSend?.()?.seq ?? 0);
  const follow = linkedSignal(() => {
    void contextKey();
    void sendSeqSig();
    return true;
  });
  const directoryOpen = linkedSignal(() => {
    void contextKey();
    return false;
  });
  // 首次跟底前原生可能先报告零偏移；与用户后来滚回顶部区分开。
  const nativeOffset = linkedSignal<number | null>(() => {
    void contextKey();
    return null;
  });
  const scrollOffset = () => nativeOffset() ?? 0;
  const contentHeight = linkedSignal(() => {
    void contextKey();
    return 0;
  });
  const scrollContentHeight = linkedSignal(() => {
    void contextKey();
    return 0;
  });
  const naturalContentHeight = linkedSignal(() => {
    void contextKey();
    return 0;
  });
  const viewportHeight = signal(0);
  const containerHeight = signal(0);
  const viewportWidth = signal(0);
  const rowSizes = computed(() => {
    void fontScale();
    void pixelRatio();
    return new Map<string, RowSize>();
  });
  const listTopOffset = signal(30);
  const layoutTick = signal(0);
  const scrollReady = signal(0);
  const sendSettleTick = signal(0);
  const manualActiveId = linkedSignal<string | null>(() => {
    void contextKey();
    void sendSeqSig();
    return null;
  });
  // 记录每次新发送是否允许撑开底部留白：切会话或初次挂载时忽略旧 seq，仅当前会话内新发送激活；
  // 短会话在完整布局帧确认未溢出后关闭，避免流式回复越过一屏时突然跳动。
  let seenPinSeq = sendSeqSig();
  const sendPinAllowed = linkedSignal(() => {
    void contextKey();
    const seq = sendSeqSig();
    const active = seq > 0 && seq !== seenPinSeq;
    seenPinSeq = seq;
    return active;
  });
  const rowRefs = new Map<string, ViewRef>();
  const rowOffsets = new Map<string, number>();
  const pinRects = new Map<string, { y: number; height: number }>();
  let pendingAnchor: { y: number; height: number } | null = null;
  let navigation = 0;
  let handledSendSeq = sendSeqSig();
  let pendingSendPinSeq: number | null = null;
  let sendAnimating = false;
  let sendAnimTargetY: number | null = null;
  let sendAnimTimer: ReturnType<typeof setTimeout> | undefined;
  const clearSendAnim = () => {
    sendAnimating = false;
    sendAnimTargetY = null;
    if (sendAnimTimer !== undefined) {
      clearTimeout(sendAnimTimer);
      sendAnimTimer = undefined;
    }
  };
  cleanup(() => {
    navigation++;
    clearSendAnim();
  });
  let lastContext = "";
  let lastScrollContext = "";
  let lastScrollOffset = 0;
  let lastScrollContent = 0;
  let lastScrollViewport = 0;

  const pinnedSend = computed(() => {
    if (!sendPinAllowed()) return null;
    return wb.chat.lastSend?.() ?? null;
  });

  const sendSpacerHeight = computed(() => {
    const pin = pinnedSend();
    if (!pin) return 0;
    void layoutTick();
    const rect = pinRects.get(pin.key);
    if (!rect) return 0;
    const rowTop = listTopOffset() + rect.y;
    const natural = naturalContentHeight();
    // 刚插入的新行尚未计入父容器高度时跳过计算，等父容器完成布局后再撑开留白。
    if (natural < rowTop + rect.height - 1) return 0;
    return computeSendPinSpacer({
      rowTop,
      naturalHeight: natural,
      viewportHeight: viewportHeight(),
    });
  });

  const entries = computed<TimelineEntry[]>((previous) =>
    buildTimelineEntries(wb.timeline(), { activeTurn: wb.chat.streaming() && !wb.chat.compacting(), previous }),
  );
  const shareSelection = createShareSelection(contextKey, entries, wb, p);
  const messagePlugins = createMessagePlugins(wb, p);
  // 正文只挂载相邻两页。上翻后固定起点，避免新增消息挤走正在读的行。
  const pageSize = 48;
  const readingStart = linkedSignal<number | null>(() => {
    void contextKey();
    void sendSeqSig();
    return null;
  });
  const lastStart = () => Math.max(0, entries().length - pageSize * 2);
  const windowStart = computed(() => Math.min(readingStart() ?? lastStart(), lastStart()));
  const hasNewer = () => windowStart() < lastStart();
  const shownEntries = computed(() => entries().slice(windowStart(), windowStart() + pageSize * 2));
  // 不足一页时用上次同宽的正文高度决定是否值得延迟挂载。旧高度只作提示，绝不用于占位。
  const columnKey = computed(() => wb.selectedSessionId() ? `column:${wb.selectedSessionId()}` : undefined);
  const tallHistory = computed(() => {
    const key = columnKey();
    const size = key ? rowSizes().get(key) : undefined;
    return !!size && size.width === columnWidth() && viewportHeight() > 0 && size.height > BAND_SCREENS * viewportHeight();
  });
  const longWindow = computed(() => shownEntries().length >= pageSize || tallHistory());
  // 保留六屏正文，视口小幅折返时沿用上次范围，避免在整屏分界反复挂卸同一批行。
  const renderBand = computed<{ top: number; bottom: number; height: number } | null>((prev) => {
    const height = viewportHeight();
    if (!height || !longWindow()) return null;
    // 初始跟底前原生偏移仍为零，先按已布局的末屏挂载，避免短暂重建首屏再卸载。
    const offset = nativeOffset() ?? (follow() ? Math.max(0, naturalContentHeight() - height) : 0);
    const top = offset - listTopOffset() - (BAND_SCREENS - 1) * height / 2;
    if (prev?.height === height && Math.abs(prev.top - top) < 0.75 * height) return prev;
    return { top, bottom: top + BAND_SCREENS * height, height };
  });
  const focusEntry = (index: number) => {
    if (index < 0 || (index >= windowStart() && index < windowStart() + shownEntries().length)) return false;
    readingStart.set(Math.min(lastStart(), Math.max(0, index - pageSize)));
    return true;
  };
  const matchEntry = computed(() => {
    const index = props.activeMatchIndex?.();
    return index == null ? null : findMessageEntry(entries(), index);
  });
  effect(() => {
    const message = props.activeMatchIndex?.();
    if (message == null) return;
    const frame = requestAnimationFrame(() => {
      const index = matchEntry();
      if (index === null || props.activeMatchIndex?.() !== message) return;
      follow.set(false);
      focusEntry(index);
    });
    cleanup(() => cancelAnimationFrame(frame));
  });

  const readAnchors = createTurnProjection(extractTurnAnchors);
  const anchors = computed(() => readAnchors(entries()), { equals: sameTurnAnchors });
  const turns = computed(() => mergeTurnAnchors(anchors(), wb.historyTurns()));
  const turnIndex = computed(() => new Map(turns().map((turn) => [turn.id, turn.index])));
  const contentPaddingRight = computed(() =>
    computeTimelinePaddingRight(viewportWidth(), turns().length > 0, wb.plugins.active().layout.contentMax ?? Infinity, LAYOUT.gutter),
  );
  const columnWidth = computed(() => Math.min(LAYOUT.contentMax, viewportWidth() - LAYOUT.gutter - contentPaddingRight()));
  const liveActivity = computed(() =>
    props.readOnly || wb.chat.compacting()
      ? null
      : deriveLiveActivity({
          entries: entries(),
          streaming: wb.chat.streaming(),
          sending: wb.chat.sending(),
          preparing: wb.chat.preparing(),
          stopping: wb.chat.stopping(),
          retry: wb.chat.retry(),
        }),
  );

  const clock = createActivityClock();
  const timing = computed(() => clock(contextKey(), entries(), liveActivity(), wb.chat.retry(), Date.now()), {
    equals: (a, b) => a?.totalStart === b?.totalStart && a?.stepStart === b?.stepStart,
  });
  const showTiming = computed(() => !!timing() && !wb.chat.dialog() && matchEntry() === null);
  const showLiveBar = computed(() => {
    if (!showTiming()) return false;
    const activity = liveActivity()!;
    if (!follow()) return true;
    if (activity.hiddenAboveTail) return true;
    const ch = containerHeight();
    const pin = pinnedSend();
    void layoutTick();
    // 新发送首帧尚未完成行测量时暂缓弹出运行条，避免视口高度先缩后扩引发抖动与置顶偏差。
    if (pin && !pinRects.has(pin.key)) return false;
    return ch > 0 && naturalContentHeight() > ch + 24 && sendSpacerHeight() === 0;
  });

  const readProgress = createTurnProjection(progressEvents);
  const progressEventList = computed(() => readProgress(wb.timeline()), {
    equals: (a, b) => a.length === b.length && a.every((event, i) => event === b[i]),
  });
  const sessionProgress = computed(() => deriveSessionProgress(progressEventList(), wb.todos()));
  const showSessionProgress = computed(
    () => !wb.chat.dialog() && (sessionProgress().todos.length > 0 || sessionProgress().agents.length > 0),
  );
  const statusDockWarning = computed(() => showLiveBar() && liveActivity()?.tone === "warning");

  const showPendingThinking = computed(() => {
    if (wb.chat.dialog() || wb.chat.compacting()) return false;
    const retry = wb.chat.retry();
    if (!retry && !wb.chat.sending() && !wb.chat.streaming()) return false;
    const list = entries();
    const last = list[list.length - 1];
    if (last && last.kind === "assistant-turn") {
      // 首块尚未到达时 AssistantTurnView 内已渲染 PendingThinkingRow，避免重复展示。
      if (last.streaming && !last.hasVisibleBlocks && !last.errorMessage) return false;
      if (retry) return true;
      if (last.streaming || turnHasRunningTool(last)) return false;
      const lastSeg = last.segments[last.segments.length - 1];
      if (lastSeg?.kind === "process-group" && lastSeg.live) return false;
    }
    return true;
  });

  // 等待首块时复用思考行，不额外挤占发送置顶的视口。
  const inlineTiming = computed(() => showTiming() && !showLiveBar() && !hasNewer() && showPendingThinking() && !wb.chat.retry());
  const dockTiming = computed(() => showTiming() && !inlineTiming());
  const showStatusDock = computed(() => dockTiming() || showSessionProgress());

  const activeTurnIndex = computed(() => {
    void layoutTick();
    const list = turns();
    if (list.length === 0) return -1;
    const pinned = manualActiveId();
    const selected = pinned ? turnIndex().get(pinned) : undefined;
    if (selected !== undefined) return selected;
    if (follow()) return list.length - 1;
    // 与跳转时预留的顶部间距对齐，避免短消息刚定位就高亮下一轮。
    const probeY = scrollOffset() + 32 - listTopOffset();
    let active: number | undefined;
    for (const entry of shownEntries()) {
      if (entry.kind !== "user") continue;
      const index = turnIndex().get(entry.id);
      if (index === undefined) continue;
      active ??= index;
      const y = rowOffsets.get(entry.id);
      if (y === undefined) continue;
      if (y > probeY) break;
      active = index;
    }
    return active ?? list.length - 1;
  });

  effect(() => {
    const context = contextKey();
    if (context !== lastContext) {
      lastContext = context;
      lastScrollOffset = 0;
      lastScrollContent = 0;
      lastScrollViewport = 0;
      navigation++;
      pendingAnchor = null;
      pendingSendPinSeq = null;
      clearShortPinCheck();
      clearSendAnim();
      if (followFrame !== undefined) {
        cancelAnimationFrame(followFrame);
        followFrame = undefined;
      }
      rowOffsets.clear();
      rowRefs.clear();
      pinRects.clear();
    }
    const lastSend = wb.chat.lastSend?.() ?? null;
    if (!lastSend) {
      pendingSendPinSeq = null;
      clearShortPinCheck();
      clearSendAnim();
    } else if (lastSend.seq !== handledSendSeq) {
      handledSendSeq = lastSend.seq;
      navigation++;
      pendingAnchor = null;
      pendingSendPinSeq = lastSend.seq;
      clearShortPinCheck();
    }

    // 同行续写不改变滚动目标；换行、增删消息由下方的内容高度和布局信号驱动。
    void wb.chat.retry();
    void wb.chat.sending();
    void wb.chat.streaming();
    void wb.historyStatus();
    void wb.historyStart();
    void showLiveBar();
    void layoutTick();
    void scrollReady();
    void scrollContentHeight();
    void sendSettleTick();
    const natural = naturalContentHeight();
    const spacer = sendSpacerHeight();
    const total = contentHeight();
    const vp = viewportHeight();

    if (pendingSendPinSeq !== null) {
      const pin = pinnedSend();
      if (!pin || pin.seq !== pendingSendPinSeq) {
        pendingSendPinSeq = null;
        clearShortPinCheck();
      } else {
        const rect = pinRects.get(pin.key);
        const rowTop = rect ? listTopOffset() + rect.y : undefined;
        if (!rect || rowTop === undefined || vp <= 0 || natural < rowTop + rect.height - 1) return;
        if (natural <= vp + SEND_PIN_OVERFLOW_EPSILON) {
          // 延迟到完整布局帧后再确认短会话，避免父容器高度尚未更新时误杀刚越过一屏的发送置顶。
          if (shortPinFrame === undefined) {
            const checkSeq = pin.seq;
            shortPinFrame = requestAnimationFrame(() => {
              shortPinFrame = undefined;
              if (pendingSendPinSeq !== checkSeq || !sendPinAllowed()) return;
              const currentPin = pinnedSend();
              if (!currentPin || currentPin.seq !== checkSeq) return;
              const currentRect = pinRects.get(currentPin.key);
              const currentVp = viewportHeight();
              const currentNatural = naturalContentHeight();
              if (!currentRect || currentVp <= 0) return;
              const currentRowTop = listTopOffset() + currentRect.y;
              if (currentNatural < currentRowTop + currentRect.height - 1) return;
              if (currentNatural <= currentVp + SEND_PIN_OVERFLOW_EPSILON) {
                pendingSendPinSeq = null;
                sendPinAllowed.set(false);
              }
            });
          }
        } else {
          clearShortPinCheck();
          // 等待底部留白垫片与外层容器高度精确对齐后再滚，避免旧高度截断目标位置。
          const expectedHeight = natural + spacer;
          if (Math.abs(total - expectedHeight) > 2) return;
          pendingSendPinSeq = null;
          const targetY = Math.min(Math.max(0, expectedHeight - vp), Math.max(0, rowTop - SEND_PIN_TOP_GAP));
          if (Math.abs(targetY - scrollOffset()) > 4) {
            clearSendAnim();
            sendAnimating = true;
            sendAnimTargetY = targetY;
            sendAnimTimer = setTimeout(() => {
              clearSendAnim();
              sendSettleTick.update((n) => n + 1);
            }, 420);
            if (followFrame !== undefined) {
              cancelAnimationFrame(followFrame);
              followFrame = undefined;
            }
            followFrame = requestAnimationFrame(() => {
              followFrame = undefined;
              if (!pendingAnchor && follow() && matchEntry() === null) {
                scrollRef?.scrollTo({ y: targetY, animated: true });
              } else {
                clearSendAnim();
              }
            });
            return;
          }
        }
      }
    }

    if (sendAnimating) {
      // 留白仍在消耗阶段时 maxScroll 不变，不打断平滑顶起动画；
      // 若动画期间因输入框收缩或上方布局变化导致目标坐标偏移，同步修正终点；回复超出一屏立即恢复跟底。
      if (spacer > 0) {
        const pin = pinnedSend();
        const rect = pin ? pinRects.get(pin.key) : undefined;
        if (rect && vp > 0 && Math.abs(total - (natural + spacer)) <= 2) {
          const rowTop = listTopOffset() + rect.y;
          const targetY = Math.min(Math.max(0, natural + spacer - vp), Math.max(0, rowTop - SEND_PIN_TOP_GAP));
          if (sendAnimTargetY !== null && Math.abs(targetY - sendAnimTargetY) > 4) {
            sendAnimTargetY = targetY;
            if (followFrame !== undefined) {
              cancelAnimationFrame(followFrame);
              followFrame = undefined;
            }
            followFrame = requestAnimationFrame(() => {
              followFrame = undefined;
              if (!pendingAnchor && follow() && matchEntry() === null) {
                scrollRef?.scrollTo({ y: targetY, animated: true });
              } else {
                clearSendAnim();
              }
            });
          }
        }
        return;
      }
      clearSendAnim();
    }

    // 留白收缩尚未同步到外层高度时跳过跟底，避免滚动到瞬时过高的位置。
    if (spacer > 0 && Math.abs(total - (natural + spacer)) > 2) return;

    // 一帧内的增量共用一次滚动；执行前再检查，避免抢走刚发生的上翻或查找。
    if (pendingAnchor || !follow() || matchEntry() !== null || followFrame !== undefined) return;
    followFrame = requestAnimationFrame(() => {
      followFrame = undefined;
      if (pendingAnchor || !follow() || matchEntry() !== null) return;
      const activeSpacer = sendSpacerHeight();
      if (activeSpacer > 0) {
        const pin = pinnedSend();
        const rect = pin ? pinRects.get(pin.key) : undefined;
        const currentVp = viewportHeight();
        const currentNatural = naturalContentHeight();
        if (rect && currentVp > 0) {
          const rowTop = listTopOffset() + rect.y;
          const targetY = Math.min(
            Math.max(0, currentNatural + activeSpacer - currentVp),
            Math.max(0, rowTop - SEND_PIN_TOP_GAP),
          );
          if (Math.abs(scrollOffset() - targetY) > 2) {
            scrollRef?.scrollTo({ y: targetY, animated: false });
          }
          return;
        }
      }
      scrollRef?.scrollToEnd({ animated: false });
    });
  });

  let compensating = false;
  // 布局补偿本身也会触发滚动事件，不能把它当成反向翻页的手势。
  const compensate = (y: number) => {
    compensating = true;
    scrollRef?.scrollTo({ y: Math.max(0, y), animated: false });
    requestAnimationFrame(() => { compensating = false; });
  };
  const shiftWindow = (direction: -1 | 1, automatic = false) => {
    const rows = shownEntries();
    const id = rows[direction === -1 ? 0 : rows.length - 1]?.id;
    if (!id || pendingAnchor || wb.historyLoadingMore()) return;
    const anchor = { y: rowOffsets.get(id) ?? 0, height: contentHeight() };
    pendingAnchor = anchor;
    const offset = scrollOffset();
    clearSendAnim();
    pendingSendPinSeq = null;
    manualActiveId.set(null);
    follow.set(false);
    readingStart.set(Math.min(lastStart(), Math.max(0, windowStart() + direction * pageSize)));
    requestAnimationFrame(() => {
      if (pendingAnchor !== anchor) return;
      pendingAnchor = null;
      const y = rowOffsets.get(id);
      const overlap = Math.min(88, viewportHeight() * 0.45);
      if (y !== undefined) compensate(offset + y - anchor.y + (automatic ? 0 : direction * overlap));
    });
  };

  const loadEarlier = async (gap?: HistoryGap, automatic = false) => {
    if (wb.historyLoadingMore() || !wb.historyHasMore()) return;
    clearSendAnim();
    pendingSendPinSeq = null;
    sendPinAllowed.set(false);
    const token = ++navigation;
    const list = wb.timeline();
    const from = gap ? list.findIndex((row) => row.historyGap === gap) + 1 : 0;
    const id = list.slice(from).find((row) => row.kind === "user")?.id;
    const anchor = { y: id ? rowOffsets.get(id) ?? 0 : 0, height: contentHeight(), offset: scrollOffset() };
    pendingAnchor = anchor;
    const wasFollowing = follow();
    follow.set(false);
    manualActiveId.set(null);
    const loaded = await wb.loadEarlier(undefined, gap);
    if (token !== navigation) return;
    if (!loaded) {
      pendingAnchor = null;
      follow.set(wasFollowing);
      return;
    }
    const anchorIndex = id ? entries().findIndex((entry) => entry.id === id) : -1;
    if (id && anchorIndex < 0) {
      jumpToLatest();
      return;
    }
    if (!gap) readingStart.set(Math.max(0, anchorIndex - pageSize));
    else focusEntry(anchorIndex);
    // 等待插入后的布局再补偿。用原有用户行作锚点，避免把实时回复增长也算进前插高度。
    requestAnimationFrame(() => {
      if (pendingAnchor !== anchor || token !== navigation) return;
      pendingAnchor = null;
      const y = id ? rowOffsets.get(id) : undefined;
      const delta = y === undefined ? contentHeight() - anchor.height : y - anchor.y;
      const overlap = Math.min(88, viewportHeight() * 0.45);
      const target = automatic ? anchor.offset + delta
        : y !== undefined && !gap ? listTopOffset() + y - overlap : scrollOffset() + delta - overlap;
      compensate(target);
    });
  };

  const jumpToLatest = () => {
    clearSendAnim();
    pendingSendPinSeq = null;
    navigation++;
    manualActiveId.set(null);
    readingStart.set(null);
    follow.set(true);
    pendingAnchor = null;
    scrollRef?.scrollToEnd({ animated: true });
  };

  const jumpToTurn = async (turn: TurnAnchor) => {
    if (turn.offset !== undefined && wb.historyLoadingMore()) return;
    clearSendAnim();
    pendingSendPinSeq = null;
    const token = ++navigation;
    const wasFollowing = follow();
    follow.set(false);
    pendingAnchor = null;
    manualActiveId.set(turn.id);
    if (turn.offset !== undefined) {
      const loaded = await wb.loadEarlier(turn.offset);
      if (token !== navigation) return;
      if (!loaded) {
        manualActiveId.set(null);
        follow.set(wasFollowing);
        return;
      }
    }
    const moved = focusEntry(entries().findIndex((entry) => entry.id === turn.id));
    if (turn.offset !== undefined || moved) {
      requestAnimationFrame(() => {
        if (token === navigation) rowRefs.get(turn.id)?.reveal({ vertical: "start", animated: false });
      });
    } else {
      const y = rowOffsets.get(turn.id);
      if (y !== undefined && scrollRef) {
        scrollRef.scrollTo({ y: Math.max(0, listTopOffset() + y - 18), animated: true });
      } else {
        rowRefs.get(turn.id)?.reveal({ vertical: "start", animated: true });
      }
    }
  };

  const forwardWheelFromRuler = (e: WheelEvent) => {
    if (!scrollRef) return;
    clearSendAnim();
    pendingSendPinSeq = null;
    const step = e.deltaMode === "lines" ? e.delta.y * 36 : e.delta.y;
    const maxScroll = Math.max(0, contentHeight() - viewportHeight());
    const nextY = Math.min(maxScroll, Math.max(0, scrollOffset() + step));
    manualActiveId.set(null);
    follow.set(!hasNewer() && maxScroll - nextY <= 56);
    scrollRef.scrollTo({ y: nextY, animated: false });
  };

  const registerRowRef = (id: string, ref: ViewRef | undefined) => {
    if (ref) rowRefs.set(id, ref);
    else {
      rowRefs.delete(id);
      rowOffsets.delete(id);
    }
  };

  const rebindRowAnchor = (prevId: string, nextId: string, ref: ViewRef | undefined, y: number | undefined) => {
    const prevY = y ?? rowOffsets.get(prevId);
    rowRefs.delete(prevId);
    rowOffsets.delete(prevId);
    if (ref) rowRefs.set(nextId, ref);
    if (prevY !== undefined) rowOffsets.set(nextId, prevY);
  };

  const recordRowLayout = (id: string | undefined, key: string | undefined, y: number, height: number) => {
    let changed = false;
    if (id) {
      const prev = rowOffsets.get(id);
      if (prev === undefined || Math.abs(prev - y) > 0.5) {
        rowOffsets.set(id, y);
        changed = true;
      }
    }
    if (key) {
      const prev = pinRects.get(key);
      if (!prev || Math.abs(prev.y - y) > 0.5 || Math.abs(prev.height - height) > 0.5) {
        pinRects.set(key, { y, height });
        changed = true;
      }
    }
    if (changed) layoutTick.update((n) => n + 1);
  };

  const unregisterRowKey = (key: string) => {
    pinRects.delete(key);
  };

  return (
    <View
      onLayout={(e) => {
        if (e.bounds.size.height > 0) containerHeight.set(e.bounds.size.height);
      }}
      style={{ flex: 1, minHeight: 0, flexDirection: "column" }}
    >
      <View style={{ flex: 1, minHeight: 0 }}>
      <Scroll
        testID="timeline-scroll"
        smoothWheel
        scrollEventThrottle={16}
        ref={(ref) => {
          const prev = scrollRef;
          scrollRef = ref;
          if (ref && ref !== prev) scrollReady.update((n) => n + 1);
        }}
        onLayout={(e) => {
          viewportHeight.set(e.bounds.size.height);
          viewportWidth.set(e.bounds.size.width);
        }}
        onScroll={(e) => {
          const currentContext = contextKey();
          const prevOffset = lastScrollOffset;
          const prevContent = lastScrollContent;
          const prevViewport = lastScrollViewport;
          lastScrollOffset = e.offset.y;
          lastScrollContent = e.contentSize.height;
          lastScrollViewport = e.size.height;
          if (e.offset.y !== 0 || nativeOffset() !== null) nativeOffset.set(e.offset.y);
          contentHeight.set(e.contentSize.height);
          scrollContentHeight.set(e.contentSize.height);

          // 会话切换或历史加载期间的原生夹紧事件属于上下文重置，不能误判为用户主动上翻。
          if (currentContext !== lastScrollContext || wb.historyStatus() === "loading") {
            lastScrollContext = currentContext;
            return;
          }

          // 内容收缩（过程卡片折叠、切到较短内容、窗口前移）或视口增高（输入框清空、底部栏收起）
          // 都会让 maxScroll 变小并夹紧 offset.y，不属于用户主动上翻。
          const prevMaxScroll = Math.max(0, prevContent - prevViewport);
          const nextMaxScroll = Math.max(0, e.contentSize.height - e.size.height);
          const clampShrank = prevContent > 0 && nextMaxScroll < prevMaxScroll - 0.5;
          const viewportGrew = prevViewport > 0 && e.size.height > prevViewport + 0.5;
          const movedUp = !clampShrank && !viewportGrew && e.offset.y < prevOffset - 0.5;
          const movedDown = e.offset.y > prevOffset + 0.5;
          const distance = e.contentSize.height - (e.offset.y + e.size.height);
          const edge = Math.min(112, Math.max(64, e.size.height * 0.12));
          if (!pendingAnchor && !compensating && !wb.historyLoadingMore() && matchEntry() === null
            && !manualActiveId() && prevViewport === e.size.height && prevContent === e.contentSize.height) {
            if (movedUp && e.offset.y < edge) {
              if (windowStart() > 0) shiftWindow(-1, true);
              else if (wb.historyStart() > 0) void loadEarlier(undefined, true);
            } else if (movedDown && distance < edge && hasNewer()) {
              shiftWindow(1, true);
            }
          }
          if (Math.abs(e.offset.y - prevOffset) > 2) manualActiveId.set(null);
          // 尺寸变化也会触发 onScroll，离底变远不等于用户主动上翻；
          // 从底部启动动画跳转时首帧仍在底阈内，上移过程不能反手重新开启自动跟随。
          if (!pendingAnchor) {
            if (!hasNewer() && e.contentSize.height <= e.size.height + 56) {
              follow.set(true);
              clearSendAnim();
            } else if (movedUp && distance > 56) {
              if (readingStart() === null) readingStart.set(windowStart());
              follow.set(false);
              clearSendAnim();
            } else if (!hasNewer() && movedDown && distance <= 56) {
              readingStart.set(null);
              follow.set(true);
              if (distance <= 4) clearSendAnim();
            }
          }
        }}
        style={{ flex: 1, minHeight: 0 }}
      >
        <View
          onLayout={(e) => {
            if (e.bounds.size.height > 0) contentHeight.set(e.bounds.size.height);
          }}
          style={{ width: "100%", alignItems: "center" }}
        >
          <View
            onLayout={(e) => {
              if (e.bounds.size.height > 0) {
                naturalContentHeight.set(e.bounds.size.height);
              }
            }}
            style={{
              width: "100%",
              alignItems: "center",
              paddingLeft: LAYOUT.gutter,
              paddingRight: contentPaddingRight(),
              paddingTop: GAP.section,
              paddingBottom: LAYOUT.gutter,
            }}
          >
            <View
              testID="timeline-column"
              onLayout={(e) => {
                if (e.bounds.origin.y >= 0) listTopOffset.set(e.bounds.origin.y);
                const key = columnKey();
                const count = shownEntries().length;
                if (key && count > 0 && count < pageSize && e.bounds.size.height > 0) {
                  rememberSize(rowSizes(), key, e.bounds.size);
                }
              }}
              style={{ width: "100%", maxWidth: wb.plugins.active().layout.contentMax, gap: GAP.section }}
            >
              <ReadingSurface wb={wb} />
            <If when={windowStart() > 0 || wb.historyStart() > 0}>
              <HistoryButton p={p} busy={wb.historyLoadingMore()} onPress={() => windowStart() > 0 ? shiftWindow(-1) : void loadEarlier()} />
            </If>

            <If
              when={entries().length > 0}
              else={
                <View style={{ alignItems: "center", paddingTop: SPACE.empty, gap: GAP.related }}>
                  <If when={wb.historyStatus() === "loading"}>
                    {() => (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                        <Spinner p={p} />
                        <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite }}>{tr("正在读取会话历史…")}</Text>
                      </View>
                    )}
                  </If>
                  <If when={wb.historyStatus() !== "loading"}>
                    {() => (
                      <Text style={{ fontSize: 13, lineHeight: 20, color: p.mist }}>
                        {tr("这个会话还没有消息，发送第一条指令开始。")}
                      </Text>
                    )}
                  </If>
                </View>
              }
            >
              {() => (
                <Each of={shownEntries()} key={(entry) => entry.renderKey}>
                  {(entry, entryIndex) => {
                    const notice = () => (entry() as Extract<ReturnType<typeof entry>, { kind: "notice" }>).message;
                    const isMatch = computed(() => {
                      const index = matchEntry();
                      return index !== null && index === windowStart() + entryIndex();
                    });
                    const inspected = signal(false);
                    const eligible = computed(() => canParkRow(entry()));
                    const parkable = computed(() => !inspected() && eligible() &&
                      entry().renderKey !== pinnedSend()?.key &&
                      !(entry().kind === "assistant-turn" && entryIndex() === shownEntries().length - 1));
                    const measureKey = computed(() => parkable() && !isMatch() ? rowMeasureKey(entry(), wb) : undefined);
                    return (
                      <TimelineRow
                        matchIndex={isMatch() ? props.activeMatchIndex?.() ?? null : null}
                        band={renderBand()}
                        parkable={longWindow() && parkable()}
                        columnWidth={columnWidth()}
                        sizes={rowSizes()}
                        measureKey={measureKey()}
                        anchorId={entry().id}
                        anchorKey={entry().kind === "user" ? entry().renderKey : undefined}
                        onRegisterRef={registerRowRef}
                        onRebindAnchor={rebindRowAnchor}
                        onMeasureRow={recordRowLayout}
                        onUnmountKey={unregisterRowKey}
                      >
                        {(actionsReady, imagesReady) => <If
                          when={entry().kind !== "notice"}
                          else={
                            <If when={!!notice().historyGap} else={<NoticeRow p={p} message={notice} />}>
                              {() => (
                                <HistoryButton p={p} busy={wb.historyLoadingMore()} gap={notice().historyGap}
                                  onPress={() => void loadEarlier(notice().historyGap)} />
                              )}
                            </If>
                          }
                        >
                          <If
                            when={entry().kind === "user"}
                            else={
                              <AssistantTurnView
                                wb={wb}
                                p={p}
                                turn={() => entry() as AssistantTurnEntry}
                                selection={shareSelection}
                                plugins={messagePlugins}
                                actionsReady={actionsReady}
                                imagesReady={longWindow() ? imagesReady : undefined}
                                onInspect={() => inspected.set(true)}
                                isLast={() => !hasNewer() && entryIndex() === shownEntries().length - 1}
                                readOnly={props.readOnly}
                                activeMatch={isMatch()}
                              />
                            }
                          >
                            {() => {
                              const userEntry = () => entry() as Extract<ReturnType<typeof entry>, { kind: "user" }>;
                              const message = () => userEntry().message;
                              const userLinks = messagePlugins.links();
                              const linked = computed(() => linkifyUserFilePaths(message().text ?? "", wb.info()?.stateDir));
                              const doc = computed(() => parseManagedDocument(linked()));
                              const userTextStyles = () => {
                                const base = textViewStyles(p);
                                return {
                                  ...base,
                                  root: {
                                    ...base.root,
                                    fontSize: 14.5,
                                    lineHeight: 23,
                                    color: p.charcoal,
                                  },
                                  paragraph: {
                                    ...base.paragraph,
                                    marginTop: 0,
                                    marginBottom: 0,
                                  },
                                };
                              };
                              const openUserMarkdownImage = (img: TextViewImage) => {
                                if (isLocalImageSrc(img.src)) {
                                  void wb.openFileLink(img.src);
                                } else {
                                  wb.openImageLightbox([{ src: img.src, rawSrc: img.src, name: img.title || img.alt, alt: img.alt }]);
                                }
                              };
                              return (
                                <View style={{ alignItems: "flex-end", gap: GAP.tight }}>
                                  <View
                                    style={{
                                      maxWidth: "76%",
                                      backgroundColor: isMatch() ? p.brandSoft : p.bubbleBg,
                                      borderWidth: 1,
                                      borderColor: isMatch() ? p.brandBorder : p.hairline,
                                      borderRadius: 18,
                                      borderCurve: "continuous",
                                      borderBottomRightRadius: 6,
                                      paddingHorizontal: SPACE.lg,
                                      paddingVertical: SPACE.md,
                                      gap: GAP.related,
                                    }}
                                  >
                                    <If when={!!message().images?.length}>
                                      {() => <ChatImages wb={wb} p={p} images={message().images ?? []} imagesReady={longWindow() ? imagesReady : undefined} />}
                                    </If>
                                    <If when={!message().images?.length && !!message().imageCount}>
                                      {() => <HistoryImages wb={wb} p={p} message={message} />}
                                    </If>
                                    <If when={!!message().text}>
                                      <TextView
                                        selectable
                                        markdown={doc() ? undefined : linked()}
                                        document={doc()}
                                        renderCustom={userLinks.render}
                                        onSelectionChange={userLinks.selection}
                                        styles={userTextStyles()}
                                        contextMenu={userLinks.menu()}
                                        onLinkPress={userLinks.press}
                                        onContextMenuSelect={userLinks.select}
                                        onImagePress={({ image }) => openUserMarkdownImage(image)}
                                        renderImage={(image, context) => (
                                          <MarkdownImageNode
                                            wb={wb}
                                            p={p}
                                            image={image}
                                            context={context}
                                            imagesReady={longWindow() ? imagesReady : undefined}
                                            onOpen={openUserMarkdownImage}
                                          />
                                        )}
                                      />
                                    </If>
                                  </View>
                                  <View style={{ flexDirection: "row", minHeight: SPACE.xl, alignItems: "center", gap: GAP.tight, marginRight: -SPACE.xs }}>
                                    <If when={!!formatMessageTime(message().timestamp)}>
                                      <Text style={{ ...messageTimeStyle(p), marginRight: SPACE.xs }}>
                                        {formatMessageTime(message().timestamp)}
                                      </Text>
                                    </If>
                                    <If when={actionsReady() && !!message().text}>
                                      {() => (
                                        <MessageAction
                                          p={p}
                                          icon={Copy}
                                          label={tr("复制消息 %{index}", { index: userEntry().messageIndex + 1 })}
                                          tipText={tr("复制消息文字")}
                                          onPress={() => void wb.copyText(message().text ?? "", tr("已复制消息"))}
                                        />
                                      )}
                                    </If>
                                    <If when={actionsReady()}>
                                      {() => <ShareAction p={p} selection={shareSelection} entry={userEntry()} index={userEntry().messageIndex} />}
                                    </If>
                                    <If when={actionsReady() && messagePlugins.actions().length > 0}>
                                      {() => <PluginActions wb={wb} p={p} location="message" actions={messagePlugins.actions}
                                        index={userEntry().messageIndex + 1} />}
                                    </If>
                                  </View>
                                </View>
                              );
                            }}
                          </If>
                        </If>}
                      </TimelineRow>
                    );
                  }}
                </Each>
              )}
            </If>

            <If when={hasNewer()}>
              {() => <HistoryButton p={p} newer busy={false} onPress={() => shiftWindow(1)} />}
            </If>
            <If when={!hasNewer() && showPendingThinking()}>
              {() => <PendingThinkingRow wb={wb} p={p} timing={() => inlineTiming() ? timing() : null} />}
            </If>

            <If when={!hasNewer()}>
              {() => <ReeditRequest wb={wb} p={p} readOnly={props.readOnly} />}
            </If>
          </View>
        </View>
        <View testID="send-scroll-spacer" style={{ width: "100%", height: sendSpacerHeight() }} />
      </View>
      </Scroll>

      <TurnRuler
        p={p}
        turns={turns}
        activeIndex={activeTurnIndex}
        viewportHeight={viewportHeight}
        directoryOpen={directoryOpen}
        loading={wb.historyLoadingMore}
        onToggleDirectory={() => directoryOpen.set(!directoryOpen())}
        onCloseDirectory={() => directoryOpen.set(false)}
        onJump={jumpToTurn}
        onWheel={forwardWheelFromRuler}
      />

      <If when={!follow() && !showLiveBar() && matchEntry() === null && wb.timeline().length > 0}>
        {() => (
          <View style={{ position: "absolute", bottom: 14, right: turns().length > 0 ? 56 : 24 }}>
            <View
              role="button"
              accessible
              accessibilityLabel={tr("回到最新消息")}
              tooltip={tip(p, tr("跳到最新消息"))}
              onPress={jumpToLatest}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.tight,
                paddingHorizontal: SPACE.md,
                paddingVertical: SPACE.sm,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: p.hairlineStrong,
                backgroundColor: p.paper,
                boxShadow: p.shadowPopover,
              }}
              hoverStyle={{ borderColor: p.hairlineBold }}
              activeStyle={{ backgroundColor: p.ash }}
            >
              <Icon icon={ArrowDown} size={13} style={{ color: p.ink }} />
              <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 500, color: p.inkStrong }}>{tr("回到最新")}</Text>
            </View>
          </View>
        )}
      </If>
      </View>

      <If when={wb.chat.compacting()}>
        {() => (
          <View style={{ flexShrink: 0, paddingHorizontal: LAYOUT.gutter, paddingTop: SPACE.sm, paddingBottom: SPACE.sm }}>
            <View style={{ width: "100%", maxWidth: wb.plugins.active().layout.contentMax, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: GAP.related }}>
              <Spinner p={p} color={p.graphite} size={TYPE.control} pendingSend />
              <Text style={{ fontSize: TYPE.control, lineHeight: 18, color: p.graphite, fontFamily: FONT_SANS }}>
                {wb.chat.stopping() ? tr("正在取消压缩…") : wb.chat.preparing() ? tr("正在启动 Agent，准备压缩上下文…") : tr("正在压缩上下文…")}
              </Text>
            </View>
          </View>
        )}
      </If>
      <If when={showStatusDock()}>
        {() => (
          <View style={{ flexShrink: 0, paddingHorizontal: LAYOUT.gutter, paddingTop: SPACE.xs }}>
            <View testID="timeline-status-dock" style={{
                width: "100%", maxWidth: wb.plugins.active().layout.contentMax, alignSelf: "center",
                borderRadius: RADIUS.control, borderCurve: "continuous", borderWidth: 1,
                borderColor: statusDockWarning() ? p.warningBorder : p.hairline,
                backgroundColor: p.canvasRaised, overflow: "hidden",
              }}>
              <If when={dockTiming()}>
                {() => (
                  <LiveActivityBar
                    wb={wb}
                    p={p}
                    activity={() => liveActivity()!}
                    timing={() => timing()!}
                    showActivity={showLiveBar}
                    following={follow}
                    onJumpToLatest={jumpToLatest}
                  />
                )}
              </If>
              <If when={dockTiming() && showSessionProgress()}>
                {() => <View style={{ height: 1, backgroundColor: p.hairline }} />}
              </If>
              <If when={showSessionProgress()}>
                {() => <SessionProgressBar p={p} progress={sessionProgress} contextKey={contextKey} />}
              </If>
            </View>
          </View>
        )}
      </If>
      <If when={shareSelection.keys() !== null}>
        {() => <MessageShareBar p={p} selection={shareSelection} />}
      </If>
      <If when={shareSelection.preview()}>
        {(images) => <SharePreview p={p} wb={wb} images={images()} close={() => shareSelection.preview.set(null)} />}
      </If>
      <TaskPanel wb={wb} p={p} />
    </View>
  );
}
