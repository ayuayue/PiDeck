import { signal } from "nsh";
import type { TurnFileChange } from "./timelineModel";
import type { EditorPaneTab } from "./workbench";

type DiffTab = {
  id: string;
  name: string;
  displayPath: string;
} & (
  | { kind: "git"; hash: string | null; path: string }
  | { kind: "turn"; files: TurnFileChange[]; index: number }
);

type PaneItem = EditorPaneTab | DiffTab;

export function isEditorTabDirty(tab: PaneItem): boolean {
  return !tab.kind && tab.writable && tab.content !== tab.savedContent;
}

export function createEditorPaneState() {
  const open = signal(false);
  const tabs = signal<PaneItem[]>([]);
  const activeId = signal<string | null>(null);
  const wordWrap = signal(true);
  const activeTab = (): PaneItem | null =>
    tabs().find((tab) => tab.id === activeId()) ?? tabs()[0] ?? null;
  const saving = () => tabs().some((tab) => !tab.kind && tab.saving);

  function openDiff(tab: DiffTab) {
    const current = tabs();
    tabs.set(current.some((t) => t.id === tab.id)
      ? current.map((t) => t.id === tab.id ? tab : t)
      : [...current, tab]);
    activeId.set(tab.id);
    open.set(true);
  }

  function openGitDiff(path: string, hash: string | null = null) {
    const name = path.split("/").pop() || "全部更改";
    openDiff({ kind: "git", id: `git:${hash ?? "worktree"}:${path}`, hash, path,
      name: `${name} · ${hash ? hash.slice(0, 7) : "Git"}`, displayPath: path || hash || name });
  }

  function openTurnDiff(id: string, files: TurnFileChange[], index: number) {
    const file = files[index];
    if (!file) return;
    openDiff({ kind: "turn", id, files, index, name: `${file.label} · 本轮`, displayPath: file.path });
  }

  function closeAll(discardChanges = false): boolean {
    const current = tabs();
    if (saving()) return false;
    if (!discardChanges && current.some(isEditorTabDirty)) return false;
    activeId.set(null);
    tabs.set([]);
    open.set(false);
    return true;
  }

  return { open, tabs, activeId, activeTab, wordWrap, saving, openGitDiff, openTurnDiff, closeAll };
}
