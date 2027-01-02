import type { ModelInfo, SessionStats } from "./api";

export type ContextTone = "normal" | "warn" | "danger";

export interface SessionMetricsSnapshot {
  turns: number;
  modelCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  cacheTotal: number | null;
  totalTokens: number | null;
  requestTokens: number | null;
  contextTokens: number | null;
  contextWindow: number | null;
  contextPercent: number | null;
  contextMessageTokens: number | null;
  systemOverheadTokens: number | null;
  conversationPercent: number | null;
  systemPercent: number | null;
  cacheHitPercent: number | null;
  cacheHitAveragePercent: number | null;
  cacheHitSampleCount: number;
  costUsd: number | null;
  costCny: number | null;
  ttftMs: number | null;
  totalMs: number | null;
  tps: number | null;
  endToEndTps: number | null;
  sessionTps: number | null;
  tone: ContextTone;
  hasAnyMetric: boolean;
}

const USD_TO_CNY = 7.2;

function finiteNonNeg(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function finitePos(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value;
}

function pickMax(a: number | null | undefined, b: number | null | undefined): number | null {
  const va = finiteNonNeg(a);
  const vb = finiteNonNeg(b);
  if (va === null) return vb;
  if (vb === null) return va;
  return Math.max(va, vb);
}

/** 合并来自磁盘历史与运行中引擎的统计：保留有效上下文窗口、缓存均值与最新实时指标。 */
export function mergeSessionStats(
  history: SessionStats | null | undefined,
  live: SessionStats | null | undefined,
): SessionStats | null {
  if (!history && !live) return null;
  if (!history) return { ...live };
  if (!live) return { ...history };
  const liveHasContext = live.contextTokens !== undefined;
  return {
    turns: pickMax(history.turns, live.turns),
    modelCalls: pickMax(history.modelCalls, live.modelCalls),
    inputTokens: finiteNonNeg(live.inputTokens) ?? finiteNonNeg(history.inputTokens),
    outputTokens: finiteNonNeg(live.outputTokens) ?? finiteNonNeg(history.outputTokens),
    cacheRead: finiteNonNeg(live.cacheRead) ?? finiteNonNeg(history.cacheRead),
    cacheWrite: finiteNonNeg(live.cacheWrite) ?? finiteNonNeg(history.cacheWrite),
    cacheTotal: finiteNonNeg(live.cacheTotal) ?? finiteNonNeg(history.cacheTotal),
    totalTokens: finiteNonNeg(live.totalTokens) ?? finiteNonNeg(history.totalTokens),
    requestTokens: finitePos(live.requestTokens) ?? finitePos(history.requestTokens),
    contextTokens: liveHasContext
      ? finiteNonNeg(live.contextTokens)
      : finiteNonNeg(history.contextTokens),
    contextWindow: finitePos(live.contextWindow) ?? finitePos(history.contextWindow),
    contextPercent: liveHasContext
      ? finiteNonNeg(live.contextPercent)
      : finiteNonNeg(history.contextPercent),
    contextMessageTokens:
      finitePos(live.contextMessageTokens) ?? finitePos(history.contextMessageTokens),
    cacheHitPercent: finiteNonNeg(live.cacheHitPercent === undefined ? history.cacheHitPercent : live.cacheHitPercent),
    cacheHitAveragePercent:
      finiteNonNeg(live.cacheHitAveragePercent) ?? finiteNonNeg(history.cacheHitAveragePercent),
    cacheHitSampleCount: pickMax(history.cacheHitSampleCount, live.cacheHitSampleCount),
    cost: finiteNonNeg(live.cost) ?? finiteNonNeg(history.cost),
    ttftMs: finiteNonNeg(live.ttftMs === undefined ? history.ttftMs : live.ttftMs),
    totalMs: finiteNonNeg(live.totalMs === undefined ? history.totalMs : live.totalMs),
    tps: finitePos(live.tps === undefined ? history.tps : live.tps),
    endToEndTps: finitePos(live.endToEndTps === undefined ? history.endToEndTps : live.endToEndTps),
    sessionTps: finitePos(live.sessionTps) ?? finitePos(history.sessionTps),
  };
}

/** 结合当前模型窗口和已加载时间线，计算统一展示快照（与原版 PiDeck 同口径）。 */
export function computeMetricsSnapshot(
  stats: SessionStats | null | undefined,
  model: ModelInfo | null | undefined,
  timelineCounts?: { turns: number; modelCalls: number },
): SessionMetricsSnapshot {
  const s = stats ?? null;
  const turns = Math.max(0, Math.round(finiteNonNeg(s?.turns) ?? timelineCounts?.turns ?? 0));
  const modelCalls = Math.max(
    0,
    Math.round(finiteNonNeg(s?.modelCalls) ?? timelineCounts?.modelCalls ?? 0),
  );
  const inputTokens = finiteNonNeg(s?.inputTokens);
  const outputTokens = finiteNonNeg(s?.outputTokens);
  const cacheRead = finiteNonNeg(s?.cacheRead);
  const cacheWrite = finiteNonNeg(s?.cacheWrite);
  const cacheTotal =
    finiteNonNeg(s?.cacheTotal) ??
    (cacheRead !== null || cacheWrite !== null ? (cacheRead ?? 0) + (cacheWrite ?? 0) : null);
  const totalTokens =
    finiteNonNeg(s?.totalTokens) ??
    (inputTokens !== null || outputTokens !== null || cacheRead !== null || cacheWrite !== null
      ? (inputTokens ?? 0) + (outputTokens ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
      : null);
  const requestTokens = finitePos(s?.requestTokens);
  const contextTokens = finiteNonNeg(s?.contextTokens);
  const contextWindow = finitePos(s?.contextWindow) ?? finitePos(model?.contextWindow);
  const contextMessageTokens = finitePos(s?.contextMessageTokens);

  let contextPercent = finiteNonNeg(s?.contextPercent);
  if (contextPercent === null && contextTokens !== null && contextWindow !== null && contextWindow > 0) {
    contextPercent = Math.min(100, Math.max(0, (contextTokens / contextWindow) * 100));
  } else if (contextPercent !== null) {
    contextPercent = Math.min(100, Math.max(0, contextPercent));
  }

  let systemOverheadTokens: number | null = null;
  let conversationPercent: number | null = null;
  let systemPercent: number | null = null;
  if (contextTokens !== null && contextMessageTokens !== null) {
    const conv = Math.min(contextTokens, contextMessageTokens);
    systemOverheadTokens = Math.max(0, contextTokens - conv);
    if (contextWindow !== null && contextWindow > 0) {
      conversationPercent = Math.min(100, (conv / contextWindow) * 100);
      systemPercent = Math.min(Math.max(0, 100 - conversationPercent), (systemOverheadTokens / contextWindow) * 100);
    }
  } else if (contextPercent !== null) {
    conversationPercent = contextPercent;
    systemPercent = 0;
  }

  const cacheHitPercent = finiteNonNeg(s?.cacheHitPercent);
  const cacheHitAveragePercent = finiteNonNeg(s?.cacheHitAveragePercent);
  const cacheHitSampleCount = Math.max(0, Math.round(finiteNonNeg(s?.cacheHitSampleCount) ?? 0));
  const costUsd = finiteNonNeg(s?.cost);
  const costCny = costUsd !== null ? costUsd * USD_TO_CNY : null;
  const ttftMs = finiteNonNeg(s?.ttftMs);
  const totalMs = finiteNonNeg(s?.totalMs);
  const tps = finitePos(s?.tps);
  const endToEndTps = finitePos(s?.endToEndTps);
  const sessionTps = finitePos(s?.sessionTps);

  const tone: ContextTone =
    contextPercent !== null && contextPercent >= 90
      ? "danger"
      : contextPercent !== null && contextPercent >= 70
        ? "warn"
        : "normal";

  const hasAnyMetric =
    turns > 0 ||
    modelCalls > 0 ||
    totalTokens !== null ||
    requestTokens !== null ||
    contextTokens !== null ||
    cacheHitPercent !== null ||
    cacheHitAveragePercent !== null ||
    costUsd !== null ||
    ttftMs !== null;

  return {
    turns,
    modelCalls,
    inputTokens,
    outputTokens,
    cacheRead,
    cacheWrite,
    cacheTotal,
    totalTokens,
    requestTokens,
    contextTokens,
    contextWindow,
    contextPercent,
    contextMessageTokens,
    systemOverheadTokens,
    conversationPercent,
    systemPercent,
    cacheHitPercent,
    cacheHitAveragePercent,
    cacheHitSampleCount,
    costUsd,
    costCny,
    ttftMs,
    totalMs,
    tps,
    endToEndTps,
    sessionTps,
    tone,
    hasAnyMetric,
  };
}

/** 没有逐次样本的旧归档只能计算累计占比，不能冒充最近一次或逐次均值。 */
export function sessionCacheRate(s: SessionMetricsSnapshot) {
  if (s.cacheHitAveragePercent !== null) {
    return { label: "平均缓存命中率", percent: s.cacheHitAveragePercent, hint: "各次有缓存数据的调用命中率的算术平均值" };
  }
  if (s.inputTokens !== null && s.cacheRead !== null) {
    const prompt = s.inputTokens + s.cacheRead + (s.cacheWrite ?? 0);
    if (prompt > 0) return { label: "累计缓存命中率", percent: s.cacheRead / prompt * 100, hint: "累计缓存读取占会话输入总量的比例" };
  }
  return { label: "平均缓存命中率", percent: null, hint: "需要输入总量和缓存读取量才能计算命中率" };
}

export function formatTokens(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  const rounded = Math.round(value);
  if (rounded < 1000) return `${rounded}`;
  if (rounded < 10_000) return `${(rounded / 1000).toFixed(1)}k`;
  if (rounded < 1_000_000) return `${Math.round(rounded / 1000)}k`;
  return `${(rounded / 1_000_000).toFixed(2)}M`;
}

export function formatTokensExact(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  return Math.round(value).toLocaleString("en-US");
}

export function formatPercent(value: number | null | undefined, digits = 0): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const clamped = Math.min(100, Math.max(0, value));
  if (digits <= 0) return `${Math.round(clamped)}%`;
  return `${clamped.toFixed(digits)}%`;
}

export function formatCostUsd(usd: number | null | undefined): string {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return "—";
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatCostCny(cny: number | null | undefined): string {
  if (typeof cny !== "number" || !Number.isFinite(cny) || cny < 0) return "—";
  if (cny === 0) return "¥0.00";
  if (cny < 0.01) return `¥${cny.toFixed(4)}`;
  return `¥${cny.toFixed(2)}`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
}

export function formatRate(tps: number | null | undefined): string {
  if (typeof tps !== "number" || !Number.isFinite(tps) || tps <= 0) return "—";
  return `${tps >= 100 ? Math.round(tps) : tps.toFixed(1)} tok/s`;
}
