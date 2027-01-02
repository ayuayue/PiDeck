import { expect, open, test } from "nsh/test";
import type { SettingsResponse } from "./ui/api";
import { applyLanguage } from "./ui/i18n";
import promptLibrary from "./examples/ui-plugins/prompts.json";
import { createPluginHost } from "./ui/plugins/host";
import { pluginCopy } from "./ui/plugins/PluginSettings";
import {
  APPEARANCE_PLUGIN, BACKGROUND_PLUGIN, TRANSPARENCY_PLUGIN, CONTENT_WIDTH_PLUGIN, FONT_SANS_PLUGIN, MOTION_PLUGIN, TABS_PLUGIN,
  TAB_WIDTH_PLUGIN, THEME_PLUGIN, durations, migratePluginPrefs, registerPlugins, resolvePlugins, type PluginPrefs,
} from "./ui/plugins/registry";
import { cleanFontFamilyInput, fontStack } from "./ui/plugins/fontModel";
import { LAYOUT } from "./ui/theme";
import { computeTimelinePaddingRight } from "./ui/timelineModel";

applyLanguage("zh-CN");

const preset = { id: "ink", label: "墨蓝", colors: { brand: "#224488" }, titleBadge: "DEV", motion: { tab: "ultimate" } };
const manifest = { apiVersion: 1, id: "demo.ink", name: "墨蓝", description: "测试", choices: [preset] };

