import { signal } from "nsh";
import { expect, open, test } from "nsh/test";
import prompts from "./examples/ui-plugins/prompts.json";
import { createPluginHost } from "./ui/plugins/host";
import { CONTENT_WIDTH_PLUGIN, TAB_WIDTH_PLUGIN } from "./ui/plugins/registry";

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
