import type { ChatRetryState, HistoryTurn, MessageBlock, TextBlock, ThinkingBlock, ToolBlock } from "./api";
import { tr } from "./i18n";
import { parseFileLinkTarget } from "./fileLinks";
import { GAP, LAYOUT, SPACE } from "./spacing";
import type { UiMessage } from "./workbench";

export type ToolCategory =
  | "command"
  | "read"
  | "write"
  | "edit"
  | "search"
  | "find"
  | "web"
  | "todo"
  | "agent"
  | "code"
  | "other";

export interface ToolCategoryInfo {
  category: ToolCategory;
  label: string;
  countNoun: string;
  activeLabel: string;
}

export const TODO_TOOL = /^(?:todo(?:s|_?write|_?read)?|update_plan|write_todos|checklist|plan|task(?:create|update|get|list))$/i;
export const AGENT_TOOL = /^(?:agent|task|subagent|spawn_agent|acp_delegate)$/i;

export function classifyTool(name: string): ToolCategoryInfo {
  const n = (name || "tool").toLowerCase();
  if (TODO_TOOL.test(n) || ["todo", "plan", "checklist"].some((k) => n.includes(k))) {
    return { category: "todo", label: tr("任务清单"), countNoun: tr("次更新"), activeLabel: tr("正在更新任务清单") };
  }
  if (["bash", "shell", "exec", "run", "terminal", "execute_command"].some((k) => n.includes(k))) {
    return { category: "command", label: tr("运行命令"), countNoun: tr("条命令"), activeLabel: tr("正在运行命令") };
  }
  if (["read", "cat", "view_file", "open_file"].some((k) => n.includes(k))) {
    return { category: "read", label: tr("读取文件"), countNoun: tr("个文件"), activeLabel: tr("正在读取文件") };
  }
  if (["write", "create_file"].some((k) => n.includes(k))) {
    return { category: "write", label: tr("写入文件"), countNoun: tr("个文件"), activeLabel: tr("正在写入文件") };
  }
  if (["edit", "replace", "patch", "apply_patch", "modify"].some((k) => n.includes(k))) {
    return { category: "edit", label: tr("编辑文件"), countNoun: tr("个文件"), activeLabel: tr("正在编辑文件") };
  }
  if (["grep", "rg", "search", "find_text"].some((k) => n.includes(k))) {
    return { category: "search", label: tr("搜索内容"), countNoun: tr("次搜索"), activeLabel: tr("正在搜索内容") };
  }
  if (["glob", "find", "ls", "list_dir", "list_files"].some((k) => n.includes(k))) {
    return { category: "find", label: tr("查找文件"), countNoun: tr("次查找"), activeLabel: tr("正在查找文件") };
  }
  if (["web", "fetch", "browse", "http", "url"].some((k) => n.includes(k))) {
    return { category: "web", label: tr("访问网络"), countNoun: tr("次访问"), activeLabel: tr("正在访问网络") };
  }
  if (AGENT_TOOL.test(n) || n.includes("agent") || n.includes("task")) {
    return { category: "agent", label: tr("子代理"), countNoun: tr("次委派"), activeLabel: tr("正在运行子代理") };
  }
  if (["code", "skill"].some((k) => n.includes(k))) {
    return { category: "code", label: name || tr("工具"), countNoun: tr("次调用"), activeLabel: tr("正在调用 %{name}", { name: name || tr("工具") }) };
  }
  return { category: "other", label: name || tr("工具"), countNoun: tr("次调用"), activeLabel: tr("正在调用 %{name}", { name: name || tr("工具") }) };
}

export type ProcessStep =
  | {
      kind: "thinking";
      key: string;
      messageId: string;
      blockIndex: number;
      block: ThinkingBlock;
    }
  | {
      kind: "tool";
      key: string;
      messageId: string;
      blockIndex: number;
      block: ToolBlock;
    };

export interface ProcessGroupSegment {
  kind: "process-group";
  key: string;
  steps: ProcessStep[];
  thinkingCount: number;
  toolCount: number;
  failedCount: number;
  totalDurationMs: number;
  runningTool: ToolBlock | null;
  isPureThinking: boolean;
  summary: string;
  live: boolean;
}

export interface TextSegment {
  kind: "text";
  key: string;
  messageId: string;
  blockIndex: number;
  block: TextBlock;
  live: boolean;
}

export type AssistantTurnSegment = ProcessGroupSegment | TextSegment;

export interface UserTimelineEntry {
  kind: "user";
  id: string;
  renderKey: string;
  message: UiMessage;
  messageIndex: number;
  turnIndex: number;
}

export interface NoticeTimelineEntry {
  kind: "notice";
  id: string;
  renderKey: string;
  message: UiMessage;
  messageIndex: number;
}

export interface AssistantTurnEntry {
  kind: "assistant-turn";
  id: string;
  renderKey: string;
  messages: UiMessage[];
  firstIndex: number;
  lastIndex: number;
  segments: AssistantTurnSegment[];
  streaming: boolean;
  hasVisibleBlocks: boolean;
  errorMessage: string | null;
  stopReason: string | null;
  timestamp?: number;
}

export type TimelineEntry = UserTimelineEntry | NoticeTimelineEntry | AssistantTurnEntry;

export interface TurnAnchor {
  /** 尚未加载正文时，用绝对消息索引定位。 */
  offset?: number;
  /** 0-based 轮次索引 */
  index: number;
  /** 对应用户消息 id（用于定位与高亮） */
  id: string;
  renderKey: string;
  /** 单行摘要 */
  preview: string;
  timestamp?: number;
  streaming: boolean;
  hasError: boolean;
}

