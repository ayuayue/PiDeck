import { signal } from "nsh";
import { expect, open, test } from "nsh/test";
import prompts from "./examples/ui-plugins/prompts.json";
import { createPluginHost } from "./ui/plugins/host";
import { CONTENT_WIDTH_PLUGIN, TAB_WIDTH_PLUGIN } from "./ui/plugins/registry";
import type { WorkspaceProfiles } from "./ui/plugins/profiles";

test("工作区预设：临时组合独立，恢复抽屉和全局偏好，变更不落盘", () => {
  const writes: unknown[] = [];
  const host = createPluginHost({ settingsUpdate: async patch => {
    writes.push(patch);
    return { ok: true, settings: {} };
  } }, () => {});
  host.load({ uiPlugins: { manifests: [prompts], errors: [] }, settings: { uiPluginPrefs: {
    [prompts.id]: { enabled: true, choice: "compact" },
    [TAB_WIDTH_PLUGIN]: { enabled: true, choice: "wide" },
  } } });
  const { profiles, extensions } = host;
  const drawer = signal(false);
  const original = host.prefs();
  profiles.select("develop", drawer);
  expect(drawer()).toBe(true);
  expect(host.active().layout).toEqual({ tabMaxWidth: 140, pinnedTabMaxWidth: 104, contentMax: undefined });
  const plugin = extensions.locations.composer()[0].plugin;
  extensions.surface.set({ plugin, page: plugin.contributes!.pages[0], mode: "panel" });
  profiles.include(prompts.id, false);
  expect(extensions.surface()).toBeNull();
  expect(extensions.locations.composer()).toEqual([]);
  profiles.select("focus", drawer);
  expect(drawer()).toBe(false);
  expect(host.active().layout.contentMax).toBe(960);
  expect(extensions.locations.composer().length).toBe(1);
  profiles.select("develop", drawer);
  expect(extensions.locations.palette()).toEqual([]);
  profiles.select("default", drawer);
  expect(drawer()).toBe(false);
  expect(host.active().layout).toEqual({ tabMaxWidth: 280, pinnedTabMaxWidth: 196, contentMax: 720 });
  expect(extensions.locations.palette().map(c => c.id)).toEqual(["quick"]);
  expect(host.prefs()).toBe(original);
  expect(writes).toEqual([]);
  drawer.set(true);
  profiles.select("focus", drawer);
  expect(drawer()).toBe(false);
  host.configure(prompts.id, false);
  profiles.include(prompts.id, true);
  expect(extensions.locations.palette()).toEqual([]);
  expect(writes).toEqual([{ theme: host.theme(), uiPluginPrefs: host.prefs() }]);
  expect(host.prefs()[CONTENT_WIDTH_PLUGIN]).toBe(undefined);
  profiles.select("default", drawer);
  expect(drawer()).toBe(true);
});

test("自定义工作区预设：保存布局、启动项和插件组合并在重载后恢复", async () => {
  let workspaceProfiles: WorkspaceProfiles | undefined;
  const api = { settingsUpdate: async (patch: Record<string, unknown>) => {
    if (patch.workspaceProfiles) workspaceProfiles = patch.workspaceProfiles as WorkspaceProfiles;
    return { ok: true, settings: {} };
  } };
  const host = createPluginHost(api, () => {});
  host.load({ uiPlugins: { manifests: [prompts], errors: [] }, settings: { uiPluginPrefs: { [prompts.id]: { enabled: true, choice: "compact" } } } });
  const drawer = signal(false);
  const id = await host.profiles.create("我的写作台");
  expect(id).toBe("custom-1");
  const item = host.profiles.get(id!)!;
  expect(await host.profiles.update({ ...item, sidebar: false, drawer: true, content: "wide", tabs: "compact", muted: [prompts.id] })).toBe(true);
  expect(Object.keys(workspaceProfiles!.items[0]).sort()).toEqual(["content", "drawer", "id", "muted", "name", "sidebar", "tabs"]);
  expect(await host.profiles.setStartup(id!)).toBe(true);
  const restored = createPluginHost(api, () => {});
  restored.load({ uiPlugins: { manifests: [prompts], errors: [] }, settings: { workspaceProfiles, uiPluginPrefs: { [prompts.id]: { enabled: true, choice: "compact" } } } });
  expect(restored.profiles.current().id).toBe(id);
  restored.profiles.applyStartup(drawer);
  expect(drawer()).toBe(true);
  expect(restored.profiles.included(prompts.id)).toBe(false);
  expect(restored.profiles.effective()[prompts.id].enabled).toBe(false);
  const concurrent = await Promise.all([restored.profiles.create("第一台"), restored.profiles.create("第二台")]);
  expect(concurrent).toEqual(["custom-2", "custom-3"]);
  expect(restored.profiles.persisted().items.map(item => item.name)).toEqual(["我的写作台", "第一台", "第二台"]);
  expect(await restored.profiles.setStartup("focus")).toBe(true);
  const builtinStartup = createPluginHost(api, () => {});
  builtinStartup.load({ uiPlugins: { manifests: [], errors: [] }, settings: { workspaceProfiles, uiPluginPrefs: {} } });
  expect(builtinStartup.profiles.current().id).toBe("focus");
});

