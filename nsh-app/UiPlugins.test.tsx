import { expect, open, test } from "nsh/test";
import type { SettingsResponse } from "./ui/api";
import { createPluginHost } from "./ui/plugins/host";
import { pluginCopy } from "./ui/plugins/PluginSettings";
import { durations, MOTION_PLUGIN, registerPlugins, resolvePlugins, THEME_PLUGIN, type PluginPrefs } from "./ui/plugins/registry";

const preset = { id: "ink", label: "墨蓝", colors: { brand: "#224488" }, titleBadge: "DEV", motion: { tab: "ultimate" } };
const manifest = { apiVersion: 1, id: "demo.ink", name: "墨蓝", description: "测试", choices: [preset] };

test("清单按项隔离：拒绝越权字段、保留名、重复标识、错误配色及版本", () => {
  const catalog = registerPlugins({ manifests: [
    { ...manifest, id: THEME_PLUGIN }, { ...manifest, apiVersion: 2 }, { ...manifest, script: "main.js" },
    { ...manifest, choices: [{ ...preset, colors: { brand: "invalid" } }] },
    { ...manifest, choices: [preset, preset] }, manifest, manifest,
  ], errors: ["bad.json"] });
  expect(catalog.plugins.map((plugin) => plugin.id)).toEqual([THEME_PLUGIN, MOTION_PLUGIN, manifest.id]);
  expect(catalog.errors.length).toBe(7);
  const initial = resolvePlugins(catalog.plugins, {});
  expect(initial.titleBadge).toBe("");
  expect(initial.motion).toEqual({ typing: "normal", window: "normal", tab: "normal" });
  const prefs = { [manifest.id]: { enabled: true, choice: "ink" } };
  const active = resolvePlugins(catalog.plugins, prefs);
  expect(active.palette.brand).toBe("#224488");
  expect(active.titleBadge).toBe("DEV");
  expect(active.motion.tab).toBe("ultimate");
  expect(resolvePlugins(registerPlugins().plugins, prefs)).toEqual(initial);
  for (const enabled of [true, false]) {
    const disabled = resolvePlugins(catalog.plugins, { ...prefs, [MOTION_PLUGIN]: { enabled, choice: enabled ? "off" : "normal" } });
    expect(disabled.motion).toEqual({ typing: "off", window: "off", tab: "off" });
  }
  for (const channel of ["typing", "window", "tab"] as const) {
    expect(durations.off[channel]).toBe(0);
    expect(durations.normal[channel] > 0 && durations.ultimate[channel] > durations.normal[channel]).toBe(true);
  }
});

test("开发指南模板可直接注册，两个选项分别设置徽标和标签动效", () => {
  const fromTemplate = registerPlugins({ manifests: [JSON.parse(pluginCopy.template)], errors: [] });
  expect(fromTemplate.errors).toEqual([]);
  expect(fromTemplate.plugins.some((plugin) => plugin.id === "custom.ocean")).toBe(true);
  const appliedTemplate = resolvePlugins(fromTemplate.plugins, { "custom.ocean": { enabled: true, choice: "ocean" } });
  expect(appliedTemplate.palette.brand).toBe("#2563EB");
  expect(appliedTemplate.titleBadge).toBe("DEV");
  const calm = resolvePlugins(fromTemplate.plugins, { "custom.ocean": { enabled: true, choice: "calm" } });
  expect(calm.titleBadge).toBe("");
  expect(calm.motion).toEqual({ typing: "normal", window: "normal", tab: "off" });
});

