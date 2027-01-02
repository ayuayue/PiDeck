import { computed, platform, signal } from "nsh";
import type { WorkspaceProfileItem } from "./profiles";
import { tr } from "../i18n";
import { isSelectedSessionReadOnly } from "../sessionAccess";
import type { Workbench } from "../workbench";
import type { Location, PluginCommand, PluginPage } from "./contributions";
import { preference, type Plugin, type PluginPrefs } from "./registry";

export interface PluginSurface {
  mode: "page" | "panel";
  plugin: Plugin;
  page: PluginPage;
}

export function shortcutLabel(shortcut: string) {
  return (platform.os === "macos" ? "⌘⌥" : "Ctrl+Alt+") + shortcut.slice(-1).toUpperCase();
}

export function orderSidebar<T extends { key: string }>(entries: T[], order: string[] = []) {
  if (!order.length) return entries;
  const ranks = new Map(order.map((key, i) => [key, i]));
  return [...entries].sort((a, b) => (ranks.get(a.key) ?? order.length) - (ranks.get(b.key) ?? order.length));
}

export function createExtensions(plugins: () => Plugin[], prefs: () => PluginPrefs,
  profile: () => WorkspaceProfileItem) {
  const surface = signal<PluginSurface | null>(null);
  const candidates = computed(() => {
    const entries = [] as (PluginCommand & { key: string; pluginName: string; plugin: Plugin })[];
    for (const plugin of plugins()) {
      if (!plugin.contributes) continue;
      const { enabled, choice } = preference(plugin, prefs());
      if (!enabled) continue;
      for (const command of plugin.contributes.commands) {
        if (choice.commands && !choice.commands.includes(command.id)) continue;
        entries.push({ ...command, plugin, key: `${plugin.id}:${command.id}`, pluginName: plugin.name });
      }
    }
    return entries.sort((a, b) => a.order - b.order);
  });
  // The editor previews its draft, including plugins just unmuted but not saved yet.
  const sidebarCandidates = computed(() => candidates().filter(c => c.locations.includes("sidebar")));
  const commands = computed(() => {
    const muted = new Set(profile().muted);
    return candidates().filter(c => !muted.has(c.plugin.id));
  });
  const at = (location: Location) => computed(() => commands().filter(c => c.locations.includes(location)));
  const enabledSidebar = at("sidebar");
  const sidebar = computed(() => {
    const { sidebarOrder, sidebarHidden } = profile();
    const hidden = new Set(sidebarHidden);
    return orderSidebar(enabledSidebar().filter(c => !hidden.has(c.key)), sidebarOrder);
  });
  const locations = { sidebar, palette: at("palette"), composer: at("composer"), message: at("message"), messageMenu: at("messageMenu") };
  // No first-wins: conflicting shortcuts remain discoverable but dispatch neither command.
  const shortcuts = computed(() => {
    const keys = new Map<string, string | null>();
    const visible = new Set(profile().sidebar ? sidebar().map(c => c.key) : []);
    for (const c of commands()) {
      if (!c.shortcut || (!c.locations.includes("palette") && !visible.has(c.key))) continue;
      keys.set(c.shortcut, keys.has(c.shortcut) ? null : c.key);
    }
    return keys;
  });
  const activeShortcut = (c: { key: string; shortcut?: string }) =>
    c.shortcut && shortcuts().get(c.shortcut) === c.key ? c.shortcut : undefined;
  function close(mode?: PluginSurface["mode"]) {
    if (!mode || surface()?.mode === mode) surface.set(null);
  }
  return { surface, locations, sidebarCandidates, shortcuts, activeShortcut, close };
}

export function pluginActions(wb: Workbench, location: Location) {
  return wb.plugins.extensions.locations[location]();
}

// Always resolve against the live catalog, not a callback captured before a rescan.
export async function runPluginAction(wb: Workbench, key: string) {
  const [id, commandId] = key.split(":");
  const host = wb.plugins;
  const plugin = host.catalog().plugins.find(item => item.id === id);
  const command = plugin?.contributes?.commands.find(item => item.id === commandId);
  if (!plugin?.contributes || !command || !preference(plugin, host.profiles.effective()).enabled) return;
  const action = command.action;
  if (action.type === "composer.insert") {
    // A form's private command can only be submitted via its preview.
    if (plugin.contributes.pages.some(page => page.content.some(block => block.type === "form" && block.command === command.id))) return;
    if (isSelectedSessionReadOnly(wb) || (wb.view() === "session" && !wb.selectedSession())) {
      wb.showToast(tr("只读会话无法插入草稿"), "danger");
      return;
    }
    if (wb.view() === "home") {
      const project = wb.selectedProjectId();
      if (!await wb.startNewSession() || project !== wb.selectedProjectId() || wb.view() !== "new" ||
          !host.catalog().plugins.includes(plugin) || !preference(plugin, host.profiles.effective()).enabled) return;
    }
    const lines = [action.text];
    if (action.settings?.length) {
      const values = host.values.get(plugin);
      for (const id of action.settings) {
        const value = values[id];
        if (value === true) {
          const field = plugin.contributes.settings?.find(item => item.id === id);
          if (field) lines.push(field.label);
        } else if (value) lines.push(value);
      }
    }
    const draft = wb.draft();
    wb.draft.set(draft + (draft && !draft.endsWith("\n") ? "\n" : "") + lines.join("\n"));
    host.extensions.close("page");
  } else if (action.type === "drawer.open") {
    host.extensions.close();
    wb.setDrawerTab(action.tab);
    wb.drawerOpen.set(true);
  } else {
    const page = plugin.contributes.pages.find(item => item.id === action.page);
    if (!page) return;
    const mode = action.type === "page.open" ? "page" : "panel";
    const open = host.extensions.surface();
    if (open?.page !== page || open.mode !== mode) host.extensions.surface.set({ plugin, mode, page });
    if (mode === "panel") wb.drawerOpen.set(true);
  }
}
