import { expect, open, test } from "nsh/test";
import { registerPlugins, type Plugin } from "./ui/plugins/registry";
import { createPluginValues } from "./ui/plugins/pluginValues";

const manifest = {
  apiVersion: 2,
  id: "demo.values",
  name: "值测试",
  description: "插件设置测试",
  permissions: ["composer.insert"],
  contributes: {
    settings: [
      { id: "question", label: "补充问题", type: "text", default: "" },
      { id: "include-tests", label: "包含测试", type: "toggle", default: false },
      { id: "tone", label: "语气", type: "select", default: "简洁", options: ["简洁", "详细"] },
    ],
    commands: [{ id: "insert", title: "插入", locations: ["palette"], shortcut: "mod+alt+r", action: { type: "composer.insert", text: "静态文本", settings: ["question", "include-tests", "tone"] } }],
    pages: [],
  },
};

function pluginFrom(raw: unknown = manifest): Plugin {
  const result = registerPlugins({ manifests: [raw], errors: [] });
  expect(result.errors).toEqual([]);
  return result.plugins.find((item) => item.id === "demo.values")!;
}

test("插件设置表单可见、保存后重开保留，并按声明顺序追加到草稿", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const tap = async (label: string) => { await app.waitFor(`label:${label}`); await app.press(`label:${label}`); };
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("插件详情：提示词库");
  await tap("启用提示词库");
  await app.waitFor("label:包含测试建议");
  expect(app.texts()).toContain("包含测试建议");
  await app.type("label:审查重点", "边界条件");
  await tap("包含测试建议");
  await tap("改写语气：详细");
  await tap("保存插件设置");
  await tap("返回插件列表");
  await tap("插件详情：提示词库");
  expect(app.accessibility("label:包含测试建议")?.checked).toBe("true");
  expect(app.accessibility("label:改写语气：详细")?.selected).toBe(true);
  await app.wait(350);
  await app.screenshot(".nsh/plugin-fields.png");
  await tap("关闭设置");
  await tap("提示词库 · 提示词库");
  await tap("代码审查");
  await app.waitUntil(() => (app.value("id:composer-input") ?? "").includes("包含测试建议"));
  expect(app.value("id:composer-input")).toContain("请审查当前项目的改动");
  expect(app.value("id:composer-input")).toContain("。\n边界条件\n包含测试建议");
  expect(app.texts()).toContain("待发送");
});


test("v2 插件设置 schema 严格校验字段、默认值、选项和 action 引用", () => {
  expect(pluginFrom().contributes?.settings?.length).toBe(3);
  expect(pluginFrom().contributes?.commands[0].shortcut).toBe("mod+alt+r");
  const badManifests = [
    { ...manifest, contributes: { ...manifest.contributes, commands: [{ ...manifest.contributes.commands[0], shortcut: "mod+k" }] } },
    { ...manifest, contributes: { ...manifest.contributes, commands: [{ ...manifest.contributes.commands[0], shortcut: "mod+alt+R" }] } },
    { ...manifest, contributes: { ...manifest.contributes, commands: [{ ...manifest.contributes.commands[0], shortcut: "mod+alt+r" }, { ...manifest.contributes.commands[0], id: "second", shortcut: "mod+alt+r" }] } },
    { ...manifest, contributes: { ...manifest.contributes, settings: [{ id: "x", label: "坏", type: "wat", default: "" }] } },
    { ...manifest, contributes: { ...manifest.contributes, settings: [{ id: "x", label: "坏", type: "text", default: "x", extra: true }] } },
    { ...manifest, contributes: { ...manifest.contributes, settings: [{ id: "x", label: "坏", type: "select", default: "x", options: ["x", "x"] }] } },
    { ...manifest, contributes: { ...manifest.contributes, commands: [{ ...manifest.contributes.commands[0], action: { type: "composer.insert", text: "静态文本", settings: ["missing"] } }] } },
  ];
  for (const invalid of badManifests) {
    expect(registerPlugins({ manifests: [invalid], errors: [] }).errors.length).toBe(1);
  }
});

test("插件设置按当前 schema 纠正已存值，成功保存后生效，失败不生效，空对象恢复默认", async () => {
  const writes: Record<string, unknown>[] = [];
  const errors: string[] = [];
  let shouldFail = false;
  const values = createPluginValues({ settingsUpdate: async patch => {
    writes.push(patch);
    return { ok: !shouldFail, settings: {} };
  } }, message => errors.push(message));
  const plugin = pluginFrom();
  values.load({ "demo.values": { question: "旧值", "include-tests": "invalid" as unknown as boolean, removed: "ignored" } });
  expect(values.get(plugin)).toEqual({ question: "旧值", "include-tests": false, tone: "简洁" });
  expect(await values.save(plugin, { question: "新问题", "include-tests": true, tone: "详细" })).toBe(true);
  expect(values.get(plugin)).toEqual({ question: "新问题", "include-tests": true, tone: "详细" });
  expect(writes[0]).toEqual({ uiPluginValues: { "demo.values": { question: "新问题", "include-tests": true, tone: "详细" } } });
  shouldFail = true;
  expect(await values.save(plugin, { question: "未保存", "include-tests": false, tone: "简洁" })).toBe(false);
  expect(values.get(plugin).question).toBe("新问题");
  expect(errors.length).toBe(1);
  shouldFail = false;
  expect(await values.save(plugin, {})).toBe(true);
  expect(values.get(plugin)).toEqual({ question: "", "include-tests": false, tone: "简洁" });
  expect(writes[2]).toEqual({ uiPluginValues: { "demo.values": {} } });
});

test("插件设置拒绝未声明字段和 schema 外值，并报告保存忙碌状态", async () => {
  let release = () => {};
  const values = createPluginValues({ settingsUpdate: async () => new Promise(resolve => {
    release = () => resolve({ ok: true, settings: {} });
  }) }, () => {});
  const plugin = pluginFrom();
  values.load();
  expect(await values.save(plugin, { injected: "x" })).toBe(false);
  expect(await values.save(plugin, { question: "x", "include-tests": false, tone: "未知" })).toBe(false);
  const pending = values.save(plugin, { question: "x" });
  expect(values.busy(plugin.id)).toBe(true);
  expect(await values.save(plugin, { question: "y" })).toBe(false);
  release();
  expect(await pending).toBe(true);
  expect(values.busy(plugin.id)).toBe(false);
  expect(values.get(plugin)).toEqual({ question: "x", "include-tests": false, tone: "简洁" });
});
