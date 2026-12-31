import { computed, reduceMotion, setColorScheme, signal } from "nsh";
import { tr } from "../i18n";
import type { PideckApi, SettingsResponse } from "../api";
import { DEFAULT_THEME, normalizeThemeId, type ThemeId } from "../theme";
import { preference, registerPlugins, resolvePlugins, THEME_PLUGIN, type Channel, type PluginPrefs } from "./registry";

/** One instance per workbench. Writes are ordered; a late settings.get never undoes a click. */
export function createPluginHost(api: Pick<PideckApi, "settingsUpdate">, report: (error: string) => void) {
  const catalog = signal(registerPlugins());
  const prefs = signal<PluginPrefs>({});
  const active = computed(() => resolvePlugins(catalog().plugins, prefs()));
  const theme = computed(() => active().theme);
  const scheme = () => theme() === "dark" ? "dark" as const : "light" as const;
  const level = (channel: Channel) => reduceMotion() ? "off" as const : active().motion[channel];
  const ready = signal(false);
  const error = signal("");
  let lastLight: ThemeId = DEFAULT_THEME;
  let saved: PluginPrefs = {};
  let writing = false;
  let filesKey = "";
  setColorScheme("light");

  function apply(next: PluginPrefs) {
    prefs.set(next);
    const selected = normalizeThemeId(next[THEME_PLUGIN]?.choice);
    if (selected !== "dark") lastLight = selected;
    setColorScheme(scheme());
  }

  function load(res: Pick<SettingsResponse, "uiPlugins"> & { settings: Pick<SettingsResponse["settings"], "uiPluginPrefs" | "theme"> }) {
    const key = JSON.stringify(res.uiPlugins ?? null);
    if (key !== filesKey) {
      filesKey = key;
      catalog.set(registerPlugins(res.uiPlugins));
    }
    if (ready()) return;
    const stored = res.settings.uiPluginPrefs ?? {};
    saved = { [THEME_PLUGIN]: { enabled: true, choice: normalizeThemeId(res.settings.theme) }, ...stored };
    const pending = prefs();
    apply({ ...saved, ...pending });
    ready.set(true);
    if (Object.keys(pending).length) void persist();
  }

  async function persist() {
    if (!ready() || writing) return;
    writing = true;
    // Coalesce changes during a write; rollback only if no newer snapshot supersedes it.
    while (true) {
      const next = prefs();
      try {
        const result = await api.settingsUpdate({ theme: theme(), uiPluginPrefs: next });
        if (!result.ok) throw Error();
        saved = next;
        error.set("");
      } catch {
        if (prefs() === next) {
          apply(saved);
          error.set(tr("插件偏好保存失败，已恢复上次保存的配置"));
          report(error());
          break;
        }
      }
      if (prefs() === next) break;
    }
    writing = false;
  }

  function configure(id: string, enabled: boolean, choiceId?: string) {
    const plugin = catalog().plugins.find((item) => item.id === id);
    if (!plugin) return;
    const choice = choiceId ?? preference(plugin, prefs()).choice.id;
    if (!plugin.choices.some((item) => item.id === choice)) return;
    apply({ ...prefs(), [id]: { enabled, choice } });
    void persist();
  }
  const setTheme = (id: ThemeId) => configure(THEME_PLUGIN, true, normalizeThemeId(id));
  const toggleTheme = () => setTheme(theme() === "dark" ? lastLight : "dark");
  return { catalog, active, prefs, ready, error, level, load, configure, theme, scheme, setTheme, toggleTheme };
}
