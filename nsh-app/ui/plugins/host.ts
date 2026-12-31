import { computed, reduceMotion, setColorScheme, signal } from "nsh";
import { tr } from "../i18n";
import type { PideckApi, SettingsResponse } from "../api";
import { DEFAULT_THEME, normalizeThemeId, setFontFamilies, type ThemeId } from "../theme";
import { fetchSystemFonts } from "./systemFonts";
import type { FontTarget } from "./fontModel";
import {
  THEME_PLUGIN, canonicalPrefId, cleanAppearanceChoice, defaultAppearanceChoice,
  isAppearancePrefKey, migratePluginPrefs, preference, registerPlugins, resolveAppearance,
  resolvePlugins, type Channel, type PluginPrefs,
} from "./registry";

function sortFontNames(names: string[]): string[] {
  return [...new Set(names.filter((name) => typeof name === "string" && name.trim().length > 0))].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

/** One instance per workbench. Writes are ordered; a late settings.get never undoes a click. */
export function createPluginHost(
  api: Pick<PideckApi, "settingsUpdate">,
  report: (error: string) => void,
  listFonts: () => Promise<string[]> = fetchSystemFonts,
) {
  const catalog = signal(registerPlugins());
  const prefs = signal<PluginPrefs>({});
  const active = computed(() => resolvePlugins(catalog().plugins, prefs()));
  const theme = computed(() => active().theme);
  const scheme = () => theme() === "dark" ? "dark" as const : "light" as const;
  const level = (channel: Channel) => reduceMotion() ? "off" as const : active().motion[channel];
  const ready = signal(false);
  const error = signal("");
  const systemFonts = signal<string[]>([]);
  const fontsLoading = signal(false);
  const fontsError = signal("");
  // 字体面板状态放在 workbench 级：换字体触发 ShellBody 重挂时保留目标、展开与筛选状态。
  const fontTarget = signal<FontTarget>("sans");
  const fontPickerOpen = signal(false);
  const fontFilter = signal("");
  let lastLight: ThemeId = DEFAULT_THEME;
  let saved: PluginPrefs = {};
  let writing = false;
  let filesKey = "";
  setColorScheme("light");

  function apply(next: PluginPrefs) {
    const appearance = resolveAppearance(next);
    setFontFamilies(appearance.fontSans, appearance.fontMono);
    prefs.set(next);
    const selected = appearance.theme;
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
    const stored = migratePluginPrefs(res.settings.uiPluginPrefs ?? {});
    if (!stored[THEME_PLUGIN]) stored[THEME_PLUGIN] = { enabled: true, choice: normalizeThemeId(res.settings.theme) };
    saved = stored;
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
    const key = canonicalPrefId(id);
    if (isAppearancePrefKey(key)) {
      const current = prefs()[key];
      const rawChoice = choiceId ?? current?.choice ?? defaultAppearanceChoice(key);
      const choice = cleanAppearanceChoice(key, rawChoice);
      if (choice === null) return;
      apply({ ...prefs(), [key]: { enabled, choice } });
      void persist();
      return;
    }
    const plugin = catalog().plugins.find((item) => item.id === key);
    if (!plugin) return;
    const choice = choiceId ?? preference(plugin, prefs()).choice.id;
    if (!plugin.choices.some((item) => item.id === choice)) return;
    apply({ ...prefs(), [key]: { enabled, choice } });
    void persist();
  }

  async function loadFonts(refresh = false) {
    if (fontsLoading()) return;
    if (!refresh && systemFonts().length > 0) return;
    fontsLoading.set(true);
    try {
      const fonts = await listFonts();
      systemFonts.set(sortFontNames(fonts));
      fontsError.set("");
    } catch {
      fontsError.set(tr("读取系统已安装字体失败，可直接在下方输入字体族名称"));
    } finally {
      fontsLoading.set(false);
    }
  }

  const setTheme = (id: ThemeId) => configure(THEME_PLUGIN, true, normalizeThemeId(id));
  const toggleTheme = () => setTheme(theme() === "dark" ? lastLight : "dark");
  return {
    catalog, active, prefs, ready, error, level, load, configure, theme, scheme, setTheme, toggleTheme,
    systemFonts, fontsLoading, fontsError, loadFonts, fontTarget, fontPickerOpen, fontFilter,
  };
}
