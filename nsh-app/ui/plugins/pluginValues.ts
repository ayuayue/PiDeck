import { signal } from "nsh";
import type { PideckApi } from "../api";
import { tr } from "../i18n";
import { isPluginSettingValue } from "./contributions";
import type { Plugin } from "./registry";

export type FieldValues = Record<string, string | boolean>;
export type PluginValues = Record<string, FieldValues>;

export function createPluginValues(api: Pick<PideckApi, "settingsUpdate">, report: (message: string) => void) {
  const saved = signal<Record<string, FieldValues>>({});
  const pending = signal<Record<string, boolean>>({});
  const busy = (id: string) => pending()[id] === true;
  let loaded = false;

  function load(values?: Record<string, FieldValues>) {
    // A late settings.get or rescan must not roll back a successful local save.
    if (loaded) return;
    loaded = true;
    saved.set(values ?? {});
  }

  function get(plugin: Plugin): FieldValues {
    const source = saved()[plugin.id];
    const result: FieldValues = {};
    for (const field of plugin.contributes?.settings ?? []) {
      const value = source?.[field.id];
      result[field.id] = isPluginSettingValue(field, value) ? value : field.default;
    }
    return result;
  }

  async function save(plugin: Plugin, values: FieldValues): Promise<boolean> {
    const { id } = plugin;
    const fields = plugin.contributes?.settings;
    if (!loaded || busy(id) || !fields?.length || !values || typeof values !== "object" || Array.isArray(values)) return false;
    const next: FieldValues = {};
    for (const [key, value] of Object.entries(values)) {
      const field = fields.find(item => item.id === key);
      if (!field || !isPluginSettingValue(field, value)) return false;
      next[key] = value;
    }
    pending.set({ ...pending(), [id]: true });
    try {
      if (!(await api.settingsUpdate({ uiPluginValues: { [id]: next } })).ok) throw Error();
      const updated = { ...saved() };
      if (Object.keys(next).length) updated[id] = next;
      else delete updated[id];
      saved.set(updated);
      return true;
    } catch {
      report(tr("插件设置保存失败"));
      return false;
    } finally {
      pending.set({ ...pending(), [id]: false });
    }
  }

  return { load, get, save, busy };
}
