import type { MessageBlock } from "./api";
import { tr } from "./i18n";

export type GoalStatus = "active" | "paused" | "blocked" | "completed" | "limit_reached";

export interface GoalStep {
  id: string;
  text: string;
  done: boolean;
}

export type GoalHistoryKind =
  | "started"
  | "turn"
  | "paused"
  | "resumed"
  | "blocked"
  | "restarted"
  | "completed"
  | "limit_reached"
  | "edited";

export interface GoalHistoryEntry {
  at: number;
  kind: GoalHistoryKind;
  note: string;
  turn?: number;
}

export interface SessionGoal {
  id: string;
  goal: string;
  criteria?: string;
  status: GoalStatus;
  turns: number;
  maxTurns: number;
  steps: GoalStep[];
  progressNote?: string;
  blockedReason?: string;
  completionSummary?: string;
  startedAt: number;
  resumedAt?: number;
  pausedAt?: number;
  completedAt?: number;
  updatedAt: number;
  elapsedMs: number;
  history: GoalHistoryEntry[];
}

export interface GoalStartInput {
  goal: string;
  criteria?: string;
  steps?: string[];
  maxTurns?: number;
  startPaused?: boolean;
  now?: number;
}

export interface GoalUpdatePatch {
  goal: string;
  criteria?: string;
  steps?: GoalStep[];
  maxTurns?: number;
}

export interface GoalOutcome {
  kind: "complete" | "blocked" | "continue";
  summary?: string;
  blockedReason?: string;
  progressNote?: string;
  steps?: GoalStep[];
}

export interface GoalProgress {
  percent: number;
  doneSteps: number;
  totalSteps: number;
  turnLabel: string;
  stepLabel: string;
  indeterminate: boolean;
}

export type GoalSlashCommand =
  | { action: "open" }
  | { action: "start"; goal: string }
  | { action: "pause" }
  | { action: "resume" }
  | { action: "restart" }
  | { action: "complete"; summary?: string }
  | { action: "clear" }
  | { action: "status" };

export const DEFAULT_GOAL_MAX_TURNS = 12;
export const GOAL_MAX_TURN_PRESETS = [5, 12, 20, 30, 0] as const;
const MAX_HISTORY_ENTRIES = 24;
const MAX_STEPS = 24;

let idSeq = 0;

function makeId(prefix: string, now: number): string {
  idSeq += 1;
  return `${prefix}-${now.toString(36)}-${idSeq.toString(36)}`;
}

function clampMaxTurns(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_GOAL_MAX_TURNS;
  const n = Math.floor(value);
  if (n <= 0) return 0;
  return Math.min(200, Math.max(1, n));
}

function pushHistory(list: GoalHistoryEntry[], entry: GoalHistoryEntry): GoalHistoryEntry[] {
  const next = [...list, entry];
  return next.length > MAX_HISTORY_ENTRIES ? next.slice(next.length - MAX_HISTORY_ENTRIES) : next;
}

function normalizeStepKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export function parseStepsText(raw: string, now = Date.now()): GoalStep[] {
  const seen = new Set<string>();
  const result: GoalStep[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let done = false;
    let text = trimmed;
    const checkMatch = trimmed.match(/^(?:[-*+•]|\d+[.)、])\s*\[([ xX✓✔])\]\s*(.+)$/);
    if (checkMatch) {
      done = checkMatch[1] !== " ";
      text = checkMatch[2].trim();
    } else {
      text = trimmed.replace(/^(?:[-*+•]|\d+[.)、])\s+/, "").trim();
    }
    if (!text) continue;
    const key = normalizeStepKey(text);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ id: makeId("step", now), text: text.slice(0, 180), done });
    if (result.length >= MAX_STEPS) break;
  }
  return result;
}

export function formatStepsText(steps: GoalStep[]): string {
  return steps.map((step) => `- [${step.done ? "x" : " "}] ${step.text}`).join("\n");
}