function summarizeProcessGroup(
  steps: ProcessStep[],
  thinkingCount: number,
  toolCount: number,
  runningTool: ToolBlock | null,
  live: boolean,
): string {
  if (toolCount === 0) {
    if (live) return tr("正在思考");
    return thinkingCount > 1 ? tr("思考过程 · %{count} 步", { count: thinkingCount }) : tr("思考过程");
  }

  const parts: string[] = [];
  if (thinkingCount > 0) parts.push(tr("思考 %{count} 步", { count: thinkingCount }));

  const order: ToolCategory[] = [];
  const counts = new Map<ToolCategory, { label: string; count: number }>();
  for (const step of steps) {
    if (step.kind !== "tool") continue;
    const info = classifyTool(step.block.name);
    const groupKey: ToolCategory = info.category === "code" ? "other" : info.category;
    const existing = counts.get(groupKey);
    if (existing) {
      existing.count += 1;
    } else {
      order.push(groupKey);
      counts.set(groupKey, {
        label: groupKey === "other" ? tr("调用工具") : info.label,
        count: 1,
      });
    }
  }

  for (const cat of order.slice(0, 3)) {
    const item = counts.get(cat)!;
    parts.push(`${item.label} ${item.count}`);
  }
  if (order.length > 3) {
    let rest = 0;
    for (const cat of order.slice(3)) rest += counts.get(cat)!.count;
    if (rest > 0) parts.push(tr("其余 %{count} 项", { count: rest }));
  }

  if (runningTool) {
    const active = classifyTool(runningTool.name).activeLabel;
    const target = (runningTool.summary ?? "").trim();
    const liveHint = target && target !== runningTool.name ? `${active} · ${target}` : `${active}…`;
    return parts.length > 0 ? `${parts.join(" · ")} · ${liveHint}` : liveHint;
  }

  if (live) {
    return parts.length > 0 ? tr("%{summary} · 思考中…", { summary: parts.join(" · ") }) : tr("正在思考");
  }

  return parts.join(" · ");
}

function buildAssistantTurn(
  messages: UiMessage[],
  firstIndex: number,
  lastIndex: number,
  activeTail: boolean,
  previous?: AssistantTurnEntry,
): AssistantTurnEntry {
  const first = messages[0];
  const last = messages[messages.length - 1];
  const streaming = messages.some((m) => !!m.streaming);
  const groupActive = streaming || activeTail;
  const renderKey = first.renderKey ?? first.id;

  const flat: Array<{ messageId: string; blockIndex: number; block: MessageBlock; messageStreaming: boolean }> = [];
  for (const msg of messages) {
    const blocks = msg.blocks ?? [];
    for (let bi = 0; bi < blocks.length; bi += 1) {
      flat.push({ messageId: msg.id, blockIndex: bi, block: blocks[bi], messageStreaming: !!msg.streaming });
    }
  }

  const segments: AssistantTurnSegment[] = [];
  let pendingSteps: ProcessStep[] = [];
  let groupSeq = 0;

  const flushGroup = (isTail: boolean) => {
    if (pendingSteps.length === 0) return;
    const steps = pendingSteps;
    pendingSteps = [];
    let thinkingCount = 0;
    let toolCount = 0;
    let failedCount = 0;
    let totalDurationMs = 0;
    let runningTool: ToolBlock | null = null;

    for (const step of steps) {
      if (step.kind === "thinking") {
        thinkingCount += 1;
      } else {
        toolCount += 1;
        if (step.block.isError) failedCount += 1;
        if (typeof step.block.durationMs === "number" && step.block.durationMs > 0) {
          totalDurationMs += step.block.durationMs;
        }
        if (step.block.done === false) {
          runningTool = step.block;
        }
      }
    }

    const live = (groupActive && isTail) || runningTool !== null;
    const isPureThinking = toolCount === 0 && thinkingCount > 0;
    const key = `${renderKey}:pg-${groupSeq++}`;
    const prev = previous?.segments[segments.length];
    // 同轮正文追加不应唤醒已展开的工具列表。尾组即使块不变，也可能切换为非活动状态。
    if (prev?.kind === "process-group" && prev.key === key && prev.live === live &&
        prev.steps.length === steps.length && prev.steps.every((step, i) =>
          step.block === steps[i].block && step.key === steps[i].key &&
          step.messageId === steps[i].messageId && step.blockIndex === steps[i].blockIndex)) {
      segments.push(prev);
      return;
    }
    segments.push({
      kind: "process-group",
      key,
      steps,
      thinkingCount,
      toolCount,
      failedCount,
      totalDurationMs,
      runningTool,
      isPureThinking,
      summary: summarizeProcessGroup(steps, thinkingCount, toolCount, runningTool, live),
      live,
    });
  };

  for (let i = 0; i < flat.length; i += 1) {
    const item = flat[i];
    const isLast = i === flat.length - 1;
    if (item.block.type === "thinking") {
      if (!item.block.text && !streaming) continue;
      pendingSteps.push({
        kind: "thinking",
        key: `${renderKey}:th-${i}`,
        messageId: item.messageId,
        blockIndex: item.blockIndex,
        block: item.block,
      });
    } else if (item.block.type === "tool") {
      pendingSteps.push({
        kind: "tool",
        key: `tool-${item.block.id || `${item.messageId}-${item.blockIndex}`}`,
        messageId: item.messageId,
        blockIndex: item.blockIndex,
        block: item.block,
      });
    } else if (item.block.type === "text") {
      if (!item.block.text.trim()) {
        // 空白占位文本不切断思考与工具调用合并组。
        continue;
      }
      flushGroup(false);
      const prev = previous?.segments[segments.length];
      const key = `${renderKey}:txt-${segments.length}`;
      const live = item.messageStreaming && isLast;
      segments.push(prev?.kind === "text" && prev.key === key && prev.live === live &&
        prev.block === item.block && prev.messageId === item.messageId && prev.blockIndex === item.blockIndex ? prev : {
        kind: "text",
        key,
        messageId: item.messageId,
        blockIndex: item.blockIndex,
        block: item.block,
        live,
      });
    }
  }
  flushGroup(true);

  // 同轮重试会保留前一次的消息；只有最后一次尝试的结果代表整轮状态。
  const errorMessage = !groupActive && last.errorMessage?.trim() ? last.errorMessage : null;

  return {
    kind: "assistant-turn",
    id: last.id,
    renderKey,
    messages,
    firstIndex,
    lastIndex,
    segments,
    streaming,
    hasVisibleBlocks: segments.length > 0,
    errorMessage,
    stopReason: last.stopReason ?? null,
    timestamp: last.timestamp ?? first.timestamp,
  };
}