test("自定义工作区预设：非法与重名配置不覆盖存储", async () => {
  const writes: unknown[] = [];
  const host = createPluginHost({ settingsUpdate: async patch => { writes.push(patch); return { ok: true, settings: {} }; } }, () => {});
  host.load({ uiPlugins: { manifests: [], errors: [] }, settings: {} });
  expect(await host.profiles.create(" ")).toBe(null);
  expect(await host.profiles.create("写作")).toBe("custom-1");
  expect(await host.profiles.create("写作")).toBe(null);
  expect(writes.length).toBe(1);
});

test("自定义预设：可创建保存并二次确认删除", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const tap = async (label: string) => {
    await app.waitFor(`label:${label}`);
    await app.press(`label:${label}`);
  };
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("工作区预设");
  await app.type("label:预设名称", "我的工作台");
  await tap("创建预设");
  await app.waitFor("label:工作区预设：我的工作台");
  await tap("显示项目侧栏");
  await app.scroll("id:workspace-profile-scroll", 1800);
  await app.wait(350);
  await app.screenshot(".nsh/profile-editor.png");
  await tap("保存预设");
  await tap("工作区预设：常规工作台");
  await tap("工作区预设：我的工作台");
  expect(app.accessibility("label:显示项目侧栏")?.checked).toBe("false");
  await tap("关闭设置");
  await tap("打开命令面板");
  await app.type("text:搜索会话、项目或命令…", "打开设置");
  await app.keyboard.press("enter");
  await tap("设置分类 插件系统");
  await tap("工作区预设");
  await app.waitUntil(() => app.accessibility("label:工作区预设：我的工作台")?.selected === true);
  expect(app.accessibility("label:显示项目侧栏")?.checked).toBe("false");
  await tap("显示项目侧栏");
  expect(app.accessibility("label:显示项目侧栏")?.checked).toBe("true");
  await tap("保存预设");
  await tap("删除预设");
  await app.waitFor("label:确认删除预设");
  await app.waitFor("text:确认删除此工作区预设？");
  await tap("确认删除预设");
  await app.waitFor("label:工作区预设：常规工作台");
});

test("工作区预设：设置切换、标题栏还原与命令面板切换保留草稿", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const tap = async (label: string) => {
    await app.waitFor(`label:${label}`);
    await app.press(`label:${label}`);
  };
  await tap("打开会话 重构 PiDeck");
  await app.waitFor("id:composer-input");
  await app.type("id:composer-input", "保留这段草稿");
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("插件详情：提示词库");
  await tap("启用提示词库");
  await tap("返回插件列表");
  await tap("工作区预设");
  await tap("工作区预设：专注写作");
  await app.wait(300);
  await app.screenshot(".nsh/profile-settings-compact.png");
  await app.setViewport(1440, 900);
  await tap("在预设中使用提示词库");
  await tap("关闭设置");
  await app.waitUntil(() => app.layout("id:composer-column")?.width === 960);
  expect(app.shows("id:plugin-actions-composer")).toBe(false);
  expect(app.shows("label:打开右侧抽屉")).toBe(true);
  await app.wait(350);
  await app.screenshot(".nsh/profile-focus.png");
  await tap("恢复常规工作台");
  await app.waitFor("id:plugin-actions-composer");
  await app.waitFor("label:关闭右侧抽屉");
  await tap("切换主题");
  await tap("打开命令面板");
  await app.type("text:搜索会话、项目或命令…", "日常开发");
  await app.keyboard.press("enter");
  await app.waitFor("label:恢复常规工作台");
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("工作区预设");
  await app.waitUntil(() => app.accessibility("label:工作区预设：日常开发")?.selected === true);
  await app.wait(350);
  await app.screenshot(".nsh/profile-settings-dark.png");
  await tap("关闭设置");
  await tap("恢复常规工作台");
  expect(app.value("id:composer-input")).toBe("保留这段草稿");
});
