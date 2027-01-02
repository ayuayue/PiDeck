import { computed, reduceMotion, setColorScheme, signal } from "nsh";
import { tr } from "../i18n";
import type { PideckApi, SettingsResponse } from "../api";
import { DEFAULT_THEME, normalizeThemeId, setFontFamilies, type ThemeId } from "../theme";
import { fetchSystemFonts } from "./systemFonts";
import type { FontTarget } from "./fontModel";
import { createPluginValues } from "./pluginValues";
import { createExtensions } from "./actions";
import { createProfiles } from "./profiles";
import { createAiPluginHost } from "./aiWorkflows";
import {
  BACKGROUND_PLUGIN, THEME_PLUGIN, canonicalPrefId, cleanAppearanceChoice, defaultAppearanceChoice,
  isAppearancePrefKey, migratePluginPrefs, preference, registerPlugins, resolveAppearance,
  resolvePlugins, type Channel, type Plugin, type PluginPrefs,
} from "./registry";

function sortFontNames(names: string[]): string[] {
  return [...new Set(names.filter((name) => typeof name === "string" && name.trim().length > 0))].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

/** One instance per workbench. Writes are ordered; a late settings.get never undoes a click. */
export function createPluginHost(
  api: Pick<PideckApi, "settingsUpdate" | "readLocalImage">,
  report: (error: string) => void,
  listFonts: () => Promise<string[]> = fetchSystemFonts,
) {
  const catalog = signal(registerPlugins());
  const prefs = signal<PluginPrefs>({});
  const plugins = () => catalog().plugins;
  const values = createPluginValues(api, report);
  const profiles = createProfiles(plugins, prefs, () => extensions.close(), api, message => {
    error.set(message);
    if (message) report(message);
  });
  const extensions = createExtensions(plugins, prefs, profiles.current);
  const ai = createAiPluginHost(api, report);
  const active = computed(() => resolvePlugins(plugins(), profiles.effective()));
  const theme = computed(() => active().theme);
  const scheme = () => theme() === "dark" ? "dark" as const : "light" as const;
  const level = (channel: Channel) => reduceMotion() ? "off" as const : active().motion[channel];
  const ready = signal(false);
  const error = signal("");
  const backgroundSrc = signal("");
  const backgroundLoading = signal(false);
  const backgroundError = signal(false);
  let backgroundRequest = 0;
  let loadedBackgroundPath = "";
  const systemFonts = signal<string[]>([]);
  const fontsLoading = signal(false);
  const fontsError = signal("");
  // 字体面板状态放在 workbench 级：换字体触发 ShellBody 重挂时保留目标、展开与筛选状态。
  const fontTarget = signal<FontTarget>("sans");
  // 切换主题或字体会重挂设置面板，保留正在浏览的插件详情。
  const settingsPage = signal<"list" | "guide" | "profiles" | Plugin>("list");
  const fontPickerOpen = signal(false);
  const fontFilter = signal("");
  let lastLight: ThemeId = DEFAULT_THEME;
  let saved: PluginPrefs = {};
  let writing = false;
  let filesKey = "";
  setColorScheme("light");

  // 图片仅驻留在当前工作台。恢复、替换和移除共用请求序号，避免旧读取覆盖新选择。
  async function loadBackground(path: string, select = false) {
    const request = ++backgroundRequest;
    backgroundError.set(false);
    backgroundLoading.set(!!path);
    if (!select) {
      loadedBackgroundPath = "";
      backgroundSrc.set("");
    }
    if (!path) return;
    try {
      if (!api.readLocalImage || path === "none" || !cleanAppearanceChoice(BACKGROUND_PLUGIN, path)) throw Error();
      const image = await api.readLocalImage({ path });
      if (request !== backgroundRequest) return;
      if (!/^data:image\/(png|jpeg|webp);base64,./.test(image.dataUrl)) throw Error();
      loadedBackgroundPath = path;
      backgroundSrc.set(image.dataUrl);
      if (select) configure(BACKGROUND_PLUGIN, true, path);
    } catch {
      if (request === backgroundRequest) backgroundError.set(true);
    } finally {
      if (request === backgroundRequest) backgroundLoading.set(false);
    }
  }

  function apply(next: PluginPrefs) {
    const appearance = resolveAppearance(next);
    if (appearance.backgroundPath !== active().backgroundPath && appearance.backgroundPath !== loadedBackgroundPath) {
      void loadBackground(appearance.backgroundPath);
    }
    const current = active();
    if (appearance.fontSans !== current.fontSans || appearance.fontMono !== current.fontMono) {
      setFontFamilies(appearance.fontSans, appearance.fontMono);
    }
    const open = extensions.surface();
    if (open && !preference(open.plugin, next).enabled) extensions.close();
    prefs.set(next);
    const selected = appearance.theme;
    if (selected !== "dark") lastLight = selected;
    if (current.theme !== theme()) setColorScheme(scheme());
  }

  function load(res: Pick<SettingsResponse, "uiPlugins"> & { settings: Pick<SettingsResponse["settings"], "uiPluginPrefs" | "theme" | "aiPluginPrefs" | "aiPluginDefaults" | "workspaceProfiles" | "uiPluginValues"> }) {
    ai.load(res.settings);
    profiles.load(res.settings.workspaceProfiles);
    values.load(res.settings.uiPluginValues);
    const key = JSON.stringify(res.uiPlugins ?? null);
    if (key !== filesKey) {
      filesKey = key;
      extensions.close();
      if (typeof settingsPage() !== "string") settingsPage.set("list");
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
    catalog, extensions, profiles, values, active, prefs, ready, error, level, load, configure, theme, scheme, setTheme, toggleTheme, ai,
    backgroundSrc, backgroundLoading, backgroundError,
    rejectBackground: (src: string) => {
      if (src !== backgroundSrc()) return;
      loadedBackgroundPath = "";
      backgroundError.set(true);
      backgroundSrc.set("");
    },
    selectBackground: (path: string) => loadBackground(path, true),
    removeBackground: () => {
      void loadBackground("");
      configure(BACKGROUND_PLUGIN, true, "none");
    },
    systemFonts, fontsLoading, fontsError, loadFonts, fontTarget, fontPickerOpen, fontFilter, settingsPage,
  };
}