export function createSessionGoal(input: GoalStartInput): SessionGoal {
  const now = input.now ?? Date.now();
  const goalText = input.goal.trim();
  const criteria = input.criteria?.trim() || undefined;
  const maxTurns = clampMaxTurns(input.maxTurns);
  const steps = input.steps
    ? parseStepsText(input.steps.join("\n"), now)
    : [];
  const startPaused = !!input.startPaused;
  return {
    id: makeId("goal", now),
    goal: goalText,
    ...(criteria ? { criteria } : {}),
    status: startPaused ? "paused" : "active",
    turns: 0,
    maxTurns,
    steps,
    progressNote: startPaused ? "目标已保存，点击「继续」开始执行" : "准备启动第一轮执行…",
    startedAt: now,
    resumedAt: startPaused ? undefined : now,
    pausedAt: startPaused ? now : undefined,
    updatedAt: now,
    elapsedMs: 0,
    history: [
      {
        at: now,
        kind: startPaused ? "paused" : "started",
        note: startPaused ? "创建目标（暂未启动）" : "启动目标模式",
        turn: 0,
      },
    ],
  };
}

export function goalElapsedMs(goal: SessionGoal, now = Date.now()): number {
  const base = Number.isFinite(goal.elapsedMs) && goal.elapsedMs > 0 ? goal.elapsedMs : 0;
  if (goal.status !== "active") return base;
  const anchor = goal.resumedAt ?? goal.startedAt;
  return base + Math.max(0, now - anchor);
}

function freezeElapsed(goal: SessionGoal, now: number): number {
  return goalElapsedMs(goal, now);
}

export function updateSessionGoalConfig(
  existing: SessionGoal,
  patch: GoalUpdatePatch,
  now = Date.now(),
): SessionGoal {
  const goalText = patch.goal.trim() || existing.goal;
  const criteria = patch.criteria !== undefined ? (patch.criteria.trim() || undefined) : existing.criteria;
  const maxTurns = patch.maxTurns !== undefined ? clampMaxTurns(patch.maxTurns) : existing.maxTurns;
  const steps = patch.steps !== undefined ? patch.steps.slice(0, MAX_STEPS) : existing.steps;
  let status = existing.status;
  // 若原本因达到轮次上限暂停，调高上限或设为不限后保持 paused，方便用户确认后继续。
  if (status === "limit_reached" && (maxTurns === 0 || existing.turns < maxTurns)) {
    status = "paused";
  }
  return {
    ...existing,
    goal: goalText,
    criteria,
    maxTurns,
    steps,
    status,
    updatedAt: now,
    history: pushHistory(existing.history, {
      at: now,
      kind: "edited",
      note: "已更新目标配置",
      turn: existing.turns,
    }),
  };
}

