import { computed, signal } from "nsh";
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

export function createExtensions(plugins: () => Plugin[], prefs: () => PluginPrefs) {
  const surface = signal<PluginSurface | null>(null);
  const commands = computed(() => {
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
  const at = (location: Location) => computed(() => commands().filter(c => c.locations.includes(location)));
  const locations = { sidebar: at("sidebar"), palette: at("palette"), composer: at("composer"), message: at("message"), messageMenu: at("messageMenu") };
  function close(mode?: PluginSurface["mode"]) {
    if (!mode || surface()?.mode === mode) surface.set(null);
  }
  return { surface, locations, close };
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
    host.extensions.surface.set({ plugin, mode, page });
    if (mode === "panel") wb.drawerOpen.set(true);
  }
}
