import { isSelectedSessionReadOnly } from "../sessionAccess";
import type { Workbench } from "../workbench";
import type { PluginSurface } from "./actions";
import { validFormValue, type PluginForm } from "./contributions";
import type { FieldValues } from "./pluginValues";
import { preference } from "./registry";

export function pluginFormScope(wb: Workbench) {
  return JSON.stringify([wb.view(), wb.selectedProjectId(), wb.selectedSessionId()]);
}

export function composePluginForm(prefix: string, form: PluginForm, values: FieldValues): string | null {
  const lines = [prefix];
  for (const field of form.fields) {
    const value = values[field.id];
    if (!validFormValue(field, value)) return null;
    if (typeof value === "boolean") {
      if (value) lines.push(field.label);
    } else if (value.trim()) lines.push(`${field.label}：${value}`);
    else if (field.required) return null;
  }
  return lines.join("\n");
}

export function formTargetReady(wb: Workbench) {
  const project = wb.selectedProject();
  if (!project || project.id !== wb.selectedProjectId() || (project.exists === false && project.kind !== "chat")) return false;
  if (wb.view() !== "session") return !wb.selectedSessionId() && (wb.view() === "home" || wb.view() === "new");
  const session = wb.selectedSession();
  return !!session && session.id === wb.selectedSessionId() && session.projectId === project.id && !isSelectedSessionReadOnly(wb);
}

export function formPrefix(surface: PluginSurface, form: PluginForm) {
  const action = surface.plugin.contributes?.commands.find(c => c.id === form.command)?.action;
  return action?.type === "composer.insert" ? action.text : null;
}

export async function appendPluginForm(wb: Workbench, surface: PluginSurface, form: PluginForm, scope: string, values: FieldValues) {
  const { plugin, page } = surface;
  const host = wb.plugins;
  const active = () => host.catalog().plugins.includes(plugin) && plugin.permissions?.includes("composer.insert") &&
    preference(plugin, host.profiles.effective()).enabled && plugin.contributes?.pages.includes(page) && page.content.includes(form);
  const prefix = formPrefix(surface, form);
  if (!prefix || !active() || host.extensions.surface() !== surface || scope !== pluginFormScope(wb) || !formTargetReady(wb)) return false;
  const text = composePluginForm(prefix, form, values);
  if (!text) return false;
  if (wb.view() === "home") {
    // Starting a draft closes the page itself. Only continue in that project's new draft.
    const project = wb.selectedProjectId();
    if (!await wb.startNewSession() || wb.view() !== "new" || project !== wb.selectedProjectId() ||
        !formTargetReady(wb) || !active() || host.extensions.surface() !== (surface.mode === "page" ? null : surface)) return false;
  }
  const draft = wb.draft();
  wb.draft.set(draft + (draft && !draft.endsWith("\n") ? "\n" : "") + text);
  host.extensions.close();
  return true;
}