export function hydrateLoadedGoal(raw: unknown, now = Date.now()): SessionGoal | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const goalText = typeof data.goal === "string" ? data.goal.trim() : "";
  if (!goalText) return null;
  const rawStatus = typeof data.status === "string" ? data.status : "paused";
  const validStatuses: GoalStatus[] = ["active", "paused", "blocked", "completed", "limit_reached"];
  const parsedStatus: GoalStatus = validStatuses.includes(rawStatus as GoalStatus)
    ? (rawStatus as GoalStatus)
    : "paused";
  const turns = typeof data.turns === "number" && Number.isFinite(data.turns) ? Math.max(0, Math.floor(data.turns)) : 0;
  const maxTurns = typeof data.maxTurns === "number" ? clampMaxTurns(data.maxTurns) : DEFAULT_GOAL_MAX_TURNS;
  const startedAt = typeof data.startedAt === "number" && Number.isFinite(data.startedAt) ? data.startedAt : now;
  const updatedAt = typeof data.updatedAt === "number" && Number.isFinite(data.updatedAt) ? data.updatedAt : startedAt;
  const resumedAt = typeof data.resumedAt === "number" && Number.isFinite(data.resumedAt) ? data.resumedAt : startedAt;
  const rawElapsed = typeof data.elapsedMs === "number" && Number.isFinite(data.elapsedMs) ? Math.max(0, data.elapsedMs) : 0;
  const steps: GoalStep[] = Array.isArray(data.steps)
    ? data.steps
        .map((item, idx) => {
          if (!item || typeof item !== "object") return null;
          const row = item as Record<string, unknown>;
          const text = typeof row.text === "string" ? row.text.trim() : "";
          if (!text) return null;
          return {
            id: typeof row.id === "string" && row.id.trim() ? row.id : `step-restored-${idx}`,
            text: text.slice(0, 180),
            done: Boolean(row.done),
          };
        })
        .filter((item): item is GoalStep => item !== null)
        .slice(0, MAX_STEPS)
    : [];
  const history: GoalHistoryEntry[] = Array.isArray(data.history)
    ? data.history
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const row = item as Record<string, unknown>;
          const note = typeof row.note === "string" ? row.note.trim() : "";
          const kind = typeof row.kind === "string" ? (row.kind as GoalHistoryKind) : "turn";
          const at = typeof row.at === "number" && Number.isFinite(row.at) ? row.at : updatedAt;
          const turn = typeof row.turn === "number" && Number.isFinite(row.turn) ? row.turn : undefined;
          return note ? { at, kind, note, ...(turn !== undefined ? { turn } : {}) } : null;
        })
        .filter((item): item is GoalHistoryEntry => item !== null)
        .slice(-MAX_HISTORY_ENTRIES)
    : [];

  // 重启后不自动恢复执行，避免意外消费 token 或修改工作区；保留全部进度并转为已暂停。
  const wasActive = parsedStatus === "active";
  const elapsedMs = wasActive ? rawElapsed + Math.max(0, updatedAt - resumedAt) : rawElapsed;
  const status: GoalStatus = wasActive ? "paused" : parsedStatus;
  const existingNote = typeof data.progressNote === "string" && data.progressNote.trim() ? data.progressNote.trim() : undefined;

  return {
    id: typeof data.id === "string" && data.id.trim() ? data.id : makeId("goal", now),
    goal: goalText,
    ...(typeof data.criteria === "string" && data.criteria.trim() ? { criteria: data.criteria.trim() } : {}),
    status,
    turns,
    maxTurns,
    steps,
    progressNote: wasActive
      ? (existingNote ? `${existingNote}（重启后已自动暂停）` : "重启后已自动暂停，点击「继续」恢复执行")
      : existingNote,
    ...(typeof data.blockedReason === "string" && data.blockedReason.trim()
      ? { blockedReason: data.blockedReason.trim() }
      : {}),
    ...(typeof data.completionSummary === "string" && data.completionSummary.trim()
      ? { completionSummary: data.completionSummary.trim() }
      : {}),
    startedAt,
    resumedAt: undefined,
    pausedAt: wasActive
      ? now
      : typeof data.pausedAt === "number" && Number.isFinite(data.pausedAt)
        ? data.pausedAt
        : undefined,
    completedAt:
      typeof data.completedAt === "number" && Number.isFinite(data.completedAt)
        ? data.completedAt
        : undefined,
    updatedAt: wasActive ? now : updatedAt,
    elapsedMs,
    history: wasActive
      ? pushHistory(history, { at: now, kind: "paused", note: "应用重启后自动暂停", turn: turns })
      : history,
  };
}

/** 剥离围栏代码块，避免代码里的示例标记误触发 GOAL_COMPLETE / GOAL_BLOCKED。 */
export function stripFencedCodeBlocks(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/~~~[\s\S]*?~~~/g, "\n");
}

function mergeParsedSteps(parsed: GoalStep[], existing: GoalStep[]): GoalStep[] {
  if (parsed.length === 0) return existing;
  const existingByKey = new Map<string, GoalStep>();
  for (const step of existing) existingByKey.set(normalizeStepKey(step.text), step);
  return parsed.slice(0, MAX_STEPS).map((step) => {
    const prev = existingByKey.get(normalizeStepKey(step.text));
    return prev ? { ...step, id: prev.id } : step;
  });
}

