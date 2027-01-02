import { computed, signal, type Signal } from "nsh";
import { CONTENT_WIDTH_PLUGIN, TAB_WIDTH_PLUGIN, type Plugin, type PluginPrefs } from "./registry";

export const PROFILES = [
  { id: "default", label: "常规工作台", description: "使用原来的外观和插件设置；退出其他预设时恢复右侧抽屉开关。" },
  { id: "focus", label: "专注写作", description: "隐藏侧栏与右侧抽屉，使用 960 点阅读宽度。" },
  { id: "develop", label: "日常开发", description: "显示侧栏与右侧抽屉，紧凑标签并铺满会话区。" },
] as const;
export type ProfileId = typeof PROFILES[number]["id"];

/** 窗口级覆盖层。只从全局偏好派生，不把临时开关交给设置写入队列。 */
export function createProfiles(plugins: () => Plugin[], prefs: () => PluginPrefs, closeExtension: () => void) {
  const selected = signal<ProfileId>("default");
  const current = computed(() => PROFILES.find(item => item.id === selected())!);
  const muted = signal<Record<ProfileId, string[]>>({ default: [], focus: [], develop: [] });
  let originalDrawer = false;

  function select(id: ProfileId, drawer: Signal<boolean>) {
    if (selected() === id) return;
    if (selected() === "default") originalDrawer = drawer();
    closeExtension();
    selected.set(id);
    drawer.set(id === "default" ? originalDrawer : id === "develop");
  }

  const local = computed(() => plugins().filter(p => !p.builtin && prefs()[p.id]?.enabled));
  const included = (id: string) => !muted()[selected()].includes(id);
  function include(id: string, on: boolean) {
    const key = selected();
    if (key === "default" || !local().some(p => p.id === id) || included(id) === on) return;
    const ids = muted()[key];
    muted.set({ ...muted(), [key]: on ? ids.filter(item => item !== id) : [...ids, id] });
    if (!on) closeExtension();
  }

  const effective = computed(() => {
    const key = selected();
    const base = prefs();
    if (key === "default") return base;
    const next = { ...base };
    next[CONTENT_WIDTH_PLUGIN] = { enabled: true, choice: key === "focus" ? "wide" : "full" };
    if (key === "develop") next[TAB_WIDTH_PLUGIN] = { enabled: true, choice: "compact" };
    for (const id of muted()[key]) if (base[id]?.enabled) next[id] = { ...base[id], enabled: false };
    return next;
  });
  return { current, select, local, included, include, effective };
}