/**
 * 把原始消息时间线归并为渲染条目：
 * - 连续多条 assistant 消息（多步工具调用）合并为同一轮 `assistant-turn`；
 * - 同一轮内连续的思考与工具调用合并为 `process-group`，正文按时序穿插。
 */
export function buildTimelineEntries(
  messages: readonly UiMessage[],
  options?: { activeTurn?: boolean; previous?: readonly TimelineEntry[] },
): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const previous = options?.previous;
  let turnIndex = 0;
  let i = 0;

  while (i < messages.length) {
    const msg = messages[i];
    const prev = previous?.[entries.length];
    if (msg.kind === "user") {
      entries.push(prev?.kind === "user" && prev.message === msg && prev.messageIndex === i && prev.turnIndex === turnIndex ? prev : {
        kind: "user",
        id: msg.id,
        renderKey: msg.renderKey ?? msg.id,
        message: msg,
        messageIndex: i,
        turnIndex,
      });
      turnIndex += 1;
      i += 1;
      continue;
    }
    if (msg.kind === "notice") {
      entries.push(prev?.kind === "notice" && prev.message === msg && prev.messageIndex === i ? prev : {
        kind: "notice",
        id: msg.id,
        renderKey: msg.renderKey ?? msg.id,
        message: msg,
        messageIndex: i,
      });
      i += 1;
      continue;
    }

    const start = i;
    while (i < messages.length && messages[i].kind === "assistant") i += 1;
    // 增量替换的是消息对象。前后任一版本的尾轮都可能仅因 activeTurn 改变而切换状态。
    if (prev?.kind === "assistant-turn" && prev.firstIndex === start && prev.lastIndex === i - 1 &&
        i < messages.length && previous?.[entries.length + 1] &&
        prev.messages.every((m, index) => m === messages[start + index])) {
      entries.push(prev);
    } else {
      const isActiveTail = Boolean(options?.activeTurn) && i === messages.length;
      entries.push(buildAssistantTurn(messages.slice(start, i), start, i - 1, isActiveTail,
        prev?.kind === "assistant-turn" ? prev : undefined));
    }
  }

  return entries;
}

function searchableMessageText(message: UiMessage): string {
  if (message.kind === "user") return message.text ?? "";
  return (message.blocks ?? [])
    .filter((block): block is TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

/** 消息修订会替换对象；相同 ID 的新版本不能沿用旧正文和命中结果。 */
export function createMessageSearch() {
  const cache = new WeakMap<UiMessage, { text: string; query: string; hit: boolean }>();
  return (messages: readonly UiMessage[], input: string): number[] => {
    const query = input.trim().toLowerCase();
    const matches: number[] = [];
    if (!query) return matches;
    for (let i = 0; i < messages.length; i++) {
      const message = messages[i];
      if (message.kind === "notice") continue;
      let row = cache.get(message);
      if (!row) {
        const text = searchableMessageText(message).toLowerCase();
        row = { text, query, hit: text.includes(query) };
        cache.set(message, row);
      } else if (row.query !== query) {
        // 加长关键词不会让上次未命中的消息变成命中。
        row.hit = (row.hit || !query.includes(row.query)) && row.text.includes(query);
        row.query = query;
      }
      if (row.hit) matches.push(i);
    }
    return matches;
  };
}

/** 渲染行按原始消息区间有序，连续助手消息共享一行。 */
export function findMessageEntry(entries: readonly TimelineEntry[], index: number): number | null {
  let low = 0;
  let high = entries.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const entry = entries[mid];
    const first = entry.kind === "assistant-turn" ? entry.firstIndex : entry.messageIndex;
    const last = entry.kind === "assistant-turn" ? entry.lastIndex : entry.messageIndex;
    if (index < first) high = mid - 1;
    else if (index > last) low = mid + 1;
    else return mid;
  }
  return null;
}

function userPreview(message: UiMessage): string {
  const cleaned = (message.text ?? "").replace(/\s+/g, " ").trim();
  if (cleaned) return cleaned.length > 64 ? `${cleaned.slice(0, 63)}…` : cleaned;
  const images = message.images?.length ?? message.imageCount ?? 0;
  if (images > 0) return images > 1 ? tr("[图片 ×%{count}]", { count: images }) : tr("[图片]");
  return tr("空消息");
}

/** 仅用于各轮独立、结果按顺序拼接的计算。末轮的工具和通知可随正文一起变化。 */
export function createTurnProjection<T extends UiMessage | TimelineEntry, R>(project: (rows: readonly T[]) => R[]) {
  let history: readonly T[] = [];
  let result: R[] = [];
  return (rows: readonly T[]) => {
    let start = Math.max(0, rows.length - 1);
    while (start > 0 && rows[start].kind !== "user") start -= 1;
    // 同 ID 的消息也会被修订；只有整个前缀引用未变才可复用。
    if (start !== history.length || !history.every((row, i) => row === rows[i])) {
      history = rows.slice(0, start);
      result = project(history);
    }
    return start === 0 ? project(rows) : result.concat(project(rows.slice(start)));
  };
}

/** 提取右侧会话刻度的每一轮次锚点（每个用户发言开启一轮）。 */
export function extractTurnAnchors(entries: readonly TimelineEntry[]): TurnAnchor[] {
  const anchors: TurnAnchor[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.kind !== "user") continue;
    let streaming = false;
    let hasError = false;
    for (let j = i + 1; j < entries.length; j += 1) {
      const next = entries[j];
      if (next.kind === "user") break;
      if (next.kind === "assistant-turn") {
        if (next.streaming || next.segments.some((seg) => seg.kind === "process-group" && seg.live)) {
          streaming = true;
        }
        if (next.errorMessage) hasError = true;
      } else if (next.kind === "notice" && next.message.tone === "danger") {
        hasError = true;
      }
    }
    anchors.push({
      index: entry.turnIndex,
      id: entry.id,
      renderKey: entry.renderKey,
      preview: userPreview(entry.message),
      timestamp: entry.message.timestamp,
      streaming,
      hasError,
    });
  }
  return anchors;
}

