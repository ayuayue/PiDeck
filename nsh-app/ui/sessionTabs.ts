/**
 * 会话多 Tab 栏纯逻辑（对齐原版 PiDeck 的固定 / 分组 / 排序 / 切换语义）。
 *
 * 不变量：
 * - `tabs` 始终保持 `[...pinnedTabs, ...normalTabs]`（固定 Tab 始终前置）；
 * - 显示顺序由 `buildSessionTabEntries` 决定：固定 Tab 平铺在前，普通 Tab 按所属项目聚拢
 *   （组顺序按该组首个 Tab 出现顺序，组内按打开顺序），无项目归属的 Tab 平铺；
 * - 渲染、Ctrl+Tab 循环切换、关闭当前 Tab 后的回退目标，均消费同一份显示顺序。
 */

// 草稿只在标签栏有身份，不能把它当成后端会话传给历史、重命名等接口。
const DRAFT_PREFIX = "\0draft:";
export const draftTabId = (projectId: string) => DRAFT_PREFIX + projectId;
export const draftTabProject = (id: string) => id.startsWith(DRAFT_PREFIX) ? id.slice(DRAFT_PREFIX.length) : undefined;

export type SessionTabEntry =
  | { kind: "tab"; sessionId: string }
  | { kind: "project"; projectId: string; sessionIds: string[] };

/** 打开会话 Tab：已在列表保持不变；否则追加到普通区末尾。 */
export function openSessionTab(
  tabs: readonly string[],
  pinned: readonly string[],
  sessionId: string,
): string[] {
  if (!sessionId || tabs.includes(sessionId)) return tabs as string[];
  const pinnedList = tabs.filter((id) => pinned.includes(id));
  const normalList = tabs.filter((id) => !pinned.includes(id));
  return [...pinnedList, ...normalList, sessionId];
}

/** 关闭指定会话 Tab（同时清理固定标记）。 */
export function closeSessionTabs(
  tabs: readonly string[],
  pinned: readonly string[],
  idsToClose: readonly string[],
): { tabs: string[]; pinned: string[] } {
  if (idsToClose.length === 0) return { tabs: [...tabs], pinned: [...pinned] };
  const drop = new Set(idsToClose);
  return {
    tabs: tabs.filter((id) => !drop.has(id)),
    pinned: pinned.filter((id) => !drop.has(id)),
  };
}

/** 关闭除目标外的全部 Tab（与原版 PiDeck 一致）。 */
export function closeOtherSessionTabs(
  tabs: readonly string[],
  pinned: readonly string[],
  keepId: string,
): { tabs: string[]; pinned: string[] } {
  const nextTabs = tabs.filter((id) => id === keepId);
  return {
    tabs: nextTabs,
    pinned: pinned.filter((id) => id === keepId && nextTabs.includes(id)),
  };
}

/** 切换固定状态：固定后移至固定区末尾；取消固定后移至普通区开头（紧跟固定区）。 */
export function togglePinSessionTab(
  tabs: readonly string[],
  pinned: readonly string[],
  sessionId: string,
): { tabs: string[]; pinned: string[] } {
  if (!tabs.includes(sessionId)) return { tabs: [...tabs], pinned: [...pinned] };
  const isPinned = pinned.includes(sessionId);
  const nextPinned = isPinned ? pinned.filter((id) => id !== sessionId) : [...pinned, sessionId];
  const rest = tabs.filter((id) => id !== sessionId);
  const pinnedRest = rest.filter((id) => nextPinned.includes(id));
  const normalRest = rest.filter((id) => !nextPinned.includes(id));
  const nextTabs = isPinned
    ? [...pinnedRest, sessionId, ...normalRest]
    : [...pinnedRest, sessionId, ...normalRest];
  return { tabs: nextTabs, pinned: nextPinned };
}

/** 构建 Tab 栏显示单元：固定 Tab 平铺前置，普通 Tab 按项目聚拢。 */
export function buildSessionTabEntries(
  tabs: readonly string[],
  pinned: readonly string[],
  projectOf: (sessionId: string) => string | undefined,
): SessionTabEntry[] {
  const pinnedSet = new Set(pinned);
  const groupsByProject = new Map<string, string[]>();

  for (const sessionId of tabs) {
    if (pinnedSet.has(sessionId)) continue;
    const projectId = projectOf(sessionId);
    if (!projectId) continue;
    const list = groupsByProject.get(projectId);
    if (list) list.push(sessionId);
    else groupsByProject.set(projectId, [sessionId]);
  }

  const entries: SessionTabEntry[] = [];
  const emitted = new Set<string>();
  for (const sessionId of tabs) {
    if (emitted.has(sessionId)) continue;
    if (pinnedSet.has(sessionId)) {
      entries.push({ kind: "tab", sessionId });
      emitted.add(sessionId);
      continue;
    }
    const projectId = projectOf(sessionId);
    const group = projectId ? groupsByProject.get(projectId) : undefined;
    if (projectId && group) {
      const members = group.filter((id) => !emitted.has(id));
      for (const id of members) emitted.add(id);
      entries.push({ kind: "project", projectId, sessionIds: members });
      continue;
    }
    entries.push({ kind: "tab", sessionId });
    emitted.add(sessionId);
  }
  return entries;
}