function extractFallbackSummary(cleanText: string): string | undefined {
  const lines = cleanText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^\[?GOAL_(?:COMPLETE|BLOCKED|PROGRESS|STEPS)\b/i.test(line)) return false;
      if (/^[-*+]\s*\[[ xX✓✔]\]/.test(line)) return false;
      if (/^#{1,6}\s+/.test(line)) return false;
      return true;
    });
  if (lines.length === 0) return undefined;
  const candidate = lines[lines.length - 1]
    .replace(/^[-*+•]\s+/, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .trim();
  if (!candidate) return undefined;
  return candidate.length > 120 ? `${candidate.slice(0, 120)}…` : candidate;
}

export function parseGoalOutcome(assistantText: string, existingSteps: GoalStep[], now = Date.now()): GoalOutcome {
  const clean = stripFencedCodeBlocks(assistantText);

  let progressNote: string | undefined;
  const progressMatches = [...clean.matchAll(/(?:^|\n)\s*\[?GOAL_PROGRESS\]?\s*[:：]\s*(.+?)(?=\r?\n|$)/g)];
  if (progressMatches.length > 0) {
    const last = progressMatches[progressMatches.length - 1][1]?.trim();
    if (last) progressNote = last.replace(/\]$/, "").trim().slice(0, 180);
  }

  let parsedSteps: GoalStep[] | undefined;
  const stepsHeader = clean.match(/(?:^|\n)\s*\[?GOAL_STEPS\]?\s*[:：]?\s*\r?\n((?:[ \t]*(?:[-*+•]|\d+[.)、])\s*\[[ xX✓✔]\][^\r\n]*(?:\r?\n|$))+)/);
  if (stepsHeader && stepsHeader[1]) {
    const extracted = parseStepsText(stepsHeader[1], now);
    if (extracted.length > 0) {
      parsedSteps = mergeParsedSteps(extracted, existingSteps);
    }
  }

  const completeMatch = clean.match(/(?:^|\n)\s*\[?GOAL_COMPLETE\]?(?:\s*[:：-]\s*(.+?))?(?=\r?\n|$)/);
  if (completeMatch) {
    const rawSummary = completeMatch[1]?.replace(/\]$/, "").trim();
    const summary = rawSummary || progressNote || extractFallbackSummary(clean);
    const finalSteps = (parsedSteps ?? existingSteps).map((step) => ({ ...step, done: true }));
    return {
      kind: "complete",
      summary: summary?.slice(0, 220),
      progressNote: progressNote ?? summary?.slice(0, 180),
      steps: finalSteps.length > 0 ? finalSteps : undefined,
    };
  }

  const blockedMatch = clean.match(/(?:^|\n)\s*\[?GOAL_BLOCKED\s*[:：]\s*(.+?)\]?(?=\r?\n|$)/);
  if (blockedMatch && blockedMatch[1]?.trim()) {
    const reason = blockedMatch[1].trim().replace(/\]$/, "").trim().slice(0, 220);
    return {
      kind: "blocked",
      blockedReason: reason,
      progressNote: progressNote ?? `阻塞：${reason}`,
      ...(parsedSteps ? { steps: parsedSteps } : {}),
    };
  }

  return {
    kind: "continue",
    progressNote: progressNote ?? extractFallbackSummary(clean),
    ...(parsedSteps ? { steps: parsedSteps } : {}),
  };
}

