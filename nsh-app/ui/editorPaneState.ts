import { signal } from "nsh";
import type { EditorPaneTab } from "./workbench";

export function isEditorTabDirty(tab: EditorPaneTab): boolean {
  return tab.writable && tab.content !== tab.savedContent;
}

export function createEditorPaneState() {
  const open = signal(false);
  const tabs = signal<EditorPaneTab[]>([]);
  const activeId = signal<string | null>(null);
  const wordWrap = signal(true);
  const activeTab = (): EditorPaneTab | null =>
    tabs().find((tab) => tab.id === activeId()) ?? tabs()[0] ?? null;

  function closeAll(discardChanges = false): boolean {
    const current = tabs();
    if (current.some((tab) => tab.saving)) return false;
    if (!discardChanges && current.some(isEditorTabDirty)) return false;
    activeId.set(null);
    tabs.set([]);
    open.set(false);
    return true;
  }

  return { open, tabs, activeId, activeTab, wordWrap, closeAll };
}