/** 把显示单元展平为屏幕上的 Tab 顺序。 */
export function flattenSessionTabEntries(entries: readonly SessionTabEntry[]): string[] {
  const order: string[] = [];
  for (const entry of entries) {
    if (entry.kind === "tab") order.push(entry.sessionId);
    else order.push(...entry.sessionIds);
  }
  return order;
}

/** Ctrl+Tab / Ctrl+Shift+Tab 按显示顺序循环切换 Tab；不足 2 个返回 null。 */
export function cycleSessionTab(
  displayOrder: readonly string[],
  currentSessionId: string | null | undefined,
  direction: 1 | -1,
): string | null {
  if (displayOrder.length < 2) return null;
  const index = currentSessionId ? displayOrder.indexOf(currentSessionId) : -1;
  if (index === -1) return direction === 1 ? displayOrder[0] : (displayOrder[displayOrder.length - 1] ?? null);
  return displayOrder[(index + direction + displayOrder.length) % displayOrder.length] ?? null;
}

/** 关闭当前 Tab 后按显示顺序选出相邻回退 Tab（优先同位置右侧，否则左侧）。 */
export function pickFallbackTabAfterClose(
  displayOrder: readonly string[],
  closingIds: readonly string[],
  activeId: string | null | undefined,
): string | null {
  if (!activeId) return null;
  const closing = new Set(closingIds);
  if (!closing.has(activeId)) return activeId;
  const remaining = displayOrder.filter((id) => !closing.has(id));
  if (remaining.length === 0) return null;
  const oldIndex = displayOrder.indexOf(activeId);
  return remaining[Math.min(Math.max(oldIndex, 0), remaining.length - 1)] ?? null;
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function moveBlockRelative(
  order: readonly string[],
  moving: readonly string[],
  anchorId: string,
  position: "before" | "after",
): string[] {
  const movingSet = new Set(moving);
  const rest = order.filter((id) => !movingSet.has(id));
  const index = rest.indexOf(anchorId);
  if (index === -1) return [...rest, ...moving];
  const at = index + (position === "after" ? 1 : 0);
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

/**
 * 按显示顺序拖拽排序（对齐原版 `reorderSessionTabsByDisplayOrder`）：
 * - 同项目分组内拖拽：移动单个 Tab；
 * - 跨项目拖拽：整组挪到目标组外缘，避免改底层数组但画面不动；
 * - 固定区 ↔ 普通区交叉拖拽：同步切换固定状态；
 * - 显示顺序无变化时返回 null。
 */
export function reorderSessionTabsByDisplayOrder(
  tabs: readonly string[],
  pinned: readonly string[],
  projectOf: (sessionId: string) => string | undefined,
  sourceId: string,
  targetId: string,
  position: "before" | "after",
): { tabs: string[]; pinned: string[] } | null {
  if (sourceId === targetId) return null;
  const display = flattenSessionTabEntries(buildSessionTabEntries(tabs, pinned, projectOf));
  if (!display.includes(sourceId) || !display.includes(targetId)) return null;

  const sourcePinned = pinned.includes(sourceId);
  const targetPinned = pinned.includes(targetId);
  const nextPinned =
    sourcePinned === targetPinned
      ? [...pinned]
      : sourcePinned
        ? pinned.filter((id) => id !== sourceId)
        : [...pinned, sourceId];

  const blockOf = (sessionId: string): string[] | null => {
    if (pinned.includes(sessionId)) return null;
    const projectId = projectOf(sessionId);
    if (!projectId) return null;
    const members = display.filter((id) => !pinned.includes(id) && projectOf(id) === projectId);
    return members.length > 1 ? members : null;
  };

  let moving: string[] = [sourceId];
  let anchorId = targetId;

  if (sourcePinned === targetPinned && !sourcePinned) {
    const sourceBlock = blockOf(sourceId);
    const targetBlock = blockOf(targetId);
    const sameProject =
      !!projectOf(sourceId) && projectOf(sourceId) === projectOf(targetId);
    if (!sameProject) {
      if (sourceBlock) moving = sourceBlock;
      if (targetBlock) {
        anchorId = position === "before" ? targetBlock[0] : targetBlock[targetBlock.length - 1];
      }
    }
  }

  const moved = moveBlockRelative(display, moving, anchorId, position);
  const nextPinnedOrder = moved.filter((id) => nextPinned.includes(id));
  const nextNormalOrder = moved.filter((id) => !nextPinned.includes(id));
  const candidateTabs = [...nextPinnedOrder, ...nextNormalOrder];
  const candidateDisplay = flattenSessionTabEntries(
    buildSessionTabEntries(candidateTabs, nextPinnedOrder, projectOf),
  );
  if (sameOrder(candidateDisplay, display) && sameOrder(nextPinnedOrder, pinned)) {
    return null;
  }
  return { tabs: candidateTabs, pinned: nextPinnedOrder };
}