export function sameTurnAnchors(previous: TurnAnchor[], next: TurnAnchor[]): boolean {
  return previous.length === next.length && previous.every((a, i) => {
    const b = next[i];
    if (a === b) return true;
    return a.id === b.id && a.renderKey === b.renderKey && a.preview === b.preview &&
      a.timestamp === b.timestamp && a.streaming === b.streaming && a.hasError === b.hasError;
  });
}

export function mergeTurnAnchors(anchors: TurnAnchor[], earlier: readonly HistoryTurn[]): TurnAnchor[] {
  if (!earlier.length) return anchors;
  const loaded = new Map(anchors.map((turn) => [turn.id, turn]));
  const turns = earlier.map((turn, index): TurnAnchor => {
    const row = loaded.get(turn.id);
    if (!row) return { ...turn, renderKey: turn.id, index, streaming: false, hasError: false };
    loaded.delete(turn.id);
    return { ...row, index };
  });
  for (const turn of loaded.values()) turns.push({ ...turn, index: turns.length });
  return turns;
}

export const RULER_TICK_SLOT = 15;
export const RULER_TICK_MAX_WIDTH = 30;
export const RULER_TICK_BASE_SCALE = 0.5;
export const RULER_TICK_ACTIVE_SCALE = 0.84;
export const TIMELINE_RULER_CLEARANCE = 2 * LAYOUT.gutter;

/**
 * 计算时间线右侧留白：
 * - 宽屏下居中 contentMax 列右侧已有足够余量避让 TurnRuler 时，与输入框保持对称 gutter（28px），消除光学左偏；
 * - 中窄屏按 4 点网格向上取整，让位给右侧刻度条，最多留白 rulerClearance（56px）。
 */
export function computeTimelinePaddingRight(
  viewportWidth: number,
  hasRuler: boolean,
  contentMax: number = LAYOUT.contentMax,
  gutter: number = LAYOUT.gutter,
  rulerClearance = TIMELINE_RULER_CLEARANCE,
): number {
  if (!hasRuler || viewportWidth <= 0) return gutter;
  const needed = contentMax + 2 * rulerClearance + gutter - viewportWidth;
  const aligned = Math.ceil(needed / SPACE.xs) * SPACE.xs;
  return Math.max(gutter, Math.min(rulerClearance, aligned));
}

export interface RulerTickVisual {
  scaleX: number;
  scaleY: number;
  opacity: number;
  /** 颜色强调档位：2 = 主焦点（墨黑），1 = 邻近过渡（中灰），0 = 静息浅灰。 */
  tone: 0 | 1 | 2;
}

// 静息态按实际宽度排版，只有活动/悬停刻度需要变换。
export function rulerTickTransform({ scaleX, scaleY }: RulerTickVisual): string | undefined {
  if (scaleX === RULER_TICK_BASE_SCALE && scaleY === 1) return undefined;
  return `scaleX(${scaleX / RULER_TICK_BASE_SCALE}) scaleY(${scaleY})`;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

function rulerWave(distance: number, sigma: number): number {
  if (distance > 3.2) return 0;
  return Math.exp(-(distance * distance) / (2 * sigma * sigma));
}

/**
 * 计算会话刻度单根刻度线的缩放、透明度与颜色档位：
 * - 鼠标悬停移动时，以连续指针位置为中心形成平滑高斯波峰（当前最长，上下邻近逐级变长/变短）；
 * - 未悬停时，当前活动轮次拉长并带动紧邻两根轻微抬升，切换轮次时产生柔和起伏。
 */
export function computeRulerTickVisual(
  tickIndex: number,
  activeTickIndex: number,
  hoverPos: number | null,
): RulerTickVisual {
  const isActive = tickIndex === activeTickIndex;
  if (hoverPos !== null) {
    const dist = Math.abs(tickIndex - hoverPos);
    const wave = rulerWave(dist, 1.18);
    let scaleX = RULER_TICK_BASE_SCALE + (1 - RULER_TICK_BASE_SCALE) * wave;
    let scaleY = 1 + 0.24 * wave;
    let opacity = 0.58 + 0.42 * wave;
    let tone: 0 | 1 | 2 = dist < 0.55 ? 2 : dist < 1.55 ? 1 : 0;

    if (isActive) {
      scaleX = Math.max(scaleX, 0.78);
      scaleY = Math.max(scaleY, 1.16);
      opacity = Math.max(opacity, 0.95);
      tone = 2;
    }

    return {
      scaleX: round3(scaleX),
      scaleY: round3(scaleY),
      opacity: round3(opacity),
      tone,
    };
  }

  if (isActive) {
    return {
      scaleX: RULER_TICK_ACTIVE_SCALE,
      scaleY: 1.2,
      opacity: 1,
      tone: 2,
    };
  }

  if (activeTickIndex >= 0 && Math.abs(tickIndex - activeTickIndex) === 1) {
    return {
      scaleX: 0.62,
      scaleY: 1.05,
      opacity: 0.8,
      tone: 0,
    };
  }

  return {
    scaleX: RULER_TICK_BASE_SCALE,
    scaleY: 1,
    opacity: 0.68,
    tone: 0,
  };
}

/**
 * 超长会话刻度采样：保留首轮、末轮与当前活动轮，均匀抽取其余刻度，
 * 避免上百轮对话把刻度条撑出视口。完整轮次列表仍可在目录浮层里滚动查看。
 */
export function sampleRulerTicks(
  turns: readonly TurnAnchor[],
  activeIndex: number,
  maxTicks: number,
): TurnAnchor[] {
  if (turns.length <= maxTicks) return turns.slice();
  if (maxTicks <= 1) return turns.slice(Math.max(0, activeIndex), Math.max(0, activeIndex) + 1);
  if (maxTicks === 2) return [turns[0], turns[turns.length - 1]];
  const picked = new Set<number>([0, turns.length - 1]);
  if (activeIndex >= 0 && activeIndex < turns.length) picked.add(activeIndex);
  const remaining = Math.max(0, maxTicks - picked.size);
  if (remaining > 0) {
    const step = (turns.length - 1) / (remaining + 1);
    for (let k = 1; k <= remaining; k += 1) {
      picked.add(Math.min(turns.length - 1, Math.max(0, Math.round(step * k))));
    }
  }
  return Array.from(picked)
    .sort((a, b) => a - b)
    .map((idx) => turns[idx]);
}

export const SEND_PIN_TOP_GAP = GAP.section;
export const SEND_PIN_OVERFLOW_EPSILON = 8;

/**
 * 发送新消息后的底部留白高度：
 * - 短会话（内容尚未超出视口）返回 0，不制造无意义的空白与滚动条；
 * - 溢出后撑出刚好能把刚发出的用户消息顶到视口顶部（保留 topGap 呼吸距）的高度；
 * - 随着后续回复流式增高，留白按等量自然消耗直至归零，随后无缝转回普通跟底。
 */
export function computeSendPinSpacer(input: {
  rowTop: number;
  naturalHeight: number;
  viewportHeight: number;
  topGap?: number;
}): number {
  const { rowTop, naturalHeight, viewportHeight, topGap = SEND_PIN_TOP_GAP } = input;
  if (viewportHeight <= 0 || naturalHeight <= 0) return 0;
  if (naturalHeight <= viewportHeight + SEND_PIN_OVERFLOW_EPSILON) return 0;
  const targetY = Math.max(0, rowTop - topGap);
  return Math.max(0, Math.ceil(targetY + viewportHeight - naturalHeight));
}

export interface LiveActivityInput {
  entries: readonly TimelineEntry[];
  streaming: boolean;
  sending: boolean;
  preparing: boolean;
  stopping: boolean;
  retry: ChatRetryState | null;
}

export interface LiveActivityState {
  kind: "preparing" | "sending" | "retry" | "tool" | "thinking" | "streaming" | "stopping";
  label: string;
  detail?: string;
  progress?: string;
  runningToolIds?: string[];
  tone: "info" | "thinking" | "warning" | "neutral";
  /** 运行中的步骤不在时间线最末尾（如被后续正文压住），即使未溢出视口也应在底部提示 */
  hiddenAboveTail?: boolean;
}

function latestThinkingPreview(steps: readonly ProcessStep[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step.kind !== "thinking") continue;
    const lines = step.block.text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length > 0) return lines[lines.length - 1];
  }
  return undefined;
}

