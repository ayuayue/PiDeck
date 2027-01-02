import { tr } from './i18n';
import { Animated, cleanup, computed, createAnimatedValue, Easing, effect, keymap, linkedSignal, List, Scroll, signal, Text, View } from "nsh";
import { Input, Popover } from "nsh/base";
import type { InputRef } from "nsh";
import { fileTrigger, projectFilePath, referenceText, validFilePath } from "./fileReferences";
import { ChatImages } from "./ImageStrip";
import { addImages, IMAGE_LIMIT, imageReadMessage, pickImages, type ImageSource } from "./chatImages";
import { Icon } from "./icon";
import { smoothCaret, typingFeedback } from "./plugins/motion";
import { pluginActions } from "./plugins/actions";
import { PluginActions } from "./plugins/PluginActions";
import { FileIcon } from "./FileIcon";
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Folder,
  GitBranch,
  ImagePlus,
  Monitor,
  Pencil,
  Square,
  Sparkles,
  Terminal,
  X,
} from "nsh-icon-lucide";
import type { FileEntry } from "./api";
import { acpProvider, BackendPicker } from "./BackendPicker";
import {
  AcpConfigOptionDropdown,
  AcpPresetsDropdown,
  extraAcpConfigOptions,
  ModelDropdown,
  ThinkingDropdown,
  thinkingOptions,
} from "./ComposerPickers";
import { GoalBanner } from "./GoalPanel";
import { ComposerUsage } from "./ComposerUsage";
import { computerActive, computerOutcomeColor, ComputerPanel } from "./ComputerUse";
import type { Palette } from "./theme";
import { CONTROL, GAP, EASE_OUT, FONT_SANS, FONT_MONO, LAYOUT, RADIUS, SPACE, SPRING_SOFT, TABULAR_NUMS, tailPath, TYPE } from "./theme";
import type { Workbench } from "./workbench";
import { IconButton, Spinner, onAccent, tip } from "./widgets";
import { INPUT_ENHANCE, INPUT_PREDICTION, useDraftGeneration } from "./plugins/aiWorkflows";

const PASTE_FILE_MIN_CHARS = 5000;
const INPUT_LINE_HEIGHT = 22;

type Trigger =
  | { kind: "slash"; query: string; start: number; end: number }
  | { kind: "file"; query: string; start: number; end: number };

interface MenuRow {
  key: string;
  kind: "slash" | "file";
  name: string;
  path: string;
  label: string;
  subText: string;
  badge: string;
}

/** 根据当前文本与光标识别 `/` 命令或 `@` 文件引用片段。 */
function detectTrigger(text: string, rawCaret: number): Trigger | null {
  const caret = Math.max(0, Math.min(rawCaret, text.length));
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const file = fileTrigger(text, caret);
  if (file) return file;
  const slashMatch = before.match(/^\/([^\s]*)$/);
  if (slashMatch && after.match(/^\S*$/)) {
    const query = slashMatch[1] ?? "";
    const tail = after.match(/^\S*/)?.[0] ?? "";
    return { kind: "slash", query: query + tail, start: 0, end: caret + tail.length };
  }
  return null;
}

function commandSourceLabel(source: string): string {
  switch (source) {
    case "builtin":
      return tr("内置");
    case "prompt":
      return tr("提示词");
    case "skill":
      return tr("技能");
    case "extension":
    case "command":
      return tr("扩展");
    default:
      return source || tr("命令");
  }
}

function slashSourceLabel(command: { source?: string }): string {
  return commandSourceLabel(command.source ?? "extension");
}

/** 输入框下方上下文条中的 Git 分支快捷查看/切换器。 */
function ComposerGitBranch(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const open = signal(false);
  const status = wb.git.status;
  const branchName = () => status()?.branch || wb.git.branches()?.current || "HEAD";
  const dirtyCount = () => (status()?.clean ? 0 : status()?.files.length ?? 0);
  const branches = () => wb.git.branches()?.branches ?? [];
  const busy = () => wb.git.actionBusy() !== "";
  const tooltipText = () => {
    const count = dirtyCount();
    const state = count > 0 ? tr('%{count} 项未提交改动', { count }) : tr("工作区干净");
    return tr('Git 分支：%{branch} · %{state}（点击切换分支或打开 Git 面板）', { branch: branchName(), state });
  };
  const openGitDrawer = () => {
    open.set(false);
    if (!wb.drawerOpen()) wb.toggleDrawer();
    wb.setDrawerTab("git");
  };

  return (
    <If when={!!status()?.isRepo}>
      {() => (
        <Popover
          open={open()}
          placement="top"
          align="start"
          offset={SPACE.sm}
          margin={SPACE.md}
          closeOnEscape
          closeOnPressOutside
          onOpenChange={({ open: next }) => {
            open.set(next);
            if (next && !wb.git.branches()) {
              wb.refreshGit();
            }
          }}
          popupStyle={{
            width: 244,
            backgroundColor: p.paper,
            borderWidth: 1,
            borderColor: p.hairlineStrong,
            borderRadius: RADIUS.panel,
            borderCurve: "continuous",
            boxShadow: p.shadowPopover,
            overflow: "hidden",
          }}
          trigger={
            <View
              testID="composer-git-branch"
              role="button"
              accessible
              accessibilityLabel={tr("查看或切换 Git 分支")}
              tooltip={tip(p, tooltipText())}
              style={{
                height: 24,
                paddingHorizontal: SPACE.sm,
                borderRadius: 7,
                borderCurve: "continuous",
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.tight,
                maxWidth: 210,
                minWidth: 0,
                flexShrink: 1,
                backgroundColor: open() ? p.ashActive : "transparent",
                ...EASE_OUT,
              }}
              hoverStyle={{ backgroundColor: p.ashHover }}
              activeStyle={{ backgroundColor: p.ashActive }}
            >
              <Icon icon={GitBranch} size={12} style={{ color: open() ? p.inkStrong : p.graphite, flexShrink: 0 }} />
              <Text
                style={{
                  fontSize: TYPE.micro,
                  lineHeight: 15,
                  fontWeight: 500,
                  color: open() ? p.inkStrong : p.slate,
                  fontFamily: FONT_MONO,
                  numberOfLines: 1,
                  flexShrink: 1,
                }}
              >
                {branchName()}
              </Text>
              <If when={dirtyCount() > 0}>
                {() => (
                  <View
                    style={{
                      minWidth: 16,
                      height: 16,
                      paddingHorizontal: SPACE.xs,
                      borderRadius: RADIUS.pill,
                      backgroundColor: p.warningBg,
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        lineHeight: 13,
                        fontWeight: 600,
                        color: p.warning,
                        fontFamily: FONT_MONO,
                        fontVariant: TABULAR_NUMS,
                      }}
                    >
                      {dirtyCount()}
                    </Text>
                  </View>
                )}
              </If>
              <Icon
                icon={open() ? ChevronUp : ChevronDown}
                size={10.5}
                style={{ color: p.mist, flexShrink: 0 }}
              />
            </View>
          }
        >
          <If when={open()}>
            {() => (
              <View style={{ backgroundColor: p.paper }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                    borderBottomWidth: 1,
                    borderBottomColor: p.hairline,
                    backgroundColor: p.canvasRaised,
                  }}
                >
                  <Text style={{ fontSize: TYPE.micro, lineHeight: 14, fontWeight: 600, color: p.graphite, fontFamily: FONT_SANS }}>
                    {tr('Git 分支')}
                  </Text>
                  <View
                    role="button"
                    accessible
                    accessibilityLabel={tr("打开 Git 面板")}
                    onPress={openGitDrawer}
                    style={{
                      paddingHorizontal: SPACE.xs,
                      paddingVertical: 2,
                      borderRadius: 5,
                      ...EASE_OUT,
                    }}
                    hoverStyle={{ backgroundColor: p.ashHover }}
                    activeStyle={{ backgroundColor: p.ashActive }}
                  >
                    <Text style={{ fontSize: TYPE.micro, lineHeight: 14, fontWeight: 500, color: p.brand, fontFamily: FONT_SANS }}>
                      {tr('打开 Git 面板')}
                    </Text>
                  </View>
                </View>

                <If
                  when={branches().length > 0}
                  else={
                    <View style={{ paddingHorizontal: SPACE.md, paddingVertical: SPACE.md }}>
                      <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.graphite, fontFamily: FONT_SANS }}>
                        {tr('当前分支：%{branch}', { branch: branchName() })}
                      </Text>
                    </View>
                  }
                >
                  {() => (
                    <Scroll style={{ maxHeight: 196 }}>
                      <View style={{ padding: SPACE.xs, gap: 2 }}>
                        <Each of={branches()} key={(name) => name}>
                          {(getName) => {
                            const name = getName;
                            const isCurrent = () => name() === branchName();
                            return (
                              <View
                                role="button"
                                accessible
                                accessibilityLabel={tr('快捷切换分支 %{name}', { name: name() })}
                                onPress={() => {
                                  if (busy()) return;
                                  open.set(false);
                                  if (!isCurrent()) void wb.checkoutBranch(name());
                                }}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: GAP.related,
                                  paddingHorizontal: SPACE.sm,
                                  paddingVertical: SPACE.xs,
                                  minHeight: 28,
                                  borderRadius: 7,
                                  backgroundColor: isCurrent() ? p.ash : "transparent",
                                  opacity: busy() && !isCurrent() ? 0.55 : 1,
                                  ...EASE_OUT,
                                }}
                                hoverStyle={{ backgroundColor: isCurrent() ? p.ash : p.ashHover }}
                                activeStyle={{ backgroundColor: p.ashActive }}
                              >
                                <Icon
                                  icon={GitBranch}
                                  size={12}
                                  style={{ color: isCurrent() ? p.inkStrong : p.graphite, flexShrink: 0 }}
                                />
                                <Text
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    fontSize: TYPE.caption,
                                    lineHeight: 16,
                                    fontWeight: isCurrent() ? 600 : 400,
                                    color: isCurrent() ? p.inkStrong : p.charcoal,
                                    fontFamily: FONT_MONO,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {name()}
                                </Text>
                                <If when={isCurrent()}>
                                  <Icon icon={Check} size={12} style={{ color: p.brand, flexShrink: 0 }} />
                                </If>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                    </Scroll>
                  )}
                </If>
              </View>
            )}
          </If>
        </Popover>
      )}
    </If>
  );
}

