import type { MemoryPageRequest, MemoryState, PideckApi } from "../ui/api";
import { preview, week } from "../ui/schedules";

let next = 1;
let state: MemoryState = {
  enabled: false, learn: true, items: [],
  review: { enabled: false, time: "03:00", model: null, pending: 2, running: false,
    nextAt: null, lastAt: null, lastResult: null, added: 0, error: null },
};
const nextAt = (time: string) => preview({ kind: "weekly", days: week, time }, Date.now());

export function memoryPage(state: MemoryState, page?: MemoryPageRequest): MemoryState {
  if (!page) return state;
  const items = state.items.filter(m => m.content.toLowerCase().includes(page.term) || page.projects.includes(m.project));
  const pages = Math.max(1, Math.ceil(items.length / 20));
  const index = Math.min(page.index, pages - 1);
  return { ...state, items: items.slice(index * 20, index * 20 + 20),
    page: { index, pages, matched: items.length, total: state.items.length } };
}

export const fixtureMemory: PideckApi["memory"] = async action => {
  const { review } = state;
  switch (action.action) {
    case "previewLegacy":
    case "importLegacy": {
      const entries = [
        { id: "old1", project: "p1", file: "MEMORY.md", content: "构建前先运行 pnpm lint" },
        { id: "old2", project: "", file: "USER.md", content: "答复优先使用中文" },
      ].filter(e => !state.items.some(m => m.content === e.content && m.project === e.project));
      const selected = action.action === "importLegacy" ? entries.filter(e => action.ids.includes(e.id)) : [];
      const imported = selected.map(e => ({ id: next++, project: e.project, content: e.content,
        source: "legacy:" + e.file, updated: Date.now(), pinned: false, expires: null }));
      state = { ...state, items: [...imported, ...state.items] };
      return { ...memoryPage(state, action.page), legacy: { entries, duplicates: 2 - entries.length, invalid: 1, unmatched: 1, imported: imported.length } };
    }
    case "configure":
      state = { ...state, enabled: action.enabled, learn: action.learn,
        review: { ...review, nextAt: action.enabled && review.enabled ? nextAt(review.time) : null } };
      break;
    case "configureReview": {
      const { enabled, model, time } = action;
      const slot = nextAt(time);
      if (enabled && (!state.enabled || !model?.provider || !model.id || !slot)) throw new Error("回顾配置无效");
      state = { ...state, review: { ...review, enabled, model, time, nextAt: enabled ? slot : null } };
      break;
    }
    case "runReview":
      if (!state.enabled || !review.enabled || !review.model || review.running) throw new Error("无法启动回顾");
      state = { ...state, review: { ...review, running: true } };
      break;
    case "list": {
      // Finish only on a subsequent snapshot, so the UI has to refresh to see the result.
      if (!review.running) break;
      const updated = Date.now();
      const learned = { id: next++, project: "", content: "提交前运行 pnpm lint", source: "review",
        session: "fixture-private-session", updated, pinned: false, expires: null };
      state = { ...state, items: review.pending ? [learned, ...state.items] : state.items,
        review: { ...review, running: false, pending: 0, lastAt: updated,
          lastResult: review.pending ? "learned" : "empty", added: review.pending ? 1 : 0 } };
      break;
    }
    case "save": {
      const { project, pinned, temporary } = action;
      const content = action.content.trim().replace(/\s+/g, " ");
      const key = (value: string) => value.toLowerCase().replace(/[。.！!]+$/, "");
      const rest = state.items.filter(item => item.id !== action.id);
      if (rest.some(item => item.project === project && key(item.content) === key(content))) throw new Error("此范围已有相同记忆");
      const updated = Date.now();
      const item = { id: action.id ?? next++, project, content, pinned, source: "manual", updated, expires: temporary ? updated + 604800000 : null };
      state = { ...state, items: [item, ...rest] };
      break;
    }
    case "delete":
      state = { ...state, items: state.items.filter(item => item.id !== action.id) };
  }
  return memoryPage(state, action.page);
};