test("清单按项隔离：拒绝越权字段、保留名、重复标识、错误配色及版本", () => {
  const catalog = registerPlugins({ manifests: [
    { ...manifest, id: APPEARANCE_PLUGIN }, { ...manifest, apiVersion: 2 }, { ...manifest, script: "main.js" },
    { ...manifest, choices: [{ ...preset, colors: { brand: "invalid" } }] },
    { ...manifest, choices: [preset, preset] }, manifest, manifest,
  ], errors: ["bad.json"] });
  expect(catalog.plugins.map((plugin) => plugin.id)).toEqual([APPEARANCE_PLUGIN, "pideck.input-enhance", "pideck.git-commit-message", "pideck.input-prediction", manifest.id]);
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

test("AI 工作流插件默认关闭并独立保存模型与提示词", async () => {
  const writes: Record<string, unknown>[] = [];
  const host = createPluginHost({ settingsUpdate: async patch => { writes.push(patch); return { ok: true, settings: {} }; } }, () => {});
  host.load({ settings: { theme: "bright-white", aiPluginPrefs: {}, aiPluginDefaults: { "pideck.input-enhance": "默认提示" } } } as SettingsResponse);
  expect(host.ai.pref("pideck.input-enhance").enabled).toBe(false);
  await host.ai.save("pideck.input-enhance", { enabled: true, model: { provider: "openai", id: "gpt-test" }, prompt: "自定义" });
  expect(host.ai.pref("pideck.input-enhance")).toEqual({ enabled: true, model: { provider: "openai", id: "gpt-test" }, prompt: "自定义" });
  expect(writes[0]).toEqual({ aiPluginPrefs: { "pideck.input-enhance": { enabled: true, model: { provider: "openai", id: "gpt-test" }, prompt: "自定义" } } });
  expect(host.ai.defaultPrompt("pideck.input-enhance")).toBe("默认提示");
  expect(host.ai.pref("pideck.git-commit-message").enabled).toBe(false);
  expect(host.ai.pref("pideck.input-prediction").enabled).toBe(false);
});

test("标签插件默认固定打开，启用预览并持久化，停用后恢复固定", async () => {
  const writes: PluginPrefs[] = [];
  const host = createPluginHost({ settingsUpdate: async (patch) => {
    writes.push(patch.uiPluginPrefs as PluginPrefs);
    return { ok: true, settings: {} };
  } }, () => {});
  host.load({ settings: { theme: "bright-white" } } as SettingsResponse);
  expect(host.active().tabOpenMode).toBe("fixed");
  host.configure(TABS_PLUGIN, true, "preview");
  expect(host.active().tabOpenMode).toBe("preview");
  await Promise.resolve();
  expect(writes.at(-1)?.[TABS_PLUGIN]).toEqual({ enabled: true, choice: "preview" });
  host.configure(TABS_PLUGIN, false);
  expect(host.active().tabOpenMode).toBe("fixed");
  host.configure(TABS_PLUGIN, true);
  expect(host.active().tabOpenMode).toBe("preview");
  host.configure(TABS_PLUGIN, true, "invalid");
  expect(host.active().tabOpenMode).toBe("preview");
  expect(resolvePlugins(registerPlugins().plugins, { [TABS_PLUGIN]: { enabled: true, choice: "invalid" } }).tabOpenMode).toBe("fixed");
});

test("宽度插件独立持久化、恢复默认，保留选项并拒绝无效档位", async () => {
  const writes: PluginPrefs[] = [];
  const host = createPluginHost({ settingsUpdate: async (patch) => {
    writes.push(patch.uiPluginPrefs as PluginPrefs);
    return { ok: true, settings: {} };
  } }, () => {});
  host.load({ settings: { theme: "bright-white" } } as SettingsResponse);
  const standard = { tabMaxWidth: 196, pinnedTabMaxWidth: 140, contentMax: 720 };
  expect(host.active().layout).toEqual(standard);
  host.configure(TABS_PLUGIN, true, "preview");
  host.configure(TAB_WIDTH_PLUGIN, true, "compact");
  expect(host.active().layout).toEqual({ ...standard, tabMaxWidth: 140, pinnedTabMaxWidth: 104 });
  host.configure(TAB_WIDTH_PLUGIN, true, "wide");
  host.configure(CONTENT_WIDTH_PLUGIN, true, "wide");
  expect(host.active().layout).toEqual({ tabMaxWidth: 280, pinnedTabMaxWidth: 196, contentMax: 960 });
  host.configure(CONTENT_WIDTH_PLUGIN, true, "full");
  expect(host.active().layout.contentMax).toBe(undefined);
  await Promise.resolve();
  await Promise.resolve();
  const saved = writes.at(-1)!;
  expect(saved[TAB_WIDTH_PLUGIN]).toEqual({ enabled: true, choice: "wide" });
  expect(saved[CONTENT_WIDTH_PLUGIN]).toEqual({ enabled: true, choice: "full" });
  const reloaded = createPluginHost({ settingsUpdate: async () => ({ ok: true, settings: {} }) }, () => {});
  reloaded.load({ settings: { theme: "bright-white", uiPluginPrefs: saved } } as SettingsResponse);
  expect(reloaded.active().layout).toEqual(host.active().layout);
  host.configure(TAB_WIDTH_PLUGIN, false);
  host.configure(CONTENT_WIDTH_PLUGIN, false);
  expect(host.active().layout).toEqual(standard);
  expect(host.active().tabOpenMode).toBe("preview");
  host.configure(TAB_WIDTH_PLUGIN, true);
  host.configure(CONTENT_WIDTH_PLUGIN, true);
  host.configure(CONTENT_WIDTH_PLUGIN, true, "invalid");
  expect(host.active().layout).toEqual({ tabMaxWidth: 280, pinnedTabMaxWidth: 196, contentMax: undefined });
  const invalid = { [TAB_WIDTH_PLUGIN]: { enabled: true, choice: "invalid" }, [CONTENT_WIDTH_PLUGIN]: { enabled: true, choice: "invalid" } };
  expect(resolvePlugins(registerPlugins().plugins, invalid).layout).toEqual(standard);
  expect(computeTimelinePaddingRight(1100, true, LAYOUT.contentWide)).toBe(LAYOUT.gutter);
  expect(computeTimelinePaddingRight(1000, true, LAYOUT.contentWide)).toBe(2 * LAYOUT.gutter);
  expect(computeTimelinePaddingRight(1440, true, Infinity)).toBe(2 * LAYOUT.gutter);
  expect(computeTimelinePaddingRight(640, false, Infinity)).toBe(LAYOUT.gutter);
});

test("内置外观合并旧偏好迁移、字体输入清洗与字体偏好持久化", async () => {
  const legacy = migratePluginPrefs({
    "pideck.theme": { enabled: true, choice: "dark" },
    "pideck.tabs": { enabled: true, choice: "preview" },
    "pideck.tab-width": { enabled: true, choice: "compact" },
    "custom.local": { enabled: true, choice: "a" },
  });
  expect(legacy[THEME_PLUGIN]).toEqual({ enabled: true, choice: "dark" });
  expect(legacy[TABS_PLUGIN].choice).toBe("preview");
  expect("pideck.theme" in legacy || "pideck.tabs" in legacy).toBe(false);
  expect(legacy["custom.local"]).toEqual({ enabled: true, choice: "a" });
  // 新键优先于旧键
  const merged = migratePluginPrefs({ ...legacy, [THEME_PLUGIN]: { enabled: true, choice: "light" }, "pideck.theme": { enabled: true, choice: "dark" } });
  expect(merged[THEME_PLUGIN].choice).toBe("light");

  expect(cleanFontFamilyInput('  "Microsoft YaHei UI"  ')).toBe("Microsoft YaHei UI");
  expect(cleanFontFamilyInput("霞鹜文楷")).toBe("霞鹜文楷");
  for (const bad of ["", "   ", 'Mi"Sans', "a;b", "a\\b", "a{b}", "字体\n名", "字".repeat(81)]) {
    expect(cleanFontFamilyInput(bad)).toBe(null);
  }
  expect(fontStack("霞鹜文楷", "sans-serif")).toBe('"霞鹜文楷", sans-serif');
  expect(fontStack("default", "sans-serif")).toBe("sans-serif");

  let listCalls = 0;
  const writes: PluginPrefs[] = [];
  const host = createPluginHost({ settingsUpdate: async (patch) => {
    writes.push(patch.uiPluginPrefs as PluginPrefs);
    return { ok: true, settings: {} };
  } }, () => {}, async () => {
    listCalls++;
    return ["Zed Sans", "MiSans", "MiSans"];
  });
  host.configure(FONT_SANS_PLUGIN, true, "霞鹜文楷");
  expect(writes.length).toBe(0);
  host.load({ settings: { theme: "parchment", uiPluginPrefs: { "pideck.motion": { enabled: true, choice: "off" } } } } as unknown as SettingsResponse);
  expect(host.active().theme).toBe("parchment");
  expect(host.active().fontSansFamily).toBe("霞鹜文楷");
  expect(host.active().fontSans.startsWith('"霞鹜文楷",')).toBe(true);
  expect(host.active().motion.tab).toBe("off");
  expect("pideck.motion" in host.prefs()).toBe(false);
  await host.loadFonts();
  await host.loadFonts();
  expect(listCalls).toBe(1);
  expect(host.systemFonts()).toEqual(["MiSans", "Zed Sans"]);
  await host.loadFonts(true);
  expect(listCalls).toBe(2);
  host.configure(FONT_SANS_PLUGIN, true, 'bad";font');
  expect(host.active().fontSansFamily).toBe("霞鹜文楷");
  await Promise.resolve();
  await Promise.resolve();
  const saved = writes.at(-1)!;
  const reloaded = createPluginHost({ settingsUpdate: async () => ({ ok: true, settings: {} }) }, () => {});
  reloaded.load({ settings: { theme: "parchment", uiPluginPrefs: saved } } as unknown as SettingsResponse);
  expect(reloaded.active().fontSansFamily).toBe("霞鹜文楷");
  reloaded.configure(FONT_SANS_PLUGIN, true, "default");
  expect(reloaded.active().fontSansFamily).toBe("default");
});

test("背景图与春节红分别持久化，调整透明度不重读图片", async () => {
  const goodPath = "C:\\图片\\春联.png";
  const readPaths: string[] = [];
  const writes: Record<string, unknown>[] = [];
  const image = { path: goodPath, name: "春联.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==", size: 1 };
  const api = {
    settingsUpdate: async (patch: Record<string, unknown>) => {
      writes.push(patch);
      return { ok: true, settings: {} };
    },
    readLocalImage: async ({ path }: { path: string }) => {
      readPaths.push(path);
      if (path !== goodPath) throw Error("missing");
      return image;
    },
  };
  const host = createPluginHost(api, () => {});
  host.load({ settings: { theme: "spring-red" } });
  expect(host.active().transparency).toBe(88);
  await host.selectBackground(goodPath);
  expect(host.active().backgroundPath).toBe(goodPath);
  expect(host.backgroundSrc()).toBe(image.dataUrl);
  host.configure(TRANSPARENCY_PLUGIN, true, "100");
  host.configure(TRANSPARENCY_PLUGIN, true, "101");
  expect(host.active().transparency).toBe(100);
  host.toggleTheme();
  expect(host.theme()).toBe("dark");
  host.toggleTheme();
  expect(host.theme()).toBe("spring-red");
  await Promise.resolve();
  await Promise.resolve();
  expect(readPaths).toEqual([goodPath]);

  const saved = writes.at(-1)!;
  const restored = createPluginHost(api, () => {});
  restored.load({ settings: { theme: saved.theme as string, uiPluginPrefs: saved.uiPluginPrefs as PluginPrefs } });
  await Promise.resolve();
  expect(restored.theme()).toBe("spring-red");
  expect(restored.backgroundSrc()).toBe(image.dataUrl);
  expect(restored.active().transparency).toBe(100);
  expect(readPaths).toEqual([goodPath, goodPath]);

  await restored.selectBackground("https://example.org/unsafe.png");
  expect(readPaths).toEqual([goodPath, goodPath]);
  await restored.selectBackground("/tmp/missing.png");
  expect(restored.backgroundError()).toBe(true);
  expect(restored.active().backgroundPath).toBe(goodPath);
  expect(restored.backgroundSrc()).toBe(image.dataUrl);
  restored.removeBackground();
  expect(restored.backgroundSrc()).toBe("");
  expect(restored.backgroundError()).toBe(false);
  expect(restored.active().backgroundPath).toBe("");
  expect((writes.at(-1)?.uiPluginPrefs as PluginPrefs)[BACKGROUND_PLUGIN].choice).toBe("none");
});

test("先移除背景时，不应用尚未读完的替换图", async () => {
  let finish = () => {};
  const host = createPluginHost({
    settingsUpdate: async () => ({ ok: true, settings: {} }),
    readLocalImage: ({ path }) => new Promise(resolve => {
      finish = () => resolve({ path, name: "a.png", mimeType: "image/png", size: 1, dataUrl: "data:image/png;base64,AA==" });
    }),
  }, () => {});
  host.load({ settings: { theme: "bright-white" } });
  const pending = host.selectBackground("/tmp/a.png");
  expect(host.backgroundLoading()).toBe(true);
  host.removeBackground();
  finish();
  await pending;
  expect(host.backgroundLoading()).toBe(false);
  expect(host.backgroundSrc()).toBe("");
  expect(host.active().backgroundPath).toBe("");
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

test("宽度插件原位调整标签、正文和输入框，铺满及窄屏不溢出，停用恢复", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  const tap = async (name: string) => {
    await app.waitFor(`label:${name}`);
    await app.press(`label:${name}`);
  };
  const tapPlugin = async (name: string) => {
    const sel = `label:${name}`;
    if (!app.shows(sel)) {
      await app.scroll("id:plugin-settings-scroll", -10000);
      for (let i = 0; i < 24 && !app.shows(sel); i++) await app.scroll("id:plugin-settings-scroll", 300);
    }
    await tap(name);
  };
  const settings = async () => {
    await tap("打开设置");
    await tap("设置分类 插件系统");
    await tap("插件详情：外观");
    await app.waitFor("id:plugin-settings-scroll");
  };
  await tap("打开会话 重构 PiDeck");
  if (app.shows("label:关闭右侧抽屉")) await tap("关闭右侧抽屉");
  await app.waitFor("id:composer-column");
  await app.waitUntil(() => app.layout("id:composer-column")?.width === 720);
  await tap("更多会话操作");
  await app.press("text:重命名会话");
  await app.type("text:输入新的会话标题", "用于验证标签宽度上限与长标题省略的会话名称".repeat(4));
  await tap("保存标题");
  await app.waitUntil(() => app.layout("id:session-tab-s1")?.width === 196);
  expect(app.layout("id:timeline-column")?.width).toBe(720);
  await app.type("id:composer-input", "调整宽度保留草稿");
  await settings();
  await tapPlugin("标签宽度：宽松");
  await tapPlugin("会话宽度：宽屏 960");
  await tap("关闭设置");
  await app.waitUntil(() => app.layout("id:composer-column")?.width === 960);
  expect(app.layout("id:session-tab-s1")?.width).toBe(280);
  expect(app.layout("id:timeline-column")?.width).toBe(960);
  expect(app.value("id:composer-input")).toBe("调整宽度保留草稿");
  await app.rightClick("id:session-tab-s1");
  await app.press("text:固定标签");
  expect(app.layout("id:session-tab-s1")?.width).toBe(196);
  await settings();
  await tapPlugin("标签宽度：紧凑");
  await tapPlugin("会话宽度：铺满");
  await tap("关闭设置");
  await app.waitUntil(() => (app.layout("id:composer-column")?.width ?? 0) > 960);
  expect(app.layout("id:session-tab-s1")?.width).toBe(104);
  expect((app.layout("id:timeline-column")?.width ?? 0) > 960).toBe(true);
  const fullWidth = app.layout("id:composer-column")!.width;
  expect(app.layout("id:timeline-column")!.width <= fullWidth).toBe(true);
  await app.setViewport(1040, 640);
  await tap("打开右侧抽屉");
  await app.waitUntil(() => (app.layout("id:composer-column")?.width ?? Infinity) < 720);
  expect(app.layout("id:timeline-column")!.width <= app.layout("id:composer-column")!.width).toBe(true);
  expect(app.layout("id:composer-column")!.x + app.layout("id:composer-column")!.width < 1040).toBe(true);
  await app.setViewport(1440, 900);
  await tap("关闭右侧抽屉");
  await app.waitUntil(() => app.layout("id:composer-column")?.width === fullWidth);
  await settings();
  await tapPlugin("标签宽度：标准");
  await tapPlugin("会话宽度：标准 720");
  await tap("关闭设置");
  await app.waitUntil(() => app.layout("id:composer-column")?.width === 720);
  expect(app.layout("id:session-tab-s1")?.width).toBe(140);
  expect(app.layout("id:timeline-column")?.width).toBe(720);
  expect(app.value("id:composer-input")).toBe("调整宽度保留草稿");
}, 45000);

test("插件列表按需打开详情和指南，启用状态在返回后保留", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const tap = async (name: string) => {
    await app.waitFor(`label:${name}`);
    await app.press(`label:${name}`);
  };
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await app.waitFor("label:插件详情：输入增强");
  expect(app.shows("label:插件详情：输入预测")).toBe(true);
  expect(app.shows("label:主题配色：暗色")).toBe(false);
  expect(app.shows("label:启用外观")).toBe(false);
  expect(app.shows("label:复制插件目录路径")).toBe(false);
  expect(app.accessibility("label:启用输入增强")?.checked).toBe("false");
  await tap("启用输入增强");
  await app.waitUntil(() => app.accessibility("label:启用输入增强")?.checked === "true");
  await tap("启用提示词库");
  await app.waitFor("label:提示词库 · 提示词库");
  expect(app.shows("label:返回插件列表")).toBe(false);
  await app.wait(300);
  await app.screenshot(".nsh/plugin-switches.png");
  await tap("启用提示词库");
  await app.waitUntil(() => !app.shows("label:提示词库 · 提示词库"));
  await tap("插件详情：输入增强");
  await app.waitFor("label:保存 AI 插件设置");
  await tap("返回插件列表");
  await tap("插件详情：输入增强");
  await app.waitFor("label:保存 AI 插件设置");
  await tap("启用输入增强");
  await app.waitUntil(() => !app.shows("label:保存 AI 插件设置"));
  await tap("返回插件列表");
  expect(app.accessibility("label:启用输入增强")?.checked).toBe("false");
  await tap("开发指南");
  await app.waitFor("label:复制插件目录路径");
  await tap("返回插件列表");
  await app.waitFor("label:插件详情：外观");
  expect(app.shows("label:复制插件目录路径")).toBe(false);
});

test("插件页可原位切换主题、切换动效档位并保留标签预览", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const tap = async (name: string) => {
    await app.waitFor(`label:${name}`);
    await app.press(`label:${name}`);
  };
  const tapPlugin = async (name: string) => {
    const sel = `label:${name}`;
    if (!app.shows(sel)) {
      await app.scroll("id:plugin-settings-scroll", -10000);
      for (let i = 0; i < 24 && !app.shows(sel); i++) await app.scroll("id:plugin-settings-scroll", 300);
    }
    await tap(name);
  };
  const selected = (name: string) => app.accessibility(`label:${name}`)?.selected === true;
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("开发指南");
  await tapPlugin("复制插件目录路径");
  await app.waitUntil(() => app.clipboard() === "C:\\fixture\\nsh-state\\ui-plugins");
  await tapPlugin("复制插件清单模板");
  await app.waitUntil(() => app.clipboard() === pluginCopy.template);
  await tap("返回插件列表");
  await tap("插件详情：外观");
  await tapPlugin("界面动效：一般");
  await app.wait(350);
  expect(selected("界面动效：一般")).toBe(true);
  await tapPlugin("界面动效：关闭");
  await app.waitUntil(() => selected("界面动效：关闭"));
  await tapPlugin("界面动效：极致");
  await app.waitUntil(() => selected("界面动效：极致"));
  await tapPlugin("主题配色：暗色");
  await app.setViewport(1440, 900);
  await app.wait(450);
  expect(selected("主题配色：暗色")).toBe(true);
  await tap("返回插件列表");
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
  await tap("插件详情：外观");
  await tapPlugin("界面动效：一般");
  await app.waitUntil(() => selected("界面动效：一般"));
  await tap("关闭设置");
  await app.waitUntil(() => app.layout("id:composer-caret-trail") === null);
  expect(app.layout("id:composer-caret")).not.toBeNull();
});

test("提示词库预设筛选入口，停用和重扫移除时释放已打开页面", () => {
  const host = createPluginHost({ settingsUpdate: async () => ({ ok: true, settings: {} }) }, () => {});
  host.load({ settings: {}, uiPlugins: { manifests: [promptLibrary], errors: [] } });
  const { locations, surface } = host.extensions;
  expect(locations.palette()).toEqual([]);
  host.configure(promptLibrary.id, true);
  const plugin = locations.sidebar()[0].plugin;
  const page = plugin.contributes!.pages[0];
  expect(locations.palette().map(c => c.id)).toEqual(["library", "quick"]);
  host.configure(plugin.id, true, "compact");
  expect(locations.sidebar()).toEqual([]);
  for (const get of [locations.palette, locations.composer, locations.message, locations.messageMenu]) {
    expect(get().map(c => c.key)).toEqual(["demo.prompts:quick"]);
  }
  surface.set({ plugin, page, mode: "panel" });
  host.configure(plugin.id, false);
  expect(surface()).toBeNull();
  expect(locations.composer()).toEqual([]);
  host.configure(plugin.id, true);
  surface.set({ plugin, page, mode: "page" });
  host.load({ settings: {}, uiPlugins: { manifests: [], errors: [] } });
  expect(surface()).toBeNull();
  expect(locations.palette()).toEqual([]);
});

test("提示词库从侧栏打开页面并将预设追加到草稿，不自动发送", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.press("label:打开设置");
  await app.press("label:设置分类 插件系统");
  await app.waitFor("label:插件详情：提示词库");
  await app.press("label:插件详情：提示词库");
  await app.press("label:启用提示词库");
  await app.press("label:返回插件列表");
  await app.press("label:关闭设置");
  await app.press("label:提示词库 · 提示词库");
  await app.waitFor("id:extension-page");
  await app.screenshot(".nsh/plugin-prompt-library.png");
  await app.press("label:代码审查");
  await app.waitUntil(() => app.value("id:composer-input")?.includes("请审查当前项目的改动") === true);
  expect(app.value("id:composer-input") ?? "").toContain("请审查当前项目的改动");
  expect(app.texts()).toContain("待发送");
  expect(app.texts()).toContain("发送首条消息后生成");
  const first = app.value("id:composer-input");
  await app.setViewport(1440, 900);
  await app.press("label:切换主题");
  await app.press("id:plugin-actions-composer");
  await app.waitFor("label:快捷提示词 · 提示词库");
  await app.press("label:快捷提示词 · 提示词库");
  await app.waitFor("id:extension-panel");
  await app.wait(350);
  await app.screenshot(".nsh/plugin-prompt-panel-dark.png");
  await app.type("id:plugin-filter", "总结");
  await app.waitUntil(() => !app.shows("label:代码审查"));
  await app.press("label:工作总结");
  await app.waitUntil(() => app.value("id:composer-input") === `${first}\n请总结这次会话的关键决策、未解决问题和下一步安排。`);
  await app.press("label:返回工作台");
  await app.waitUntil(() => !app.shows("id:extension-panel"));
  expect(app.texts()).toContain("当前上下文");
});

