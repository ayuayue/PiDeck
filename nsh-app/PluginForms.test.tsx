import { signal } from "nsh";
import { expect, open, test } from "nsh/test";
import issue from "./examples/ui-plugins/issue-template.json";
import { runPluginAction, type PluginSurface } from "./ui/plugins/actions";
import { appendPluginForm, composePluginForm, pluginFormScope } from "./ui/plugins/forms";
import { createPluginHost } from "./ui/plugins/host";
import { registerPlugins } from "./ui/plugins/registry";
import type { Workbench } from "./ui/workbench";

const { commands, pages } = issue.contributes;
const block = pages[0].content[0];
const [summary, steps, frequency, testAdvice] = block.fields;
const input = { summary: "无法打开", steps: "打开项目\n点击文件", frequency: "每次", test: true };
const expected = "请帮我分析以下问题：\n问题简述：无法打开\n复现步骤：打开项目\n点击文件\n出现频率：每次\n请附上回归测试建议";

test("临时表单：权限、位置、输入上限与专用命令约束", () => {
  const errors = (content: unknown[], permissions = issue.permissions, actions: unknown[] = commands) => registerPlugins({
    manifests: [{ ...issue, permissions, contributes: { commands: actions, pages: [{ ...pages[0], content }] } }], errors: [],
  }).errors;
  expect(errors([block])).toEqual([]);
  expect(errors([block], []).length).toBe(1);
  expect(errors([block], issue.permissions, [...commands.slice(0, 2), { ...commands[2], locations: ["palette"] }]).length).toBe(1);
  for (const content of [[block, block], [block, { type: "text", text: "after" }], [{ type: "button", command: "append" }, block],
    [{ ...block, command: "open" }], [{ ...block, command: "missing" }], [{ ...block, autoSend: true }]]) {
    expect(errors(content).length).toBe(1);
  }
  for (const fields of [[], Array.from({ length: 13 }, (_, i) => ({ ...summary, id: `a${i}` })), [summary, summary],
    [{ ...summary, required: "yes" }], [{ ...summary, default: "a\nb" }], [{ ...steps, default: "a\u0000b" }],
    [{ ...steps, maxLength: 2001 }], [{ ...steps, maxLength: 0 }], [{ ...steps, default: "a".repeat(2001) }],
    [{ ...frequency, options: ["x", "x"] }], [{ ...testAdvice, required: true }], [{ ...steps, bind: "session.title" }]]) {
    expect(errors([{ ...block, fields }]).length).toBe(1);
  }
});

function fixture() {
  const plugins = createPluginHost({ settingsUpdate: async () => ({ ok: true, settings: {} }) }, () => {});
  const settings = { theme: "bright-white", uiPluginPrefs: { [issue.id]: { enabled: true, choice: "default" } } };
  plugins.load({ settings, uiPlugins: { manifests: [issue], errors: [] } });
  const plugin = plugins.catalog().plugins.find(p => p.id === issue.id)!;
  const page = plugin.contributes!.pages[0];
  const surface: PluginSurface = { plugin, page, mode: "panel" };
  plugins.extensions.surface.set(surface);
  const form = page.content.find(c => c.type === "form")!;
  const session = { id: "s", projectId: "p", backend: "pi", filePath: "fixture" };
  const project = { id: "p" };
  const wb = { plugins, selectedProject: () => project, projects: () => [project], selectedSession: () => session,
    selectedSessionId: signal("s"), selectedProjectId: signal("p"), view: () => "session", draft: signal("原文") } as unknown as Workbench;
  const scope = pluginFormScope(wb);
  const append = () => appendPluginForm(wb, surface, form, scope, input);
  return { plugins, wb, form, session, append, settings };
}