export function computeGoalProgress(goal: SessionGoal): GoalProgress {
  const totalSteps = goal.steps.length;
  const doneSteps = goal.steps.filter((s) => s.done).length;
  const turnLabel = goal.maxTurns > 0
    ? tr("第 %{turn}/%{max} 轮", { turn: goal.turns, max: goal.maxTurns })
    : tr("第 %{turn} 轮", { turn: goal.turns });
  const stepLabel = totalSteps > 0 ? tr("%{done}/%{total} 步", { done: doneSteps, total: totalSteps }) : "";

  if (goal.status === "completed") {
    return {
      percent: 100,
      doneSteps: totalSteps > 0 ? totalSteps : doneSteps,
      totalSteps,
      turnLabel,
      stepLabel: totalSteps > 0 ? tr("%{done}/%{total} 步", { done: totalSteps, total: totalSteps }) : tr("已完成"),
      indeterminate: false,
    };
  }
  if (totalSteps > 0) {
    return {
      percent: Math.round((doneSteps / totalSteps) * 100),
      doneSteps,
      totalSteps,
      turnLabel,
      stepLabel,
      indeterminate: false,
    };
  }
  if (goal.maxTurns > 0) {
    const percent = goal.turns === 0 ? 4 : Math.min(95, Math.round((goal.turns / goal.maxTurns) * 100));
    return {
      percent,
      doneSteps: 0,
      totalSteps: 0,
      turnLabel,
      stepLabel: "",
      indeterminate: false,
    };
  }
  return {
    percent: goal.turns === 0 ? 6 : Math.min(88, 12 + goal.turns * 10),
    doneSteps: 0,
    totalSteps: 0,
    turnLabel,
    stepLabel: "",
    indeterminate: true,
  };
}

export function buildGoalPrompt(goal: SessionGoal, mode: "start" | "continue" | "restart"): string {
  const nextTurn = goal.turns + 1;
  const turnTag = goal.maxTurns > 0 ? `第 ${nextTurn}/${goal.maxTurns} 轮` : `第 ${nextTurn} 轮`;
  const lines: string[] = [];

  if (mode === "start") {
    lines.push(`[目标模式 · ${turnTag}]`);
    lines.push(`目标：${goal.goal}`);
  } else if (mode === "restart") {
    lines.push(`[目标模式 · 重新开始 · ${turnTag}]`);
    lines.push(`目标：${goal.goal}`);
  } else {
    lines.push(`[目标模式 · 自动继续 · ${turnTag}]`);
    lines.push(`目标：${goal.goal}`);
  }

  if (goal.criteria) {
    lines.push(`验收标准：${goal.criteria}`);
  }

  if (goal.steps.length > 0) {
    lines.push("当前步骤进度：");
    for (const step of goal.steps) {
      lines.push(`- [${step.done ? "x" : " "}] ${step.text}`);
    }
  }

  lines.push("");
  if (mode === "continue") {
    lines.push("请基于当前进展继续自主推进剩余未完成项，不要重复已完成的工作，并尽量用工具实测验证。");
  } else if (mode === "restart") {
    lines.push("请重新评估当前工作区现状，从头制定或刷新执行计划并开始推进目标。");
  } else {
    lines.push("请自主拆解并推进该目标，每完成关键步骤尽量通过工具验证，不要等待多余确认。");
  }

  lines.push(
    "回复末尾协议：",
    "- 可用 `GOAL_PROGRESS: <一句话进展>` 与 `GOAL_STEPS:`（`- [x]` / `- [ ]` 列表）更新进度；",
    "- 全部完成并验证通过时，末尾单独一行输出 `GOAL_COMPLETE: <简短总结>`；",
    "- 仅当确实需要用户决策、凭据或外部操作时，末尾单独一行输出 `GOAL_BLOCKED: <阻塞原因>`。",
  );

  return lines.join("\n");
}