/**
 * 提取当前会话的实时运行步骤摘要，供底部常驻运行状态条展示：
 * 长回复滚动或上翻阅览时，用户仍可在输入框上方直接看到当前正在执行的工具、思考或生成进度。
 */
export function deriveLiveActivity(input: LiveActivityInput): LiveActivityState | null {
  if (input.stopping) {
    return { kind: "stopping", label: tr("正在停止生成…"), tone: "neutral" };
  }

  if (input.retry) {
    const raw = String(input.retry.errorMessage ?? "")
      .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return {
      kind: "retry",
      label: input.retry.inFlight ? tr("正在重试…") : tr("连接异常，等待重试…"),
      detail: raw || undefined,
      tone: "warning",
    };
  }

  const lastEntry = input.entries[input.entries.length - 1];
  const lastTurn = lastEntry?.kind === "assistant-turn" ? lastEntry : null;

  let completedSteps = 0;
  const runningTools: Array<{ block: ToolBlock; segIndex: number }> = [];
  if (lastTurn) {
    for (let si = 0; si < lastTurn.segments.length; si += 1) {
      const seg = lastTurn.segments[si];
      if (seg.kind !== "process-group") continue;
      const activeThinkingIndex = seg.live && seg.steps.at(-1)?.kind === "thinking"
        ? seg.steps.length - 1
        : -1;
      for (let i = 0; i < seg.steps.length; i += 1) {
        const step = seg.steps[i];
        if (step.kind === "thinking") {
          if (i !== activeThinkingIndex) completedSteps += 1;
        } else if (step.block.done === false) {
          runningTools.push({ block: step.block, segIndex: si });
        } else {
          completedSteps += 1;
        }
      }
    }
  }

  if (runningTools.length > 0 && lastTurn) {
    const latest = runningTools[runningTools.length - 1];
    const info = classifyTool(latest.block.name);
    const target = (latest.block.summary ?? "").trim();
    const detail = target && target !== latest.block.name ? target : undefined;
    const progressParts: string[] = [];
    if (runningTools.length > 1) progressParts.push(tr("%{count} 项运行中", { count: runningTools.length }));
    if (completedSteps > 0) progressParts.push(tr("已完成 %{count} 步", { count: completedSteps }));
    const hiddenAboveTail = latest.segIndex < lastTurn.segments.length - 1;
    return {
      kind: "tool",
      label: info.activeLabel,
      runningToolIds: runningTools.map(({ block }) => block.id),
      detail,
      progress: progressParts.join(" · ") || undefined,
      tone: "info",
      hiddenAboveTail,
    };
  }

  const active = input.streaming || input.sending || Boolean(lastTurn?.streaming);
  if (!active) return null;

  const progress = completedSteps > 0 ? tr("已完成 %{count} 步", { count: completedSteps }) : undefined;
  const lastSeg = lastTurn?.segments[lastTurn.segments.length - 1];

  if (lastSeg?.kind === "process-group" && lastSeg.live) {
    if (lastSeg.toolCount > 0) {
      return {
        kind: "thinking",
        label: tr("正在思考下一步…"),
        progress,
        tone: "thinking",
      };
    }
    return {
      kind: "thinking",
      label: tr("正在思考…"),
      detail: latestThinkingPreview(lastSeg.steps),
      progress,
      tone: "thinking",
    };
  }

  if (lastSeg?.kind === "text" && lastSeg.live) {
    return {
      kind: "streaming",
      label: tr("正在生成回复…"),
      progress,
      tone: "info",
    };
  }

  if (input.streaming || lastTurn?.streaming) {
    return {
      kind: "thinking",
      label: lastTurn?.hasVisibleBlocks ? tr("正在继续处理…") : tr("正在思考…"),
      progress,
      tone: "thinking",
    };
  }

  if (input.preparing && input.sending) {
    return {
      kind: "preparing",
      label: tr("正在启动 Agent，就绪后自动发送…"),
      tone: "neutral",
    };
  }

  if (input.sending) {
    return {
      kind: "sending",
      label: tr("正在思考…"),
      tone: "thinking",
    };
  }

  return null;
}

