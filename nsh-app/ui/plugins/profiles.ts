import { computed, signal, type Signal } from "nsh";
import { CONTENT_WIDTH_PLUGIN, TAB_WIDTH_PLUGIN, type Plugin, type PluginPrefs } from "./registry";

export type ProfileContent = "standard" | "wide" | "full";
export type ProfileTabs = "standard" | "compact" | "wide";
export interface WorkspaceProfileItem {
  id: string;
  name: string;
  sidebar: boolean;
  drawer: boolean;
  content: ProfileContent;
  tabs: ProfileTabs;
  muted: string[];
  sidebarOrder?: string[];
  sidebarHidden?: string[];
}
export interface WorkspaceProfiles {
  version: 1;
  startup: string;
  items: WorkspaceProfileItem[];
}
export const PROFILES = [
  { id: "default", label: "常规工作台", description: "使用原来的外观和插件设置；退出其他预设时恢复右侧抽屉开关。", sidebar: true, drawer: false, content: "standard", tabs: "standard" },
  { id: "focus", label: "专注写作", description: "隐藏侧栏与右侧抽屉，使用 960 点阅读宽度。", sidebar: false, drawer: false, content: "wide", tabs: "standard" },
  { id: "develop", label: "日常开发", description: "显示侧栏与右侧抽屉，紧凑标签并铺满会话区。", sidebar: true, drawer: true, content: "full", tabs: "compact" },
] as const;
export type BuiltinProfileId = typeof PROFILES[number]["id"];
export type Profile = WorkspaceProfileItem & { label: string; description: string; builtin: boolean };
export const DEFAULT_WORKSPACE_PROFILES: WorkspaceProfiles = { version: 1, startup: "default", items: [] };
const validId = (id: string) => id === "default" || /^(focus|develop|custom-[0-9]{1,6})$/.test(id);
const validPluginId = (id: string) => /^[a-z][a-z0-9.-]{0,63}$/.test(id) && !id.startsWith("pideck.") && id !== "constructor" && id !== "prototype";

function validEntries(keys: unknown) {
  return keys === undefined || (Array.isArray(keys) && keys.length <= 64 * 32 && new Set(keys).size === keys.length &&
    keys.every(key => {
      if (typeof key !== "string") return false;
      const parts = key.split(":");
      return parts.length === 2 && validPluginId(parts[0]) && /^[a-z][a-z0-9.-]{0,63}$/.test(parts[1])
        && parts[1] !== "constructor" && parts[1] !== "prototype";
    }));
}

export function copyProfile(item: WorkspaceProfileItem): WorkspaceProfileItem {
  const { id, name, sidebar, drawer, content, tabs, muted, sidebarOrder, sidebarHidden } = item;
  return { id, name, sidebar, drawer, content, tabs, muted: [...muted],
    ...(sidebarOrder?.length ? { sidebarOrder: [...sidebarOrder] } : {}),
    ...(sidebarHidden?.length ? { sidebarHidden: [...sidebarHidden] } : {}) };
}