export function transitionGoalOnTurnComplete(
  goal: SessionGoal,
  assistantText: string,
  now = Date.now(),
): { goal: SessionGoal; outcome: GoalOutcome } {
  const outcome = parseGoalOutcome(assistantText, goal.steps, now);
  const nextTurns = goal.turns + 1;
  const steps = outcome.steps ?? goal.steps;

  if (outcome.kind === "complete") {
    const elapsedMs = freezeElapsed(goal, now);
    const summary = outcome.summary || "目标已达成";
    return {
      outcome,
      goal: {
        ...goal,
        status: "completed",
        turns: nextTurns,
        steps,
        progressNote: outcome.progressNote ?? summary,
        completionSummary: summary,
        blockedReason: undefined,
        resumedAt: undefined,
        pausedAt: undefined,
        completedAt: now,
        updatedAt: now,
        elapsedMs,
        history: pushHistory(goal.history, {
          at: now,
          kind: "completed",
          note: summary,
          turn: nextTurns,
        }),
      },
    };
  }

  if (outcome.kind === "blocked") {
    const elapsedMs = freezeElapsed(goal, now);
    const reason = outcome.blockedReason || "需要你的进一步指示";
    return {
      outcome,
      goal: {
        ...goal,
        status: "blocked",
        turns: nextTurns,
        steps,
        progressNote: outcome.progressNote ?? `已阻塞：${reason}`,
        blockedReason: reason,
        resumedAt: undefined,
        pausedAt: now,
        updatedAt: now,
        elapsedMs,
        history: pushHistory(goal.history, {
          at: now,
          kind: "blocked",
          note: reason,
          turn: nextTurns,
        }),
      },
    };
  }

  if (goal.maxTurns > 0 && nextTurns >= goal.maxTurns) {
    const elapsedMs = freezeElapsed(goal, now);
    const note = outcome.progressNote || `已执行 ${nextTurns} 轮，达到轮次上限`;
    return {
      outcome,
      goal: {
        ...goal,
        status: "limit_reached",
        turns: nextTurns,
        steps,
        progressNote: note,
        blockedReason: undefined,
        resumedAt: undefined,
        pausedAt: now,
        updatedAt: now,
        elapsedMs,
        history: pushHistory(goal.history, {
          at: now,
          kind: "limit_reached",
          note: `达到最大轮次上限（${goal.maxTurns} 轮）`,
          turn: nextTurns,
        }),
      },
    };
  }

  const note = outcome.progressNote || `第 ${nextTurns} 轮完成，继续推进下一步…`;
  return {
    outcome,
    goal: {
      ...goal,
      status: "active",
      turns: nextTurns,
      steps,
      progressNote: note,
      blockedReason: undefined,
      updatedAt: now,
      history: pushHistory(goal.history, {
        at: now,
        kind: "turn",
        note,
        turn: nextTurns,
      }),
    },
  };
}

export function transitionGoalPause(
  goal: SessionGoal,
  reason = "已暂停，可随时继续或调整目标",
  now = Date.now(),
): SessionGoal {
  if (goal.status === "completed") return goal;
  const elapsedMs = freezeElapsed(goal, now);
  return {
    ...goal,
    status: "paused",
    progressNote: reason,
    resumedAt: undefined,
    pausedAt: now,
    updatedAt: now,
    elapsedMs,
    history: pushHistory(goal.history, {
      at: now,
      kind: "paused",
      note: reason,
      turn: goal.turns,
    }),
  };
}

export function transitionGoalResume(
  goal: SessionGoal,
  extraTurns?: number,
  now = Date.now(),
): SessionGoal {
  let maxTurns = goal.maxTurns;
  if (extraTurns !== undefined && extraTurns > 0 && maxTurns > 0) {
    maxTurns = Math.min(200, Math.max(maxTurns, goal.turns) + extraTurns);
  } else if (goal.status === "limit_reached" && maxTurns > 0 && goal.turns >= maxTurns) {
    maxTurns = Math.min(200, maxTurns + 5);
  }
  const resumeNote =
    goal.status === "limit_reached"
      ? `已扩展上限至 ${maxTurns} 轮并恢复执行`
      : goal.status === "blocked"
        ? "解除阻塞，恢复目标推进"
        : "已恢复目标模式";
  return {
    ...goal,
    status: "active",
    maxTurns,
    blockedReason: undefined,
    completionSummary: undefined,
    completedAt: undefined,
    pausedAt: undefined,
    resumedAt: now,
    updatedAt: now,
    progressNote: resumeNote,
    history: pushHistory(goal.history, {
      at: now,
      kind: "resumed",
      note: resumeNote,
      turn: goal.turns,
    }),
  };
}

export function transitionGoalRestart(goal: SessionGoal, now = Date.now()): SessionGoal {
  return {
    ...goal,
    status: "active",
    turns: 0,
    steps: goal.steps.map((step) => ({ ...step, done: false })),
    progressNote: "重新开始执行目标…",
    blockedReason: undefined,
    completionSummary: undefined,
    startedAt: now,
    resumedAt: now,
    pausedAt: undefined,
    completedAt: undefined,
    updatedAt: now,
    elapsedMs: 0,
    history: pushHistory(goal.history, {
      at: now,
      kind: "restarted",
      note: "重置进度并重新开始目标",
      turn: 0,
    }),
  };
}