export interface TurnFileEditHunk {
  kind: "write" | "edit";
  originalContent: string;
  content: string;
}

export interface TurnFileDiffLine {
  id: string;
  type: "added" | "removed" | "context" | "separator";
  content: string;
}

export interface TurnFileChange {
  /** 归一化去重键（优先项目内相对路径，否则归一化路径） */
  key: string;
  /** 展示路径（优先项目内相对路径） */
  path: string;
  /** 结合 projectRoot 解析出的绝对路径 */
  absolutePath: string;
  /** 若在当前项目内，为正斜杠相对路径 */
  relativePath?: string;
  /** 芯片短名（同轮重名时带上级目录消歧） */
  label: string;
  /** 本轮对该文件的有效修改次数 */
  count: number;
  /** 仅通过 write/create 整文件写入 */
  isNew: boolean;
  /** 是否带有可展示的 diff 内容（仅上报路径的 ACP 编辑为 false） */
  hasPayload: boolean;
  /** 汇总新增行数 */
  added: number;
  /** 汇总删除行数 */
  removed: number;
  /** 按时间顺序记录的修改片段 */
  hunks: TurnFileEditHunk[];
}

export const FILE_CHANGE_TOOL_RE = /write|edit|create|patch|replace|modify/i;
const PATH_ONLY_FILE_TOOL_RE = /^(?:write|edit|patch|create_file|write_file|edit_file|multiedit|multi_edit|notebookedit|str_replace(?:_editor)?|apply_patch|replace_file_content|multi_replace_file_content|write_to_file)$/i;

export function isFileChangeToolName(toolName: string): boolean {
  return !TODO_TOOL.test(toolName) && FILE_CHANGE_TOOL_RE.test(toolName);
}

export function parseArgsObject(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  let value: unknown = raw;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      value = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string") return val;
  }
  return undefined;
}

