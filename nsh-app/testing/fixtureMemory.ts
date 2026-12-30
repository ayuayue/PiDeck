import type { MemoryState, PideckApi } from "../ui/api";

let next = 1;
let state: MemoryState = { enabled: false, learn: true, items: [] };
export const fixtureMemory: PideckApi["memory"] = async action => {
  switch (action.action) {
    case "configure":
      state = { ...state, enabled: action.enabled, learn: action.learn };
      break;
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
  return state;
};