export function transitionGoalComplete(
  goal: SessionGoal,
  summary = "已手动标记目标完成",
  now = Date.now(),
): SessionGoal {
  const elapsedMs = freezeElapsed(goal, now);
  return {
    ...goal,
    status: "completed",
    steps: goal.steps.map((step) => ({ ...step, done: true })),
    progressNote: summary,
    completionSummary: summary,
    blockedReason: undefined,
    resumedAt: undefined,
    pausedAt: undefined,
    completedAt: now,
    updatedAt: now,
    elapsedMs,
    history: pushHistory(goal.history, {
      at: now,
      kind: "completed",
      note: summary,
      turn: goal.turns,
    }),
  };
}

export function toggleGoalStep(goal: SessionGoal, stepId: string, now = Date.now()): SessionGoal {
  return {
    ...goal,
    steps: goal.steps.map((step) => (step.id === stepId ? { ...step, done: !step.done } : step)),
    updatedAt: now,
  };
}

export function addGoalStep(goal: SessionGoal, text: string, now = Date.now()): SessionGoal {
  const trimmed = text.trim();
  if (!trimmed || goal.steps.length >= MAX_STEPS) return goal;
  return {
    ...goal,
    steps: [...goal.steps, { id: makeId("step", now), text: trimmed.slice(0, 180), done: false }],
    updatedAt: now,
  };
}

export function removeGoalStep(goal: SessionGoal, stepId: string, now = Date.now()): SessionGoal {
  return {
    ...goal,
    steps: goal.steps.filter((step) => step.id !== stepId),
    updatedAt: now,
  };
}

export function parseGoalSlashCommand(text: string): GoalSlashCommand | null {
  const match = text.trim().match(/^\/goal(?:\s+([\s\S]*))?$/i);
  if (!match) return null;
  const rest = (match[1] ?? "").trim();
  if (!rest) return { action: "open" };
  const lower = rest.toLowerCase();
  if (lower === "pause" || lower === "暂停") return { action: "pause" };
  if (lower === "resume" || lower === "continue" || lower === "继续" || lower === "恢复") {
    return { action: "resume" };
  }
  if (lower === "restart" || lower === "reset" || lower === "重启" || lower === "重新开始") {
    return { action: "restart" };
  }
  if (lower === "clear" || lower === "off" || lower === "remove" || lower === "cancel" || lower === "清除" || lower === "取消") {
    return { action: "clear" };
  }
  if (lower === "status" || lower === "progress" || lower === "进度" || lower === "状态") {
    return { action: "status" };
  }
  const doneMatch = rest.match(/^(?:done|complete|finish|完成|结束)(?:\s+([\s\S]+))?$/i);
  if (doneMatch) {
    return { action: "complete", summary: doneMatch[1]?.trim() || undefined };
  }
  return { action: "start", goal: rest };
}

export function extractLastAssistantText(
  messages: Array<{ kind: string; blocks?: MessageBlock[]; text?: string }>,
): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.kind !== "assistant") continue;
    if (Array.isArray(msg.blocks) && msg.blocks.length > 0) {
      const parts = msg.blocks
        .filter(
          (block): block is Extract<MessageBlock, { type: "text" }> =>
            block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0,
        )
        .map((block) => block.text);
      if (parts.length > 0) return parts.join("\n").trim();
    }
    if (typeof msg.text === "string" && msg.text.trim()) return msg.text.trim();
  }
  return "";
}

export function goalStatusLabel(status: GoalStatus): string {
  switch (status) {
    case "active":
      return tr("目标进行中");
    case "paused":
      return tr("目标已暂停");
    case "blocked":
      return tr("目标已阻塞");
    case "limit_reached":
      return tr("已达轮次上限");
    case "completed":
      return tr("目标已完成");
  }
}