export function Composer(props: {
  wb: Workbench;
  p: Palette;
  scheme: "light" | "dark";
  disabled?: boolean;
}) {
  const wb = props.wb;
  const p = props.p;
  const scheme = props.scheme;
  const prediction = signal("");
  const predictionScope = computed(() => `${wb.selectedProjectId()}:${wb.selectedSessionId()}:${wb.view()}`);
  const predictionForScope = signal(predictionScope());
  const predictionGeneration = useDraftGeneration({
    scope: () => `${wb.selectedProjectId()}:${wb.selectedSessionId()}:${wb.view()}`,
    current: () => wb.draft(),
    preference: () => wb.plugins.ai.pref(INPUT_PREDICTION),
    apply: (text) => {
      predictionForScope.set(predictionScope());
      prediction.set(text.trim().slice(0, 240));
    },
    fail: () => {},
  });
  const existingAssistant = wb.timeline().filter((message) => message.kind === "assistant").at(-1);
  const predictionTurn = signal(`${predictionScope()}:${existingAssistant?.id ?? ""}`);
  const visiblePrediction = computed(() => wb.plugins.ai.pref(INPUT_PREDICTION).enabled && !wb.chat.streaming() &&
    predictionForScope() === predictionScope() ? prediction() : "");
  effect(() => {
    const streaming = wb.chat.streaming();
    const scope = `${wb.selectedProjectId()}:${wb.selectedSessionId()}:${wb.view()}`;
    const messages = wb.timeline();
    const enabled = wb.plugins.ai.pref(INPUT_PREDICTION).enabled;
    const last = messages.filter((message) => message.kind === "assistant").at(-1);
    const turnKey = `${scope}:${last?.id ?? ""}`;
    if (!streaming && enabled && last?.kind === "assistant" && !last.errorMessage && ["stop", "end_turn"].includes(last.stopReason ?? "") && turnKey !== predictionTurn()) {
      predictionTurn.set(turnKey);
      const history = messages.filter((message) => message.kind === "user" || message.kind === "assistant").slice(-12).map((message) => ({
        role: message.kind,
        text: message.blocks?.filter((block) => block.type === "text").map((block) => block.text).join("\n") ?? message.text ?? "",
      })).filter((message) => message.text.trim());
      if (history.length >= 2) void predictionGeneration.run(() => wb.api.predictNextInput(JSON.stringify(history)));
    }
    if (streaming) prediction.set("");
  });
  const enhancement = useDraftGeneration({
    scope: () => wb.selectedProjectId() + ":" + wb.selectedSessionId() + ":" + wb.view(),
    current: () => wb.draft(),
    preference: () => wb.plugins.ai.pref(INPUT_ENHANCE),
    apply: (text) => wb.draft.set(text),
    fail: () => wb.showToast(tr("输入增强失败"), "danger"),
  });
  const enhance = () => void enhancement.run(text => wb.api.enhanceInput(text));
  const contentHeight = signal(22);
  const focused = signal(false);
  const feedback = typingFeedback(wb);
  const height = () => Math.min(168, Math.max(40, contentHeight() + SPACE.md + SPACE.xs));
  // 默认直接跟随原生光标位置；界面动效切到「极致」时启用原生 Spring 平滑滑行与拖影。
  const caretBox = signal<{ x: number; y: number; h: number } | null>(null);
  const hasSelection = signal(false);
  const composing = signal(false);
  const typing = signal(false);
  const caretVisible = computed(() => focused() && !props.disabled && !hasSelection() && !!caretBox());
  const caretIdle = computed(
    () => caretVisible() && !typing() && !composing(),
  );
  const caretAnimOpacity = createAnimatedValue(0);
  const caretMotion = smoothCaret(wb, caretVisible, { x: SPACE.lg, y: SPACE.md });

  let typingTimer: ReturnType<typeof setTimeout> | null = null;
  let blinkAnim: ReturnType<typeof Animated.loop> | null = null;

  const stopBlink = () => {
    if (blinkAnim) {
      blinkAnim.stop();
      blinkAnim = null;
    }
  };
  const markTyping = () => {
    typing.set(true);
    if (typingTimer) clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      typingTimer = null;
      typing.set(false);
    }, 540);
  };

  effect(() => {
    const visible = caretVisible();
    const idle = caretIdle();
    stopBlink();
    if (wb.plugins.level("typing") === "off") {
      caretAnimOpacity.set(visible ? 1 : 0);
      return;
    }
    if (!visible) {
      void caretAnimOpacity.timing(0, { duration: 120, easing: Easing.out(Easing.quad) });
      return;
    }
    if (!idle) {
      caretAnimOpacity.set(1);
      return;
    }
    caretAnimOpacity.set(1);
    blinkAnim = Animated.loop(
      Animated.keyframes(caretAnimOpacity, {
        keyframes: [
          { offset: 0, value: 1, easing: Easing.inOut(Easing.sin) },
          { offset: 0.45, value: 1, easing: Easing.inOut(Easing.sin) },
          { offset: 0.72, value: 0.12, easing: Easing.inOut(Easing.sin) },
          { offset: 1, value: 1 },
        ],
        duration: 1120,
      }),
      { iterations: -1 },
    );
    void blinkAnim.start();
    return () => stopBlink();
  });

  cleanup(() => {
    stopBlink();
    if (typingTimer) clearTimeout(typingTimer);
  });
  // 浏览历史只替换输入框展示，切换会话或退出浏览时原稿仍在。
  const recall = linkedSignal(() => {
    void wb.selectedProjectId();
    void wb.selectedSessionId();
    void wb.draft();
    return null as { entries: string[]; index: number; draftCaret: number } | null;
  });
  const inputText = () => {
    const current = recall();
    return current ? current.entries[current.index] : wb.draft();
  };
  const sessionTask = () => linkedSignal(() => {
    void wb.selectedProjectId();
    void wb.selectedSessionId();
    return null as object | null;
  });
  const reading = sessionTask();
  const savingPaste = sessionTask();
  let disposed = false;
  cleanup(() => { disposed = true; });
  const ready = () => !wb.switchingMode() && !savingPaste() && !reading() && (!!inputText().trim() || (!recall() && wb.images().length > 0));
  const running = () => wb.chat.streaming() || wb.chat.sending() || wb.chat.compacting();
  const canQueue = () => running() && !wb.chat.stopping() && !wb.chat.permission();
  const sendBlocked = () => running() || wb.chat.stopping() || wb.chat.permission() !== null;
  const queueModes: ("followUp" | "steer")[] = ["followUp", "steer"];
  const queueTitle = () => {
    if (wb.chat.stopping()) return tr("等待停止…");
    if (wb.queuePaused()) return tr("已暂停，不会自动发送");
    return tr("待发送消息");
  };
  const submit = () => {
    if (props.disabled || !ready() || (sendBlocked() && !canQueue())) return;
    const recalled = recall() ? inputText() : undefined;
    recall.set(null);
    void wb.send(recalled);
  };
  const active = () => running() || wb.chat.stopping();
  const preparing = () => wb.chat.preparing() && !active();
  const waitingStartToSend = () => wb.chat.preparing() && wb.chat.sending() && !wb.chat.stopping();
  const modelName = () => wb.chat.model()?.name ?? "";
  const project = wb.selectedProject;
  const computer = wb.chat.computer;
  const lastStep = () => computer()?.recent?.[0];
  const historyStep = linkedSignal(() => {
    void wb.chat.runtimeId();
    return null as string | null;
  });
  const docked = () => wb.drawerOpen() && wb.drawerTab() === "computer";
  const computerHistory = () => !computerActive(wb) && historyStep() === lastStep()?.id;
  const composerActions = computed(() => pluginActions(wb, "composer"));
  const toolbarWidth = signal<number>(LAYOUT.contentMax);
  const compact = () => toolbarWidth() < LAYOUT.actionMin * 2;
  const stackedQueue = () => !wb.usesAcp() && compact();
  const queueRowHeight = () => stackedQueue() ? CONTROL.md * 2 : CONTROL.md;
  const backend = () => wb.usesAcp() ? "ACP" : "pi";
  const activeAcpTool = () => {
    const toolId = wb.view() === "session" ? wb.selectedSession()?.acpToolId : wb.draftToolId();
    return wb.settings()?.acp.tools.find((tool) => tool.id === toolId) ?? null;
  };
  const acpTool = () => activeAcpTool()?.name ?? wb.selectedSession()?.provider ?? "ACP";
  const acpToolProvider = () => acpProvider(activeAcpTool()?.id ?? "", acpTool(), activeAcpTool()?.presetId);
  const acpExtras = computed(() => extraAcpConfigOptions(wb.chat.configOptions()));
  const hasThinking = computed(() => thinkingOptions(wb).length > 0);
  const placeholder = () => {
    if (props.disabled) return tr("该会话不可续聊，请在当前项目新建会话");
    if (!inputText().trim() && visiblePrediction() && !recall()) return visiblePrediction();
    if (wb.view() === "session") return tr('给 %{backend} 发指令…（/ 命令 · @ 引用文件 · Enter 发送）', { backend: backend() });
    return project() ? tr('在 %{project} 里给 %{backend} 发指令…（/ 命令 · @ 引用文件）', { project: project()?.name ?? '', backend: backend() })
      : tr('给 %{backend} 发指令…（/ 命令 · @ 引用文件）', { backend: backend() });
  };

  // ---------- `/` 命令与 `@` 文件引用建议 ----------
  let inputRef: InputRef | null = null;
  let pasteEnd: number | null = null;
  let selectionStart = wb.draft().length;
  const dragging = signal(false);
  const caret = signal(wb.draft().length);
  // Windows 输入框增高时，行首的 onCaretMove 可能仍指向上一行或返回无效坐标。
  const nativeCaret = computed(() => !hasSelection() && inputText()[caret() - 1] === "\n");
  const dismissed = linkedSignal(() => {
    void wb.draft();
    void caret();
    return false;
  });
  const activeIndex = linkedSignal(() => {
    void wb.draft();
    void caret();
    return 0;
  });
  const trigger = computed(() => recall() ? null : detectTrigger(wb.draft(), caret()));
  const projectReady = () => {
    const current = project();
    return !!current && (current.exists !== false || current.kind === "chat");
  };
  const slashItems = computed(() => {
    const current = trigger();
    if (!current || current.kind !== "slash" || props.disabled) return [];
    const query = current.query.trim().toLowerCase();
    const seen = new Set<string>();
    const modeCommands = wb.usesAcp() ? [] : [
      { name: "normal", description: tr("常规模式：直接处理请求"), source: "builtin" },
      { name: "plan", description: tr("计划模式：只读分析，批准计划后执行"), source: "builtin" },
    ];
    const all = [
      { name: "new", description: tr("新建会话，回到空白输入"), source: "builtin" },
      { name: "compact", description: tr("压缩当前会话上下文，可附带重点说明"), source: "builtin" },
      ...modeCommands,
      { name: "goal", description: tr("开启或管理目标模式（支持 pause / resume / restart / done / clear）"), source: "builtin" },
      ...wb.chat.commands().map((command) => ({
        name: command.name,
        description: command.description || "",
        source: command.source || "extension",
      })),
    ].filter((command) => {
      const key = command.name.toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const matched = query
      ? all.filter(
          (command) =>
            command.name.toLowerCase().includes(query) || command.description.toLowerCase().includes(query),
        )
      : all;
    matched.sort((a, b) => {
      const aBuiltin = a.source === "builtin";
      const bBuiltin = b.source === "builtin";
      if (aBuiltin !== bBuiltin) return aBuiltin ? -1 : 1;
      if (aBuiltin) {
        const order: Record<string, number> = { new: 0, compact: 1, normal: 2, plan: 3, goal: 4 };
        return (order[a.name] ?? 9) - (order[b.name] ?? 9);
      }
      const aPrefix = a.name.toLowerCase().startsWith(query) ? 0 : 1;
      const bPrefix = b.name.toLowerCase().startsWith(query) ? 0 : 1;
      return aPrefix - bPrefix || a.name.localeCompare(b.name);
    });
    return matched.slice(0, 6);
  });
  const slashOpen = computed(() => !props.disabled && trigger()?.kind === "slash");
  const fileOpen = computed(() => !props.disabled && trigger()?.kind === "file" && projectReady());
  const menuOpen = computed(() => !dismissed() && (slashOpen() || fileOpen()));
  // 查询一变就丢弃旧候选，不能在防抖窗口里用 Enter 选中上一次的结果。
  const fileResult = linkedSignal(() => {
    void trigger();
    void project();
    return null as { items: FileEntry[]; failed: boolean } | null;
  });
  const fileItems = () => fileResult()?.items ?? [];
  const fileLoading = () => fileOpen() && !fileResult();
  const entryCount = computed(() => (slashOpen() ? slashItems().length : fileOpen() ? fileItems().length : 0));
  const selectedIndex = computed(() => Math.min(activeIndex(), Math.max(0, entryCount() - 1)));
  const rows = computed<MenuRow[]>(() =>
    slashOpen()
      ? slashItems().map((command) => ({
          key: `slash:${command.name.toLowerCase()}`,
          kind: "slash" as const,
          name: command.name,
          path: "",
          label: `/${command.name}`,
          subText: command.description || tr("直接发送斜杠命令"),
          badge: slashSourceLabel(command),
        }))
      : fileItems().map((file) => ({
          key: `file:${file.path}`,
          kind: "file" as const,
          name: file.name,
          path: file.path,
          label: file.name,
          subText: file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : tr("项目根目录"),
          badge: tr("文件"),
        })),
  );

  // 文件引用：按当前 @ 片段做短延迟搜索，避免快速输入时频繁扫描项目。
  effect(() => {
    const current = trigger();
    const activeProject = project();
    if (!fileOpen() || current?.kind !== "file" || !activeProject || dismissed()) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { items } = await wb.api.fileSearch(activeProject.id, current.query, 6);
        if (!cancelled) fileResult.set({ items, failed: false });
      } catch {
        if (!cancelled) fileResult.set({ items: [], failed: true });
      }
    }, 80);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  const focusAt = (position: number) => {
    setTimeout(() => {
      inputRef?.focus?.();
      inputRef?.setSelection?.(position, position);
    }, 0);
  };

  const onFirstLine = computed(() => {
    const end = caret();
    if (!end) return true;
    if (inputText().lastIndexOf("\n", end - 1) >= 0) return false;
    // 自动折行没有换行符，按原生光标所在的行判断。
    return (caretBox()?.y ?? SPACE.md) < SPACE.md + INPUT_LINE_HEIGHT / 2;
  });

  function browse(direction: 1 | -1 | "draft") {
    const current = recall();
    if (!current && direction !== 1) return;
    const entries = current?.entries ?? wb.timeline()
      .filter((m) => m.kind === "user" && !!m.text?.trim())
      .map((m) => m.text!)
      .reverse();
    if (!entries.length) return;
    const index = direction === "draft" ? -1 : Math.min(entries.length - 1, (current?.index ?? -1) + direction);
    const draftCaret = current?.draftCaret ?? caret();
    recall.set(index < 0 ? null : { entries, index, draftCaret });
    // 多行历史停在首行，方便连续按方向键；返回草稿时还原原来的插入点。
    const position = index < 0 ? draftCaret : inputText().split("\n", 1)[0].length;
    caret.set(position);
    inputRef?.setSelection?.(position, position);
  }

  effect(() => {
    if (!focused() || props.disabled || composing() || menuOpen()) return;
    const options = { when: "always", overFocused: true } as const;
    const current = recall();
    const arrows = !hasSelection() && onFirstLine();
    const older = () => browse(1);
    const newer = () => browse(-1);
    const offs = [
      keymap.bind("alt+up", older, options),
      keymap.bind("alt+down", newer, options),
      arrows ? keymap.bind("up", older, options) : null,
      arrows && current ? keymap.bind("down", newer, options) : null,
      current ? keymap.bind("escape", () => browse("draft"), options) : null,
    ];
    return () => { for (const off of offs) off?.(); };
  });

  const applySlash = (name: string) => {
    if (name === "normal" || name === "plan" || name === "goal") {
      wb.draft.set("");
      dismissed.set(true);
      void wb.switchMode(name);
      focusAt(0);
      return;
    }
    const next = `/${name} `;
    wb.draft.set(next);
    caret.set(next.length);
    focusAt(next.length);
  };

  function insertFiles(paths: string[], replace?: Trigger) {
    if (props.disabled || !paths.length || !inputRef) return;
    const text = inputText();
    const start = replace?.start ?? selectionStart;
    const end = replace?.end ?? caret();
    inputRef.focus();
    if (replace) inputRef.setSelection(start, end);
    inputRef.insertText(referenceText(text, start, end, paths));
    dismissed.set(true);
  }

  function insertPaste(text: string) {
    if (!inputRef) return;
    pasteEnd = selectionStart + text.replace(/\r\n?/g, "\n").length;
    inputRef.insertText(text);
  }

  async function pasteText(text: string) {
    if (text.length < PASTE_FILE_MIN_CHARS) return insertPaste(text);
    if (savingPaste()) return wb.showToast(tr("正在保存粘贴内容，请稍后再试"));
    const pending = {};
    const draft = inputText();
    const start = selectionStart;
    const end = caret();
    savingPaste.set(pending);
    let name: string | undefined;
    try {
      name = await wb.api.savePaste(text);
    } catch {
      // 落盘失败时仍可按普通粘贴编辑原文。
    }
    if (disposed || savingPaste() !== pending) return;
    savingPaste.set(null);
    if (props.disabled || draft !== inputText() || start !== selectionStart || end !== caret()) {
      return wb.showToast(tr("输入位置已改变，请重新粘贴"));
    }
    if (!name) wb.showToast(tr("保存文件失败，已直接粘贴原文"));
    insertPaste(name ? referenceText(draft, start, end, [name]) : text);
  }

  function applyFile(path: string) {
    const current = trigger();
    if (current?.kind === "file") insertFiles([path], current);
  }

  async function attach(sources?: ImageSource[]) {
    if (props.disabled) return;
    if (reading()) return wb.showToast(tr("正在读取图片，请稍后再添加"));
    const request = wb.beginImageRead();
    const activeRead = () => !disposed && reading() === request;
    reading.set(request);
    recall.set(null);
    try {
      const files = sources ?? await pickImages();
      if (!files.length || !activeRead()) return;
      const next = await addImages(request.current, files);
      if (activeRead() && !props.disabled) request.apply(next);
    } catch (e) {
      if (activeRead()) wb.showToast(imageReadMessage(e, sources), "danger");
    } finally {
      if (activeRead()) reading.set(null);
    }
  }

  function insertLocalFiles(uris: string[], pasted: File[] = []) {
    if (props.disabled) return;
    const pictures = uris.filter((uri) => /^file:\/\/\/.*\.(png|jpe?g|webp)$/i.test(uri));
    // 截图工具的临时路径可能已失效。数量一致时用随事件交付的图片，避免重复添加或遗漏多选文件。
    if (pictures.length) void attach(pasted.length === pictures.length ? pasted : pictures);
    uris = uris.filter((uri) => !pictures.includes(uri));
    const root = project()?.path ?? "";
    const paths = uris.map((uri) => projectFilePath(root, uri)).filter((path): path is string => !!path);
    insertFiles([...new Set(paths)]);
    if (paths.length < uris.length) wb.showToast(tr("已跳过项目外或无法识别的路径，请选择当前项目中的文件"));
  }

  function drawerPath(value: unknown): string | null {
    if (props.disabled || !value || typeof value !== "object" || !("filePath" in value) ||
      !("projectId" in value) || !projectReady() || value.projectId !== project()?.id) return null;
    return typeof value.filePath === "string" && validFilePath(value.filePath) ? value.filePath : null;
  }

  const closeMenu = () => dismissed.set(true);
  const chooseEntry = (index: number) => {
    if (slashOpen()) {
      const command = slashItems()[index];
      if (command) applySlash(command.name);
      return;
    }
    if (fileOpen()) {
      const file = fileItems()[index];
      if (file) applyFile(file.path);
    }
  };

  // 菜单打开期间临时接管方向键 / Enter / Tab / Esc；关闭后立即释放，不影响输入框原有按键。
  effect(() => {
    if (!focused() || !menuOpen()) return;
    const count = entryCount();
    if (!count) {
      const options = { when: "always", overFocused: true } as const;
      const escape = keymap.bind("escape", closeMenu, options);
      const enter = fileOpen() ? keymap.bind("enter", () => {}, options) : null;
      return () => { escape?.(); enter?.(); };
    }
    const clamp = () => Math.min(activeIndex(), count - 1);
    const offs = [
      keymap.bind("down", () => activeIndex.set((clamp() + 1) % count), {
        when: "always",
        overFocused: true,
        repeat: true,
      }),
      keymap.bind("up", () => activeIndex.set((clamp() - 1 + count) % count), {
        when: "always",
        overFocused: true,
        repeat: true,
      }),
      keymap.bind("enter", () => chooseEntry(clamp()), { when: "always", overFocused: true }),
      keymap.bind("tab", () => chooseEntry(clamp()), { when: "always", overFocused: true }),
      keymap.bind("escape", () => closeMenu(), { when: "always", overFocused: true }),
    ];
    return () => {
      for (const off of offs) off?.();
    };
  });

  effect(() => {
    if (!focused() || menuOpen() || !visiblePrediction() || inputText().trim() || recall() || props.disabled) return;
    const accept = () => {
      const value = prediction();
      if (!value) return;
      wb.draft.set(value);
      prediction.set("");
      inputRef?.focus?.();
      inputRef?.setSelection(value.length, value.length);
    };
    const dismiss = () => prediction.set("");
    const opts = { when: "always", overFocused: true } as const;
    const offs = [keymap.bind("tab", accept, opts), keymap.bind("right", accept, opts), keymap.bind("escape", dismiss, opts)];
    return () => { for (const off of offs) off?.(); };
  });

  return (
    <View style={{ paddingHorizontal: LAYOUT.gutter, paddingTop: SPACE.xs, paddingBottom: SPACE.md }}>
      <View testID="composer-column" style={{ width: "100%", maxWidth: wb.plugins.active().layout.contentMax, alignSelf: "center", gap: GAP.related }}>
        <If when={!!wb.chat.error()}>
          {() => (
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: GAP.related,
                backgroundColor: p.dangerBg,
                borderWidth: 1,
                borderColor: "rgba(180,35,24,0.22)",
                borderRadius: 8,
                paddingHorizontal: SPACE.md,
                paddingVertical: SPACE.sm,
              }}
            >
              <Icon icon={CircleAlert} size={14} style={{ color: p.danger }} />
              <Text style={{ flex: 1, fontSize: 12, lineHeight: 18, color: p.danger }}>
                {wb.chat.error()}
              </Text>
              <IconButton
                p={p}
                icon={X}
                size={22}
                iconSize={12}
                tooltip={tr("关闭")}
                onPress={() => wb.chat.error.set("")}
              />
            </View>
          )}
        </If>

        <If when={wb.queued().length > 0}>
          {() => (
            <View style={{
              gap: GAP.tight,
              padding: SPACE.sm,
              borderRadius: RADIUS.panel,
              borderWidth: 1,
              borderColor: p.hairline,
              backgroundColor: p.canvasRaised,
            }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.xs }}>
                <Text style={{ flex: 1, fontSize: TYPE.caption, fontWeight: 600, color: p.slate }}>
                  {queueTitle()}
                </Text>
                <View style={{ minWidth: 22, height: 20, justifyContent: "center", alignItems: "center",
                  paddingHorizontal: SPACE.xs, borderRadius: RADIUS.pill, backgroundColor: p.ash }}>
                  <Text style={{ fontSize: TYPE.micro, fontWeight: 600, color: p.graphite }}>{wb.queued().length}</Text>
                </View>
                <If when={wb.queuePaused() && !props.disabled && wb.canResumeQueue()}>
                  {() => (
                    <View role="button" focusable accessible accessibilityLabel={tr("继续发送")} onPress={() => void wb.resumeQueue()}>
                      <Text style={{ fontSize: TYPE.caption, fontWeight: 500, color: p.brand }}>{tr('继续发送')}</Text>
                    </View>
                  )}
                </If>
              </View>
              <View style={{ height: 1, backgroundColor: p.hairline }} />
              <List each={wb.queued()} keyExtractor={(item) => String(item.id)} estimatedItemSize={queueRowHeight()}
                style={{ height: Math.min(wb.queued().length, stackedQueue() ? 2 : 3) * queueRowHeight() }}>
                {(item, index) => (
                  <View style={{ height: queueRowHeight(), flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.xs }}>
                    <View style={{ width: 20, height: 20, justifyContent: "center", alignItems: "center", borderRadius: RADIUS.xs,
                      backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairline }}>
                      <Text style={{ fontSize: TYPE.micro, color: p.graphite }}>{index() + 1}</Text>
                    </View>
                    <If when={item().editingText !== undefined}>
                      {() => (
                        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                          <Input testID={"queue-input-" + item().id} autoFocus multiline submitBehavior="submit"
                            value={item().editingText ?? ""} onChange={({ value }) => wb.editQueued(item().id, value)}
                            onSubmit={() => wb.saveQueued(item().id)}
                            style={{ flex: 1, height: CONTROL.sm, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs,
                              fontSize: TYPE.control, color: p.ink, backgroundColor: p.paper, borderRadius: RADIUS.control,
                              borderWidth: 1, borderColor: p.hairlineStrong }} />
                          <IconButton p={p} icon={Check} tooltip={tr("保存修改")} accessibilityLabel={tr('保存排队消息 %{number}', { number: index() + 1 })}
                            onPress={() => wb.saveQueued(item().id)} />
                          <IconButton p={p} icon={X} tooltip={tr("放弃修改")} accessibilityLabel={tr('放弃修改 %{number}', { number: index() + 1 })}
                            onPress={() => wb.editQueued(item().id, undefined)} />
                        </View>
                      )}
                    </If>
                    <If when={item().editingText === undefined}>
                      {() => (
                        <View style={{ flex: 1, height: stackedQueue() ? queueRowHeight() - SPACE.sm : CONTROL.md, flexDirection: stackedQueue() ? "column" : "row", alignItems: stackedQueue() ? "stretch" : "center", gap: GAP.tight }}>
                          <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.charcoal, numberOfLines: 1 }}>
                            {(item().images.length ? tr('%{count} 张图片', { count: item().images.length }) + (item().text.trim() ? " · " : "") : "") + item().text.trim().slice(0, 180)}
                          </Text>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                            <If when={!!item().submitting}>
                              <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr("提交中…")}</Text>
                            </If>
                            <If when={!wb.usesAcp() && !item().submitting}>
                              {() => (
                                <View style={{ flexDirection: "row", backgroundColor: p.ash, padding: SPACE.xs / 2, borderRadius: RADIUS.control }}>
                                  <Each of={queueModes} key={(mode) => mode}>
                                    {(mode) => {
                                      const active = () => (item().mode ?? "followUp") === mode();
                                      const label = () => tr(mode() === "steer" ? "下次调用" : "本轮结束");
                                      return (
                                        <View role="button" focusable accessible accessibilityLabel={label() + " " + (index() + 1)}
                                          tooltip={tip(p, tr(mode() === "steer" ? "在下次模型调用前插入，不停止当前回复" : "等当前回复结束后按顺序发送"))}
                                          onPress={() => wb.setQueueMode(item().id, mode())}
                                          style={{ height: CONTROL.sm - SPACE.xs, justifyContent: "center", paddingHorizontal: SPACE.sm,
                                            borderRadius: RADIUS.xs, backgroundColor: active() ? p.paper : "transparent" }}>
                                          <Text style={{ fontSize: TYPE.caption, fontWeight: active() ? 600 : 400,
                                            color: active() ? p.ink : p.graphite }}>{label()}</Text>
                                        </View>
                                      );
                                    }}
                                  </Each>
                                </View>
                              )}
                            </If>
                            <If when={!props.disabled && wb.canInterruptQueue()}>
                              {() => (
                                <View role="button" focusable accessible accessibilityLabel={tr("打断并发送") + " " + (index() + 1)}
                                  tooltip={tip(p, tr("停止当前回复后优先发送这条消息"))}
                                  onPress={() => void wb.interruptQueued(item().id)} hoverStyle={{ backgroundColor: p.brandSoft }}
                                  style={{ height: CONTROL.sm, justifyContent: "center", paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }}>
                                  <Text style={{ fontSize: TYPE.caption, fontWeight: 500, color: p.brand }}>{tr("打断并发送")}</Text>
                                </View>
                              )}
                            </If>
                            <IconButton p={p} icon={Pencil} tooltip={tr("编辑消息")} disabled={!!item().submitting}
                              accessibilityLabel={tr('编辑排队消息 %{number}', { number: index() + 1 })} onPress={() => wb.editQueued(item().id, item().text)} />
                            <IconButton p={p} icon={X} tooltip={tr("撤回消息")} disabled={!!item().submitting}
                              accessibilityLabel={tr('取消排队 %{number}', { number: index() + 1 })} onPress={() => wb.cancelQueued(item().id)} />
                          </View>
                        </View>
                      )}
                    </If>
                  </View>
                )}
              </List>
            </View>
          )}
        </If>
        <If when={!!recall()}>
          {() => <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr('输入历史 · 首行 ↑ / ↓ 浏览 · Esc 返回草稿')}</Text>}
        </If>

        {/* 目标模式进度与控制条 */}
        <GoalBanner wb={wb} p={p} scheme={scheme} disabled={props.disabled} />
        <If when={!props.disabled && !docked() && (computerActive(wb) || computerHistory())}>
          {() => <ComputerPanel wb={wb} p={p} history={computerHistory} close={() => historyStep.set(null)} />}
        </If>

        {/* 输入卡片：统一表面，菜单以浮层形式从上方展开，避免输入区跳动 */}
        <View style={{ position: "relative" }}>
        <View
          testID="composer-card"
          canDrop={(value) => !!drawerPath(value)}
          onDragEnter={() => dragging.set(true)}
          onDragLeave={() => dragging.set(false)}
          onDrop={({ value }) => {
            dragging.set(false);
            const path = drawerPath(value);
            if (path) insertFiles([path]);
          }}
          onFileDragEnter={() => dragging.set(!props.disabled)}
          onFileDragLeave={() => dragging.set(false)}
          onFileDrop={({ uris, files, links }) => {
            dragging.set(false);
            if (props.disabled) return;
            if (uris.length) insertLocalFiles(uris);
            else if (links.length) inputRef?.insertText(links.join(" "));
            else if (files.some((entry) => !entry.file)) wb.showToast(tr("图片过大，未添加"));
            else if (files.length) void attach(files.map((entry) => entry.file!));
          }}
          style={{
            backgroundColor: p.paper,
            borderWidth: 1,
            borderColor: dragging() ? p.brand : focused() ? p.hairlineBold : p.hairlineStrong,
            borderRadius: RADIUS.composer,
            borderCurve: "continuous",
            boxShadow: focused()
              ? p.shadowComposerLift
              : ready() || wb.chat.streaming()
                ? p.shadowComposerLift
                : p.shadowComposer,
            opacity: props.disabled ? 0.6 : 1,
            transitionProperty: "border-color, box-shadow, background-color",
            transitionDuration: wb.plugins.level("typing") === "off" ? 0 : 180,
            transitionTimingFunction: "ease-out",
          }}
        >
          <View testID="composer-typing-feedback" style={{ position: "absolute", top: -1, left: -1, right: -1, bottom: -1,
            borderRadius: RADIUS.composer, borderCurve: "continuous", borderWidth: 1, borderColor: p.brand,
            pointerEvents: "none", opacity: feedback.opacity }} />
          <If when={menuOpen()}>
            {() => (
              <View
                testID="composer-suggestions"
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: "100%",
                  marginBottom: SPACE.sm,
                  zIndex: 30,
                  backgroundColor: p.paper,
                  borderWidth: 1,
                  borderColor: p.hairlineStrong,
                  borderRadius: RADIUS.panel,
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
                    backgroundColor: p.canvasRaised,
                  }}
                >
                  <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: 600, color: p.slate, flexShrink: 0 }}>
                    {tr(slashOpen() ? "斜杠命令" : "引用文件")}
                  </Text>
                  <If when={!slashOpen() && !!project()}>
                    {() => (
                      <Text tooltip={tip(p, project()?.name ?? "")} style={{ flexShrink: 1, minWidth: 0, fontSize: TYPE.micro, lineHeight: 16, color: p.graphite, numberOfLines: 1 }}>
                        · {project()?.name}
                      </Text>
                    )}
                  </If>
                  <View style={{ flex: 1 }} />
                  <Text style={{ fontSize: TYPE.micro, lineHeight: 16, color: p.graphite, numberOfLines: 1 }}>
                    {!slashOpen() && fileLoading() && entryCount() === 0
                      ? tr("正在搜索…")
                      : !entryCount() ? tr("Esc 关闭") : tr('%{count} 项 · ↑↓ 选择 · Enter 确认 · Esc 关闭', { count: entryCount() })}
                  </Text>
                </View>

                <If when={entryCount() === 0}>
                  {() => (
                    <View style={{ paddingVertical: SPACE.lg, paddingHorizontal: SPACE.md, alignItems: "center" }}>
                      <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.graphite }}>
                        {tr(slashOpen()
                          ? "没有匹配的命令，直接发送会作为普通消息"
                          : fileLoading()
                            ? "正在搜索项目文件…"
                            : fileResult()?.failed ? "文件搜索失败，请重新输入关键词" : "没有匹配的文件")}
                      </Text>
                    </View>
                  )}
                </If>

                <If when={entryCount() > 0}>
                  {() => (
                    <View style={{ padding: SPACE.xs }}>
                      <Each of={rows()} key={(row) => row.key}>
                        {(getRow) => {
                          const row = getRow();
                          const index = rows().findIndex((item) => item.key === row.key);
                          const isActive = () => selectedIndex() === index;
                          return (
                            <View
                              role="button"
                              accessible
                              tooltip={tip(p, row.kind === "file" ? row.path : `${row.label} · ${row.subText}`)}
                              accessibilityLabel={
                                row.kind === "slash" ? tr('使用命令 %{name}', { name: row.name }) : tr('引用文件 %{path}', { path: row.path })
                              }
                              onPress={() => {
                                if (row.kind === "slash") applySlash(row.name);
                                else applyFile(row.path);
                              }}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: GAP.related,
                                paddingHorizontal: SPACE.sm,
                                paddingVertical: SPACE.sm,
                                borderRadius: RADIUS.control,
                                backgroundColor: isActive() ? p.brandSoft : "transparent",
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ backgroundColor: isActive() ? p.brandSoft : p.ashHover }}
                              activeStyle={{ backgroundColor: p.ashActive }}
                            >
                              <If
                                when={row.kind === "slash"}
                                else={
                                  <FileIcon
                                    path={row.path}
                                    p={p}
                                    size={15}
                                    fallbackColor={isActive() ? p.brand : p.graphite}
                                  />
                                }
                              >
                                {() => (
                                  <Icon
                                    icon={Terminal}
                                    size={15}
                                    style={{ color: isActive() ? p.brand : p.graphite, flexShrink: 0 }}
                                  />
                                )}
                              </If>
                              <View style={{ flex: 1, minWidth: 0 }}>
                                <Text
                                  style={{
                                    fontSize: TYPE.control,
                                    lineHeight: 18,
                                    fontWeight: isActive() ? 600 : 500,
                                    color: isActive() ? p.inkStrong : p.charcoal,
                                    fontFamily: row.kind === "slash" ? FONT_MONO : FONT_SANS,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {row.label}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: TYPE.caption,
                                    lineHeight: 16,
                                    color: p.graphite,
                                    fontFamily: row.kind === "file" ? FONT_MONO : FONT_SANS,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {row.subText}
                                </Text>
                              </View>
                              <Text
                                style={{
                                  fontSize: TYPE.micro,
                                  lineHeight: 14,
                                  color: isActive() ? p.brand : p.graphite,
                                  flexShrink: 0,
                                }}
                              >
                                {row.badge}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  )}
                </If>
              </View>
            )}
          </If>

          <If when={!recall() && wb.images().length > 0}>
            {() => (
              <View style={{ paddingHorizontal: SPACE.lg, paddingTop: SPACE.lg, gap: GAP.related }}>
                <ChatImages wb={wb} images={wb.images()} p={p} remove={(i) => {
                  if (!reading()) wb.setImages(wb.images().filter((_, index) => index !== i));
                }} />
                <If when={!!wb.imageError()}>
                  <Text style={{ color: p.danger, fontSize: 12 }}>{wb.imageError()}</Text>
                </If>
              </View>
            )}
          </If>
          <If when={!!reading()}>
            <Text style={{ paddingLeft: SPACE.lg, paddingTop: SPACE.sm, color: p.graphite, fontSize: 12 }}>{tr('正在读取图片…')}</Text>
          </If>
          <View style={{ position: "relative", overflow: "hidden" }}>
            <Input
              ref={(ref) => {
                inputRef = ref;
              }}
              testID="composer-input"
              multiline
              autoFocus
              caret={nativeCaret()}
              readonly={!!props.disabled}
              submitBehavior="submit"
              value={inputText()}
              onFocus={() => {
                focused.set(true);
                markTyping();
              }}
              onBlur={() => {
                focused.set(false);
                caretMotion.reset();
              }}
              onChange={({ value }) => {
                recall.set(null);
                wb.draft.set(value);
                if (!props.disabled && !composing()) feedback.pulse();
                markTyping();
                if (!props.disabled && value.trim().length > 0) {
                  wb.warmupEngine();
                }
              }}
              onCompositionChange={({ composing: active }) => {
                composing.set(active);
                if (active) markTyping();
              }}
              pasteBehavior="report"
              pasteMaxSize={IMAGE_LIMIT}
              onPaste={({ text, uris, files, tooLarge }) => {
                if (props.disabled) return;
                if (uris.length) return insertLocalFiles(uris, tooLarge.length ? [] : files);
                if (text) void pasteText(text);
                if (tooLarge.length) wb.showToast(tr("单张图片不能超过 4 MiB，本次图片未添加"));
                else if (files.length) void attach(files);
              }}
              onSelectionChange={({ start, end }) => {
                const endOfPaste = pasteEnd;
                pasteEnd = null;
                if (start === end && end === endOfPaste && height() > 40) {
                  // Windows 按扩高前的单行视口滚动；布局完成后重新定位，原地 setSelection 不会刷新滚动。
                  inputRef?.setSelection(0);
                  inputRef?.setSelection(end);
                }
                selectionStart = start;
                caret.set(end);
                hasSelection.set(start !== end);
              }}
              onCaretMove={({ bounds }) => {
                if (nativeCaret()) {
                  caretMotion.reset();
                  return;
                }
                const { x, y } = bounds.origin;
                const h = bounds.size.height;
                if (
                  !Number.isFinite(x) ||
                  !Number.isFinite(y) ||
                  !Number.isFinite(h) ||
                  x < 0 ||
                  y < 0 ||
                  h < 6 ||
                  y > height() + 8
                ) {
                  return;
                }
                markTyping();
                caretBox.set({ x, y, h });
                caretMotion.move(x, y, h);
              }}
              onSubmit={submit}
              onContentSizeChange={({ size }) => {
                // 多行时为原生行框的取整留余量，避免恰好容纳的首行被滚出视口。
                const next = Math.round(size.height) + (size.height > INPUT_LINE_HEIGHT ? SPACE.xs : 0);
                if (next !== contentHeight()) contentHeight.set(next);
              }}
              placeholder={placeholder()}
              style={{
                height: height(),
                maxHeight: 168,
                paddingHorizontal: SPACE.lg,
                paddingTop: SPACE.md,
                paddingBottom: SPACE.xs,
                backgroundColor: "transparent",
                color: p.charcoal,
                fontSize: TYPE.body,
                lineHeight: INPUT_LINE_HEIGHT,
                fontFamily: FONT_SANS,
                placeholderColor: p.graphite,
                caretColor: p.brand,
              }}
            />
            <If when={caretMotion.active()}>
              <View
                testID="composer-caret-trail"
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  left: -2,
                  top: 0,
                  width: 6,
                  height: 20,
                  borderRadius: 3,
                  backgroundColor: p.brand,
                  opacity: nativeCaret() ? 0 : caretMotion.trailOpacity,
                  transform: caretMotion.trailTransform,
                }}
              />
            </If>
            <If
              when={caretMotion.active()}
              else={
                <View
                  testID="composer-caret"
                  style={{
                    pointerEvents: "none",
                    position: "absolute",
                    left: caretBox()?.x ?? SPACE.lg,
                    top: (caretBox()?.y ?? SPACE.md) + 1,
                    width: 2,
                    height: Math.max(1, (caretBox()?.h ?? INPUT_LINE_HEIGHT) - 2),
                    borderRadius: 1,
                    backgroundColor: p.brand,
                    opacity: nativeCaret() ? 0 : caretAnimOpacity,
                  }}
                />
              }
            >
              <View
                testID="composer-caret"
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: 2,
                  height: 20,
                  borderRadius: 1,
                  backgroundColor: p.brand,
                  opacity: nativeCaret() ? 0 : caretAnimOpacity,
                  transform: caretMotion.caretTransform,
                }}
              />
            </If>
          </View>

          <View
            onLayout={({ bounds }) => toolbarWidth.set(Math.floor(bounds.size.width))}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: compact() ? GAP.related : GAP.group,
              paddingHorizontal: compact() ? SPACE.sm : SPACE.md,
              paddingBottom: SPACE.sm,
              paddingTop: SPACE.xs,
            }}
          >
            <If when={wb.canChooseBackend() || !wb.usesAcp() || composerActions().length > 0}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: compact() ? GAP.tight : GAP.related }}>
                <If when={wb.canChooseBackend()}>
                  {() => <BackendPicker wb={wb} p={p} />}
                </If>
                <If when={!wb.usesAcp()}>
                  <IconButton p={p} icon={ImagePlus} size={CONTROL.sm} iconSize={15} accessibilityLabel={tr("添加图片")}
                    tooltip={tr("添加图片（也可粘贴或拖入）")} onPress={() => void attach()} />
                </If>
                <If when={composerActions().length > 0}>
                  {() => <PluginActions wb={wb} p={p} location="composer" actions={composerActions} align="start" />}
                </If>
              </View>
            </If>
            <If
              when={wb.usesAcp()}
              else={
                <View style={{ flexDirection: "row", alignItems: "center", gap: compact() ? GAP.tight : GAP.related, minWidth: 0, flexShrink: 1 }}>
                  <ModelDropdown wb={wb} p={p} displayName={() => modelName() || wb.selectedSession()?.model || ""} />
                  <ThinkingDropdown wb={wb} p={p} />
                </View>
              }
            >
              {() => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: compact() ? GAP.tight : GAP.related, minWidth: 0, flexShrink: 1 }}>
                  <ModelDropdown
                    wb={wb}
                    p={p}
                    displayName={() => modelName() || wb.selectedSession()?.model || tr("默认模型")}
                    fallbackProvider={acpToolProvider}
                  />
                  <If when={hasThinking()}>
                    <ThinkingDropdown wb={wb} p={p} />
                  </If>
                  <If when={acpExtras().length > 0}>
                    {() => (
                      <If
                        when={!compact() && acpExtras()[0]?.type === "select" && !acpExtras()[0]?.lockedReason}
                        else={
                          <AcpPresetsDropdown
                            wb={wb}
                            p={p}
                            options={acpExtras}
                            label={() =>
                              acpExtras().length === 1 ? acpExtras()[0].name : tr('预设 · %{count}', { count: acpExtras().length })
                            }
                          />
                        }
                      >
                        {() => (
                          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 0 }}>
                            <AcpConfigOptionDropdown wb={wb} p={p} option={() => acpExtras()[0]} />
                            <If when={acpExtras().length > 1}>
                              <AcpPresetsDropdown
                                wb={wb}
                                p={p}
                                options={() => acpExtras().slice(1)}
                                label={() => tr('预设 · %{count}', { count: acpExtras().length - 1 })}
                              />
                            </If>
                          </View>
                        )}
                      </If>
                    )}
                  </If>
                  <If when={wb.chat.preparing() && wb.chat.models().length === 0 && wb.chat.configOptions().length === 0}>
                    <Spinner p={p} color={p.graphite} size={TYPE.micro} />
                  </If>
                </View>
              )}
            </If>

            <View style={{ flex: 1, minWidth: 0 }} />
            <If when={wb.plugins.ai.pref(INPUT_ENHANCE).enabled && !wb.usesAcp() && !recall() && !!wb.draft().trim()}>
              <IconButton p={p} icon={Sparkles} tooltip={tr("增强输入内容")} accessibilityLabel={tr("增强输入内容")}
                disabled={props.disabled || enhancement.busy()}
                onPress={enhance} />
            </If>

            {/* 发送 / 停止 */}
            <If
              when={active()}
              else={
                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 0 }}>
                  <If when={preparing()}>
                    {() => (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                        <Spinner p={p} size={12} color={p.graphite} />
                        <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite }}>{tr('启动中…')}</Text>
                      </View>
                    )}
                  </If>
                  <View
                    role="button"
                    accessible
                    focusable={ready() && !props.disabled}
                    focusVisibleStyle={{ borderColor: p.ink }}
                    accessibilityLabel={tr(ready() ? "发送消息" : "输入消息后可发送")}
                    tooltip={tip(p, tr(preparing() ? "发送（Enter · 启动完成后自动发出）" : "发送（Enter）"))}
                    onPress={submit}
                    style={{
                      width: CONTROL.sm,
                      height: CONTROL.sm,
                      borderRadius: RADIUS.control,
                      borderWidth: 1,
                      borderColor: "transparent",
                      borderCurve: "continuous",
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: ready() && !props.disabled ? p.brand : p.ash,
                      transform: "scale(1)",
                      ...SPRING_SOFT,
                    }}
                    hoverStyle={{
                      backgroundColor: ready() && !props.disabled ? p.brandHover : p.ashHover,
                      transform: ready() && !props.disabled ? "scale(1.03)" : "scale(1)",
                    }}
                    activeStyle={{
                      backgroundColor: ready() && !props.disabled ? p.brandHover : p.ashActive,
                      transform: "scale(0.96)",
                    }}
                  >
                    <Icon
                      icon={ArrowUp}
                      size={15}
                      style={{ color: ready() && !props.disabled ? p.onBrand : p.mist }}
                    />
                  </View>
                </View>
              }
            >
              {() => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 0 }}>
                  <If when={waitingStartToSend()}>
                    {() => (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                        <Spinner p={p} size={12} color={p.graphite} pendingSend />
                        <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite }}>{tr('等待启动…')}</Text>
                      </View>
                    )}
                  </If>
                  <If when={canQueue() && !props.disabled && ready()}>
                    {() => (
                      <View role="button" accessible focusable accessibilityLabel={tr("加入队列")} tooltip={tip(p, tr("加入队列（Enter）"))}
                        onPress={submit} style={{ height: CONTROL.sm, justifyContent: "center", paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }}
                        hoverStyle={{ backgroundColor: p.ashHover }} focusVisibleStyle={{ backgroundColor: p.brandSoft }}>
                        <Text style={{ fontSize: TYPE.caption, color: p.brand }}>{tr('排队')}</Text>
                      </View>
                    )}
                  </If>
                  <View
                    role="button"
                    accessible
                    focusable
                    focusVisibleStyle={{ borderColor: p.brand }}
                    accessibilityLabel={tr(wb.chat.compacting() ? "取消压缩" : waitingStartToSend() ? "取消发送" : "停止生成")}
                    tooltip={tip(p, tr(wb.chat.compacting() ? "取消压缩" : waitingStartToSend() ? "取消待发送消息" : "停止生成"))}
                    onPress={() => void wb.stop()}
                    style={{
                      width: CONTROL.sm,
                      height: CONTROL.sm,
                      borderRadius: RADIUS.control,
                      borderWidth: 1,
                      borderColor: "transparent",
                      borderCurve: "continuous",
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: wb.chat.stopping() ? p.ash : p.ink,
                      opacity: wb.chat.stopping() ? 0.65 : 1,
                      ...SPRING_SOFT,
                    }}
                    hoverStyle={{ backgroundColor: wb.chat.stopping() ? p.ash : p.slate }}
                    activeStyle={{ backgroundColor: p.charcoal }}
                  >
                    <If
                      when={wb.chat.stopping()}
                      else={
                        <Icon icon={Square} size={12} style={{ color: onAccent(p, scheme) }} />
                      }
                    >
                      {() => <Spinner p={p} color={p.slate} size={12} />}
                    </If>
                  </View>
                </View>
              )}
            </If>
          </View>
        </View>
        </View>

        {/* 输入框底部上下文条：Git 分支（快捷切换）、项目目录与会话用量 */}
        <View
          testID="composer-context-bar"
          style={{
            backgroundColor: wb.plugins.backgroundSrc() && wb.plugins.active().transparency < 90 ? p.canvas : "transparent",
            borderRadius: RADIUS.control,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: GAP.related,
            paddingHorizontal: SPACE.xs,
            minHeight: 24,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.related }}>
            <ComposerGitBranch wb={wb} p={p} />
            <If when={!!wb.git.status()?.isRepo && !!project() && !compact()}>
              <View style={{ width: 1, height: 11, backgroundColor: p.hairlineStrong, flexShrink: 0 }} />
            </If>
            <If when={!!project() && (!wb.git.status()?.isRepo || !compact())}>
              {() => (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.tight,
                    paddingHorizontal: SPACE.xs,
                    height: 24,
                    borderRadius: 6,
                    borderCurve: "continuous",
                    maxWidth: 180,
                    minWidth: 0,
                    flexShrink: 1,
                  }}
                  tooltip={tip(p, project()?.path ?? "")}
                >
                  <Icon icon={Folder} size={11} style={{ color: p.mist, flexShrink: 0 }} />
                  <Text
                    style={{
                      fontSize: TYPE.micro,
                      lineHeight: 15,
                      color: p.graphite,
                      fontFamily: FONT_MONO,
                      numberOfLines: 1,
                      flexShrink: 1,
                    }}
                  >
                    {tailPath(project()?.path ?? "", 1)}
                  </Text>
                </View>
              )}
            </If>
          </View>

          <If when={!props.disabled && !docked() && !computerActive(wb) && !!lastStep() && !computerHistory()}>
            {() => (
              <View role="button" focusable accessible accessibilityLabel={tr("查看电脑操作记录")}
                tooltip={tip(p, tr("查看本轮电脑操作记录"))} onPress={() => historyStep.set(lastStep()?.id ?? null)}
                style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, height: CONTROL.sm,
                  paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control, ...EASE_OUT }}
                hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}>
                <Icon icon={Monitor} size={12} style={{ color: p.graphite }} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.micro, color: computerOutcomeColor(lastStep()?.outcome, p) }}>
                  {tr(lastStep()?.outcome ?? "")}
                </Text>
              </View>
            )}
          </If>

          <ComposerUsage wb={wb} p={p} compact={toolbarWidth() < LAYOUT.actionMin + CONTROL.lg * 5} disabled={props.disabled} />
        </View>
      </View>
    </View>
  );
}