/** Persisted profile definitions are separate from the ephemeral active preview. */
export function createProfiles(
  plugins: () => Plugin[], prefs: () => PluginPrefs, closeExtension: () => void,
  api: { settingsUpdate(patch: Record<string, unknown>): Promise<{ ok: boolean }> },
  report: (message: string) => void,
) {
  const selected = signal<string>("default");
  const persisted = signal<WorkspaceProfiles>(DEFAULT_WORKSPACE_PROFILES);
  const mutedBuiltins = signal<Record<string, string[]>>({ default: [], focus: [], develop: [] });
  const loaded = signal(false);
  const all = computed(() => [
    ...PROFILES.map(item => ({ ...item, name: item.label, muted: mutedBuiltins()[item.id] ?? [], builtin: true })),
    ...persisted().items.map(item => ({ ...item, label: item.name, description: "自定义工作区布局与插件组合。", builtin: false })),
  ] as Profile[]);
  const get = (id: string) => all().find(item => item.id === id);
  const current = computed(() => get(selected()) ?? get("default")!);
  let originalDrawer = false;
  let startupApplied = false;

  function load(raw?: WorkspaceProfiles) {
    if (loaded()) return;
    loaded.set(true);
    if (!isWorkspaceProfiles(raw)) {
      persisted.set(DEFAULT_WORKSPACE_PROFILES);
      selected.set("default");
      return;
    }
    persisted.set({ ...raw, items: raw.items.map(copyProfile) });
    const startup = get(raw.startup);
    selected.set(startup ? startup.id : "default");
  }
  let writeQueue: Promise<void> = Promise.resolve();
  function persist(build: (base: WorkspaceProfiles) => WorkspaceProfiles | null): Promise<WorkspaceProfiles | null> {
    const task = writeQueue.then(async () => {
      try {
        const next = build(persisted());
        if (!loaded() || !next || !isWorkspaceProfiles(next)) return null;
        if (!(await api.settingsUpdate({ workspaceProfiles: next })).ok) throw Error();
        persisted.set(next);
        report("");
        return next;
      } catch {
        report("工作区预设保存失败，已保留上次保存的配置");
        return null;
      }
    });
    writeQueue = task.then(() => {});
    return task;
  }
  function applyStartup(drawer: Signal<boolean>) {
    if (startupApplied) return;
    startupApplied = true;
    if (current().id === "default") return;
    originalDrawer = drawer();
    drawer.set(current().drawer);
  }
  function select(id: string, drawer: Signal<boolean>) {
    const profile = get(id);
    if (!profile) return;
    if (selected() === id) {
      if (id !== "default") drawer.set(profile.drawer);
      return;
    }
    if (selected() === "default") originalDrawer = drawer();
    closeExtension();
    selected.set(id);
    drawer.set(id === "default" ? originalDrawer : profile.drawer);
  }
  const local = computed(() => plugins().filter(p => !p.builtin && prefs()[p.id]?.enabled));
  const included = (id: string) => !current().muted.includes(id);
  async function include(id: string, on: boolean) {
    const profile = current();
    if (profile.id === "default" || !local().some(p => p.id === id) || included(id) === on) return;
    const ids = profile.muted;
    if (profile.builtin) {
      mutedBuiltins.set({ ...mutedBuiltins(), [profile.id]: on ? ids.filter(item => item !== id) : [...ids, id] });
      if (!on) closeExtension();
      return;
    }
    const nextProfile = { ...profile, muted: on ? ids.filter(item => item !== id) : [...ids, id] };
    await update(nextProfile);
  }
  async function update(profile: WorkspaceProfileItem) {
    const { id, name } = profile;
    const clean = copyProfile({ ...profile, name: name.trim() });
    const saved = await persist(base => {
      if (!base.items.some(item => item.id === id)) return null;
      return { ...base, items: base.items.map(item => item.id === id ? clean : item) };
    });
    if (saved && selected() === id) closeExtension();
    return !!saved;
  }
  async function create(name: string): Promise<string | null> {
    const trimmed = name.trim();
    if (persisted().items.length >= 12 || !trimmed || trimmed.length > 32 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(trimmed)) return null;
    if (persisted().items.some(item => item.name === trimmed)) return null;
    const active = current();
    const saved = await persist(base => {
      if (base.items.length >= 12 || base.items.some(item => item.name === trimmed)) return null;
      let n = 1;
      while (base.items.some(item => item.id === `custom-${n}`)) n++;
      const profile = copyProfile({ ...active, id: `custom-${n}`, name: trimmed });
      return { ...base, items: [...base.items, profile] };
    });
    return saved ? saved.items[saved.items.length - 1].id : null;
  }
  async function remove(id: string, drawer: Signal<boolean>) {
    const next = await persist(base => {
      if (!base.items.some(item => item.id === id)) return null;
      return { ...base, items: base.items.filter(item => item.id !== id), startup: base.startup === id ? "default" : base.startup };
    });
    if (next && selected() === id) select("default", drawer);
    return !!next;
  }
  async function setStartup(id: string) {
    if (!get(id) || !validId(id)) return false;
    return !!await persist(base => {
      const exists = id === "default" || id === "focus" || id === "develop" || base.items.some(item => item.id === id);
      return exists ? { ...base, startup: id } : null;
    });
  }
  const effective = computed(() => {
    const profile = current();
    const base = prefs();
    if (profile.id === "default") return base;
    const next = { ...base };
    next[CONTENT_WIDTH_PLUGIN] = { enabled: true, choice: profile.content };
    next[TAB_WIDTH_PLUGIN] = { enabled: true, choice: profile.tabs };
    for (const id of profile.muted) if (base[id]?.enabled) next[id] = { ...base[id], enabled: false };
    return next;
  });
  return { current, all, get, select, applyStartup, local, included, include, effective, persisted, create, update, remove, setStartup, load };
}
export type ProfileHost = ReturnType<typeof createProfiles>;
export function isWorkspaceProfileId(value: string): boolean { return validId(value); }
export function emptyWorkspaceProfiles(): WorkspaceProfiles { return { ...DEFAULT_WORKSPACE_PROFILES, items: [] }; }
export function isWorkspaceProfiles(value: unknown): value is WorkspaceProfiles {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<WorkspaceProfiles>;
  return data.version === 1 && typeof data.startup === "string" && Array.isArray(data.items) && data.items.length <= 12 &&
    data.items.every(item => item && typeof item.id === "string" && /^custom-[0-9]{1,6}$/.test(item.id) && typeof item.name === "string" &&
      !!item.name.trim() && item.name.trim() === item.name && item.name.length <= 32 && !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(item.name) &&
      typeof item.sidebar === "boolean" && typeof item.drawer === "boolean" && ["standard", "wide", "full"].includes(item.content) &&
      ["standard", "compact", "wide"].includes(item.tabs) && Array.isArray(item.muted) && item.muted.length <= 64 && new Set(item.muted).size === item.muted.length &&
      item.muted.every(id => typeof id === "string" && validPluginId(id)) &&
      validEntries(item.sidebarOrder) && validEntries(item.sidebarHidden)) &&
    new Set(data.items.map(item => item.id)).size === data.items.length && new Set(data.items.map(item => item.name)).size === data.items.length &&
    (data.startup === "default" || data.startup === "focus" || data.startup === "develop" || data.items.some(item => item.id === data.startup));
}