test("偏好继承旧主题、合并加载期间的操作，连续修改有序写入，失败回滚", async () => {
  const writes: PluginPrefs[] = [];
  const errors: string[] = [];
  const host = createPluginHost({ settingsUpdate: async (patch) => {
    writes.push(patch.uiPluginPrefs as PluginPrefs);
    return { ok: writes.length !== 3, settings: {} };
  } }, (error) => errors.push(error));
  host.configure(MOTION_PLUGIN, true, "ultimate");
  expect(writes.length).toBe(0);
  const settings = { settings: { theme: "parchment" } } as SettingsResponse;
  host.load(settings);
  expect(host.theme()).toBe("parchment");
  host.toggleTheme();
  host.configure(MOTION_PLUGIN, true, "off");
  await Promise.resolve();
  await Promise.resolve();
  expect(writes.length).toBe(2);
  expect(writes[0][MOTION_PLUGIN].choice).toBe("ultimate");
  expect(writes[1][THEME_PLUGIN].choice).toBe("dark");
  expect(writes[1][MOTION_PLUGIN].choice).toBe("off");
  host.load(settings);
  expect(host.theme()).toBe("dark");
  host.toggleTheme();
  expect(host.theme()).toBe("parchment");
  await Promise.resolve();
  expect(errors.length).toBe(1);
  expect(host.theme()).toBe("dark");
});

test("主窗口极致动效：关闭请求只启动一次，计时结束实际关闭", async () => {
  const app = await open("./testing/PluginWindowPreview.tsx", { platform: "windows", clock: {} });
  const win = app.window("main");
  await app.waitFor("text:ultimate");
  await app.wait(350);
  const clock = app.clock!;
  clock.pause();
  await win.pressClose();
  await clock.runFor(100);
  expect(app.windowIds()).toEqual(["main"]);
  await win.pressClose();
  await clock.runFor(230);
  expect(app.windowIds()).toEqual([]);
});

test("插件页可原位切换主题、停用再启用动效并保留档位", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const tap = async (name: string) => {
    await app.waitFor(`label:${name}`);
    await app.press(`label:${name}`);
  };
  const selected = (name: string) => app.accessibility(`label:${name}`)?.selected === true;
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await app.waitFor("label:界面动效：一般");
  await app.wait(350);
  expect(selected("界面动效：一般")).toBe(true);
  expect(app.shows("text:开放能力")).toBe(true);
  expect(app.shows("text:如何开发自定义插件")).toBe(true);
  await tap("复制插件目录路径");
  await app.waitUntil(() => app.clipboard() === "C:\\fixture\\nsh-state\\ui-plugins");
  await app.scroll("label:复制插件目录路径", 880);
  await tap("复制插件清单模板");
  await app.waitUntil(() => app.clipboard() === pluginCopy.template);
  await app.scroll("label:复制插件清单模板", -1200);
  await tap("界面动效：关闭");
  await app.waitUntil(() => selected("界面动效：关闭"));
  await tap("界面动效：极致");
  await tap("启用界面动效");
  await app.waitUntil(() => !app.shows("label:界面动效：极致"));
  await tap("启用界面动效");
  await app.waitUntil(() => selected("界面动效：极致"));
  await tap("工作台主题：暗色");
  await app.setViewport(1440, 900);
  await app.wait(450);
  expect(selected("工作台主题：暗色")).toBe(true);
  await tap("重新扫描");
  await tap("关闭设置");
  await tap("打开会话 重构 PiDeck");
  await app.waitFor("id:composer-input");
  await app.type("id:composer-input", "预览提问");
  expect(app.layout("id:composer-caret")).not.toBeNull();
  expect(app.layout("id:composer-caret-trail")).not.toBeNull();
  await app.keyboard.press("shift+enter");
  expect(app.viewStyle("id:composer-caret")?.opacity).toBe(0);
  expect(app.viewStyle("id:composer-caret-trail")?.opacity).toBe(0);
  await app.keyboard.press("x");
  await app.wait(400);
  expect(app.value("id:composer-input")).toBe("预览提问\nx");
  expect((app.viewStyle("id:composer-caret")?.opacity ?? 0) > 0).toBe(true);
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("界面动效：一般");
  await app.waitUntil(() => selected("界面动效：一般"));
  await tap("关闭设置");
  await app.waitUntil(() => app.layout("id:composer-caret-trail") === null);
  expect(app.layout("id:composer-caret")).not.toBeNull();
});