test("外观插件合并内置项并支持系统字体选择、自定义字体输入与推荐字体", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  const scrollTo = async (selector: string) => {
    if (app.shows(selector)) return;
    await app.scroll("id:plugin-settings-scroll", -10000);
    for (let i = 0; i < 28 && !app.shows(selector); i++) await app.scroll("id:plugin-settings-scroll", 300);
  };
  const tapLabel = async (name: string) => {
    await scrollTo(`label:${name}`);
    await app.waitFor(`label:${name}`);
    await app.press(`label:${name}`);
  };
  const previewFont = () => app.spanStyle("id:appearance-font-preview")?.fontFamily ?? "";

  await app.waitFor("label:打开设置");
  await app.press("label:打开设置");
  await app.press("label:设置分类 插件系统");
  await app.press("label:插件详情：外观");
  await app.waitFor("id:plugin-settings-scroll");
  expect(app.shows("label:启用标签宽度")).toBe(false);
  expect(app.shows("label:启用界面动效")).toBe(false);
  expect(app.shows("label:启用工作台主题")).toBe(false);

  await scrollTo("id:custom-font-name-input");
  await app.type("id:custom-font-name-input", "Custom Font X");
  await app.press("label:应用自定义字体");
  await app.waitUntil(() => previewFont().includes("Custom Font X"));
  const settingsFont = () => app.spanStyle("text:管理内置与本地插件，选择插件查看说明和设置").fontFamily;
  expect(settingsFont()).toBe(previewFont());
  expect(app.spanStyle("text:通用").fontFamily).toBe(previewFont());
  await app.screenshot(".nsh/font-custom-settings.png");

  await tapLabel("从系统已安装字体中选择");
  await app.waitFor("id:system-font-filter");
  await app.type("id:system-font-filter", "Arial");
  await app.waitFor("label:选择字体 Arial");
  await app.press("label:选择字体 Arial");
  await app.waitUntil(() => previewFont().includes("Arial"));
  expect(settingsFont()).toBe(previewFont());
  await app.screenshot(".nsh/font-installed-settings.png");

  await tapLabel("恢复默认");
  await app.waitUntil(() => !previewFont().includes("Arial"));
  expect(settingsFont()).toBe(previewFont());

  await tapLabel("使用推荐字体 MiSans");
  await app.waitUntil(() => previewFont().includes("MiSans"));

  await tapLabel("使用推荐字体 JetBrains Mono");
  await app.waitUntil(() => previewFont().includes("JetBrains Mono"));
  expect(app.accessibility("label:字体类型：代码字体")?.selected).toBe(true);
  expect(settingsFont()).toContain("MiSans");

  await app.press("label:设置分类 关于");
  await app.waitFor("text:版本信息与运行环境");
  expect(app.shows("text:字体许可")).toBe(false);
  expect(app.shows("text:Departure Mono")).toBe(false);
}, 45000);