test("预览和写入使用相同文本，忽略空项，拒绝超限及非法值", async () => {
  const { wb, form, append } = fixture();
  const preview = (v: typeof input) => composePluginForm("请帮我分析以下问题：", form, v);
  expect(preview(input)).toBe(expected);
  expect(preview({ ...input, steps: "", test: false })).toBe("请帮我分析以下问题：\n问题简述：无法打开\n出现频率：每次");
  for (const bad of [{ summary: "  " }, { summary: "a\nb" }, { frequency: "x" }, { steps: "x".repeat(2001) }]) {
    expect(preview({ ...input, ...bad })).toBe(null);
  }
  await runPluginAction(wb, `${issue.id}:append`);
  expect(wb.draft()).toBe("原文");
  expect(await append()).toBe(true);
  expect(await append()).toBe(false);
  expect(wb.draft()).toBe(`原文\n${expected}`);
});

test("表单写入前拒绝只读、跨项目、切换会话、撤权和重新扫描后的旧提交", async () => {
  const { plugins, wb, session, append, settings } = fixture();
  session.filePath = "";
  expect(await append()).toBe(false);
  session.filePath = "fixture";
  session.projectId = "other";
  expect(await append()).toBe(false);
  session.projectId = "p";
  session.id = "next";
  wb.selectedSessionId.set("next");
  expect(await append()).toBe(false);
  session.id = "s";
  wb.selectedSessionId.set("s");
  plugins.extensions.surface()!.plugin.permissions = [];
  expect(await append()).toBe(false);
  plugins.extensions.surface()!.plugin.permissions = ["composer.insert"];
  plugins.load({ settings, uiPlugins: { manifests: [{ ...issue, name: "更新的模板" }], errors: [] } });
  expect(await append()).toBe(false);
  expect(wb.draft()).toBe("原文");
});

test("问题反馈模板：本次填写、预览、追加和面板会话隔离", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const tap = async (label: string) => { await app.waitFor(`label:${label}`); await app.press(`label:${label}`); };
  const shot = async (name: string) => { await app.wait(300); await app.screenshot(`.nsh/form-${name}.png`); };
  const page = "问题反馈模板 · 问题反馈";
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("开发指南");
  await app.waitFor("label:复制问题反馈模板示例");
  await app.scroll("id:plugin-settings-scroll", 310);
  await shot("guide");
  await tap("返回插件列表");
  await tap("插件详情：问题反馈模板");
  await tap("启用问题反馈模板");
  await tap("关闭设置");
  await tap("项目 Alpha");
  await tap(page);
  await app.waitFor("text:请先填写必填项并检查输入。");
  await tap("追加到草稿");
  await app.type("label:问题简述", "丢弃");
  await tap("返回工作台");
  await tap(page);
  await app.waitFor("label:问题简述");
  expect(app.value("label:问题简述")).toBe("");
  await app.type("label:问题简述", input.summary);
  await app.paste("label:复现步骤", { text: input.steps });
  await tap("出现频率：每次");
  await tap("请附上回归测试建议");
  await app.waitUntil(() => app.texts().includes(expected));
  await shot("page");
  await app.scroll("id:extension-scroll", 500);
  await shot("preview");
  await tap("追加到草稿");
  await app.waitUntil(() => app.value("id:composer-input") === expected);
  await app.setViewport(1440, 900);
  await tap("会话 重构 PiDeck");
  await tap("切换主题");
  await app.press("id:plugin-actions-composer");
  await tap("填写反馈 · 问题反馈模板");
  await app.waitFor("label:问题简述");
  await app.type("label:问题简述", "面板内容");
  await shot("panel-dark");
  await tap("会话 修复登录");
  await app.waitUntil(() => app.value("label:问题简述") === "");
  await tap("会话 重构 PiDeck");
  expect(app.value("label:问题简述")).toBe("");
  await app.type("label:问题简述", "仅限当前项目");
  await tap("项目 Beta");
  await app.waitUntil(() => app.value("label:问题简述") === "");
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("插件详情：问题反馈模板");
  await tap("启用问题反馈模板");
  await tap("关闭设置");
  await app.waitUntil(() => !app.shows("id:plugin-draft-form"));
});