export function pickNonEmptyString(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

const FILE_PATH_KEYS = [
  "filePath",
  "file_path",
  "path",
  "targetPath",
  "target_path",
  "TargetFile",
  "target_file",
  "outputPath",
  "output_path",
  "notebook_path",
  "file",
  "fileName",
  "filename",
] as const;

interface RawToolFileChange {
  path: string;
  kind: "write" | "edit";
  hunks: TurnFileEditHunk[];
  hasPayload: boolean;
}

/** 解析 Codex / OpenAI 风格 `apply_patch` 文本（`*** Update/Add/Delete File: ...`）。 */
function parseApplyPatchText(patchText: string): RawToolFileChange[] {
  const lines = patchText.replace(/\r\n/g, "\n").split("\n");
  const results: RawToolFileChange[] = [];
  let currentPath: string | null = null;
  let currentKind: "write" | "edit" = "edit";
  let oldLines: string[] = [];
  let newLines: string[] = [];

  const flush = () => {
    if (!currentPath) return;
    const originalContent = oldLines.join("\n");
    const content = newLines.join("\n");
    const hasPayload = originalContent.length > 0 || content.length > 0;
    results.push({
      path: currentPath,
      kind: currentKind,
      hasPayload,
      hunks: hasPayload ? [{ kind: currentKind, originalContent, content }] : [],
    });
    currentPath = null;
    oldLines = [];
    newLines = [];
  };

  for (const line of lines) {
    const header = line.match(/^\*\*\*\s+(Add|Update|Delete)\s+File:\s+(.+?)\s*$/);
    if (header) {
      flush();
      currentKind = header[1] === "Add" ? "write" : "edit";
      currentPath = header[2].trim();
      continue;
    }
    if (line.startsWith("*** End Patch") || line.startsWith("*** End of File")) {
      flush();
      continue;
    }
    if (!currentPath) continue;
    if (line.startsWith("*** Move to:")) {
      const moved = line.slice("*** Move to:".length).trim();
      if (moved) currentPath = moved;
      continue;
    }
    if (line.startsWith("@@")) continue;
    if (line.startsWith("-")) {
      oldLines.push(line.slice(1));
    } else if (line.startsWith("+")) {
      newLines.push(line.slice(1));
    } else if (line.startsWith(" ")) {
      const ctx = line.slice(1);
      oldLines.push(ctx);
      newLines.push(ctx);
    }
  }
  flush();
  return results;
}

function extractEditHunksFromArgs(args: Record<string, unknown>): TurnFileEditHunk[] {
  const listRaw = Array.isArray(args.edits)
    ? args.edits
    : Array.isArray(args.ReplacementChunks)
      ? args.ReplacementChunks
      : null;
  if (listRaw) {
    const hunks: TurnFileEditHunk[] = [];
    for (const item of listRaw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const oldText = pickString(rec, ["oldText", "old_text", "old_string", "oldStr", "TargetContent"]);
      const newText = pickString(rec, ["newText", "new_text", "new_string", "newStr", "ReplacementContent"]);
      if (oldText === undefined && newText === undefined) continue;
      hunks.push({ kind: "edit", originalContent: oldText ?? "", content: newText ?? "" });
    }
    if (hunks.length > 0) return hunks;
  }

  const oldText = pickString(args, ["oldText", "old_text", "old_string", "oldStr", "TargetContent"]);
  const newText = pickString(args, ["newText", "new_text", "new_string", "newStr", "ReplacementContent"]);
  if (oldText !== undefined || newText !== undefined) {
    return [{ kind: "edit", originalContent: oldText ?? "", content: newText ?? "" }];
  }
  return [];
}

function looksLikePathSummary(summary: string): boolean {
  const trimmed = summary.trim();
  if (!trimmed || trimmed.length > 260) return false;
  if (/\s/.test(trimmed)) return false;
  return /[\\/]/.test(trimmed) || /\.[a-z0-9]{1,8}$/i.test(trimmed);
}

/** 从单条工具调用块中提取修改的文件与变更载荷（跳过已失败的调用）。 */
export function extractToolFileChanges(block: ToolBlock): RawToolFileChange[] {
  if (block.isError === true) return [];
  const name = (block.name || "").trim();
  if (!isFileChangeToolName(name)) return [];

  const args = parseArgsObject(block.args);
  if (args) {
    // ACP 的一次调用可包含多个文件的 diff，MultiEdit 的普通 edits 则共享顶层路径。
    if (Array.isArray(args.edits)) {
      const changes: RawToolFileChange[] = [];
      for (const edit of args.edits) {
        if (edit?.type !== "diff" || typeof edit.path !== "string" || !edit.path.trim()) continue;
        const hunks = extractEditHunksFromArgs(edit);
        const kind = edit.oldText === null ? "write" : "edit";
        changes.push({ path: edit.path, kind, hasPayload: hunks.length > 0, hunks });
      }
      if (changes.length) return changes;
    }
    const patchRaw = pickString(args, ["patch", "input", "diff"]);
    if (patchRaw && /\*\*\*\s+(?:Add|Update|Delete)\s+File:\s+/.test(patchRaw)) {
      const parsed = parseApplyPatchText(patchRaw);
      if (parsed.length > 0) return parsed;
    }
  }

  const argPath = args ? pickNonEmptyString(args, FILE_PATH_KEYS) : undefined;
  const fallbackSummaryPath =
    !argPath && PATH_ONLY_FILE_TOOL_RE.test(name) && block.summary && looksLikePathSummary(block.summary)
      ? block.summary.trim()
      : undefined;
  const path = argPath ?? fallbackSummaryPath;
  if (!path) return [];

  if (args) {
    if (/write|create/i.test(name)) {
      const content = pickString(args, ["content", "text", "file_text", "CodeContent", "new_source"]);
      if (content !== undefined) {
        return [{
          path,
          kind: "write",
          hasPayload: content.length > 0,
          hunks: content.length > 0 ? [{ kind: "write", originalContent: "", content }] : [],
        }];
      }
    }

    const editHunks = extractEditHunksFromArgs(args);
    if (editHunks.length > 0) {
      const hasPayload = editHunks.some((h) => h.originalContent.length > 0 || h.content.length > 0);
      return [{ path, kind: "edit", hasPayload, hunks: hasPayload ? editHunks : [] }];
    }
  }

  // ACP 等协议有时仅上报文件路径而不附带旧/新文本。
  if (PATH_ONLY_FILE_TOOL_RE.test(name)) {
    const kind = /write|create/i.test(name) ? "write" : "edit";
    return [{ path, kind, hasPayload: false, hunks: [] }];
  }
  return [];
}

function splitDiffLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

/**
 * 计算单段编辑的逐行 diff（首尾裁剪公共上下文 + 中段轻量 LCS）：
 * 既能让 chip 上的 `+A −R` 反映真实改动手数（而非把未改动上下文也算成增删），
 * 也能直接供变更弹窗渲染清晰的上下文与增删高亮。
 */
export function computeEditDiffLines(
  originalContent: string,
  content: string,
  idPrefix = "d",
  contextRadius = 2,
): TurnFileDiffLine[] {
  if (!originalContent && !content) return [];
  const oldLines = splitDiffLines(originalContent);
  const newLines = splitDiffLines(content);
  const out: TurnFileDiffLine[] = [];
  let seq = 0;
  const push = (type: TurnFileDiffLine["type"], text: string) => {
    out.push({ id: `${idPrefix}-${seq++}`, type, content: text });
  };

  if (oldLines.length === 0) {
    for (const line of newLines) push("added", line);
    return out;
  }
  if (newLines.length === 0) {
    for (const line of oldLines) push("removed", line);
    return out;
  }

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const headStart = Math.max(0, prefix - contextRadius);
  for (let i = headStart; i < prefix; i += 1) {
    push("context", oldLines[i]);
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);

  if (oldMid.length === 0 && newMid.length === 0) {
    // 无实质差异时保留少量上下文便于识别。
  } else if (oldMid.length * newMid.length <= 160_000) {
    const m = oldMid.length;
    const n = newMid.length;
    const cols = n + 1;
    const dp = new Uint32Array((m + 1) * cols);
    for (let i = m - 1; i >= 0; i -= 1) {
      const row = i * cols;
      const nextRow = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (oldMid[i] === newMid[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const down = dp[nextRow + j];
          const right = dp[row + j + 1];
          dp[row + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldMid[i] === newMid[j]) {
        push("context", oldMid[i]);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        push("removed", oldMid[i]);
        i += 1;
      } else {
        push("added", newMid[j]);
        j += 1;
      }
    }
    while (i < m) {
      push("removed", oldMid[i]);
      i += 1;
    }
    while (j < n) {
      push("added", newMid[j]);
      j += 1;
    }
  } else {
    for (const line of oldMid) push("removed", line);
    for (const line of newMid) push("added", line);
  }

  const tailCount = Math.min(suffix, contextRadius);
  for (let i = 0; i < tailCount; i += 1) {
    push("context", oldLines[oldLines.length - suffix + i]);
  }
  return out;
}

export function buildTurnFileDiffLines(entry: TurnFileChange): TurnFileDiffLine[] {
  const out: TurnFileDiffLine[] = [];
  for (let i = 0; i < entry.hunks.length; i += 1) {
    if (i > 0) {
      out.push({ id: `sep-${i}`, type: "separator", content: tr("第 %{count} 处修改", { count: i + 1 }) });
    }
    const hunk = entry.hunks[i];
    const lines = computeEditDiffLines(hunk.originalContent, hunk.content, `h${i}`);
    out.push(...lines);
  }
  return out;
}

function computeHunkDelta(hunk: TurnFileEditHunk): { added: number; removed: number } {
  const lines = computeEditDiffLines(hunk.originalContent, hunk.content, "c", 0);
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === "added") added += 1;
    else if (line.type === "removed") removed += 1;
  }
  return { added, removed };
}

function pathBasename(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function pathTail(path: string, segments: number): string {
  const parts = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length <= segments) return parts.join("/") || path;
  return parts.slice(-segments).join("/");
}

/**
 * 收集一轮助手回复内修改的文件列表（跨多条 assistant 消息与工具步骤聚合去重）。
 * 同一文件被多次修改时合并为一条并累计修改次数与增删行数；同轮重名文件自动带上级目录消歧。
 */
export function collectTurnFileChanges(
  turn: AssistantTurnEntry,
  projectRoot?: string | null,
): TurnFileChange[] {
  const map = new Map<string, TurnFileChange>();
  const root = projectRoot?.trim() || "";

  for (const msg of turn.messages) {
    for (const block of msg.blocks ?? []) {
      if (block.type !== "tool") continue;
      const extracted = extractToolFileChanges(block);
      for (const item of extracted) {
        const parsed = parseFileLinkTarget(item.path, root || undefined);
        const relativePath = parsed?.relativePath;
        const absolutePath = parsed?.absolutePath ?? item.path;
        const displayPath = (relativePath || item.path.replace(/\\/g, "/")).replace(/^\.\//, "");
        const isWin = /^[A-Za-z]:[\\/]/.test(absolutePath) || /^\\\\/.test(absolutePath);
        const key = isWin ? displayPath.toLowerCase() : displayPath;

        const prev = map.get(key);
        if (!prev) {
          let added = 0;
          let removed = 0;
          for (const h of item.hunks) {
            const d = computeHunkDelta(h);
            added += d.added;
            removed += d.removed;
          }
          map.set(key, {
            key,
            path: displayPath,
            absolutePath,
            relativePath,
            label: pathBasename(displayPath),
            count: 1,
            isNew: item.kind === "write",
            hasPayload: item.hasPayload,
            added,
            removed,
            hunks: item.hunks.slice(),
          });
          continue;
        }

        prev.count += 1;
        if (!prev.relativePath && relativePath) prev.relativePath = relativePath;
        if (item.hasPayload && item.hunks.length > 0) {
          // 连续 write 同一个文件时，用前一次写入内容作为对照基线，避免把整文件行数重复累加。
          const lastPrevHunk = prev.hunks[prev.hunks.length - 1];
          if (item.kind === "write" && item.hunks.length === 1 && lastPrevHunk?.kind === "write") {
            const nextHunk: TurnFileEditHunk = {
              kind: "write",
              originalContent: "",
              content: item.hunks[0].content,
            };
            prev.hunks[prev.hunks.length - 1] = nextHunk;
          } else {
            prev.hunks.push(...item.hunks);
          }
          prev.hasPayload = true;
          let added = 0;
          let removed = 0;
          for (const h of prev.hunks) {
            const d = computeHunkDelta(h);
            added += d.added;
            removed += d.removed;
          }
          prev.added = added;
          prev.removed = removed;
        }
      }
    }
  }

  const list = Array.from(map.values());
  // 同轮若出现重名文件（如多个 index.ts），自动补足上级目录消歧。
  const baseCounts = new Map<string, number>();
  for (const item of list) {
    baseCounts.set(item.label, (baseCounts.get(item.label) ?? 0) + 1);
  }
  for (const item of list) {
    if ((baseCounts.get(item.label) ?? 0) > 1) {
      item.label = pathTail(item.path, 2);
    }
  }
  return list;
}

function estimateTextWidth(text: string, asciiPx: number, widePx: number): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) >= 0x2e80 ? widePx : asciiPx;
  }
  return width;
}

/** 估算单个修改文件 chip 的自然宽度（贴合 Geist 12px + Mono 11px 实测宽度，留轻微余量防裁剪）。 */
export function estimateFileChipWidth(entry: TurnFileChange): number {
  const chrome = 2 * SPACE.sm + 2 + 14 + GAP.tight; // 两侧内边距、描边、图标与标签间距
  let width = Math.ceil(chrome) + Math.min(220, Math.ceil(estimateTextWidth(entry.label, 6.0, 12.0)));
  if (entry.count > 1) {
    width += GAP.tight + Math.ceil(estimateTextWidth(`×${entry.count}`, 5.6, 10));
  }
  if (entry.hasPayload && (entry.added > 0 || entry.removed > 0)) {
    const parts: string[] = [];
    if (entry.added > 0) parts.push(`+${entry.added}`);
    if (entry.removed > 0) parts.push(`−${entry.removed}`);
    width += GAP.related + (parts.length - 1) * GAP.tight + Math.ceil(estimateTextWidth(parts.join(""), 6.0, 10));
  }
  return width;
}

/**
 * 轮末文件 chip 行单行装箱纯函数：
 * 尽量在首行放入最多的 chip；若仍有剩余，则为 `+N` 按钮留出空间并迭代收敛。
 */
export function fitOneRow(
  widths: readonly number[],
  gap: number,
  available: number,
  measureMore: (remaining: number) => number,
): number {
  const total = widths.length;
  if (total === 0 || available <= 0) return 0;

  let remaining = total;
  let count = 0;
  for (let iteration = 0; iteration < 3; iteration += 1) {
    const moreWidth = measureMore(remaining);
    let used = 0;
    let placed = 0;
    for (let index = 0; index < total; index += 1) {
      const next = used + (placed > 0 ? gap : 0) + widths[index];
      const hasRemainder = index < total - 1;
      const budget = hasRemainder ? available - moreWidth - gap : available;
      if (next > budget) break;
      used = next;
      placed += 1;
    }
    const nextRemaining = total - placed;
    count = placed;
    if (nextRemaining === remaining) break;
    remaining = nextRemaining;
  }
  return count;
}
