import { expect, test } from "nsh/test";
import { applyLanguage } from "./ui/i18n";
import { registerPlugins } from "./ui/plugins/registry";

applyLanguage("zh-CN");

const base = {
  apiVersion: 2,
  id: "sample.tools",
  name: "Tools",
  description: "Declarative tools",
  contributes: {
    commands: [
      { id: "open", title: "Open page", action: { type: "page.open", page: "help" } },
      { id: "insert", title: "Insert", action: { type: "composer.insert", text: "hello" }, locations: ["composer"] },
      { id: "page-action", title: "Page action", action: { type: "drawer.open", tab: "files" }, locations: [] },
    ],
    pages: [{ id: "help", title: "Help", content: [{ type: "text", text: "Safe declarative content" }, { type: "button", command: "page-action" }] }],
  },
  permissions: ["composer.insert"],
  choices: [{ id: "preset", label: "Preset", commands: ["open"] }],
};

const messages = (manifest: unknown) => registerPlugins({ errors: [], manifests: [manifest] }).errors.join("\n");

test("v2 声明式贡献、默认值和预设命令通过校验；v1 语义保留", () => {
  const result = registerPlugins({ errors: [], manifests: [
    { ...base, choices: undefined, permissions: undefined, contributes: { commands: [{ id: "open", title: "Open", action: { type: "drawer.open", tab: "git" } }] } },
    { apiVersion: 1, id: "sample.v1", name: "V1", description: "legacy", choices: [{ id: "one", label: "One", titleBadge: "DEV" }] },
  ] });
  expect(result.errors).toEqual([]);
  expect(result.plugins.at(-2)?.choices).toEqual([{ id: "default", label: "默认" }]);
  expect(result.plugins.at(-2)?.contributes?.commands[0]).toEqual({ id: "open", title: "Open", action: { type: "drawer.open", tab: "git" }, locations: ["palette"], order: 0, icon: "puzzle" });
  expect(result.plugins.at(-1)?.choices[0].titleBadge).toBe("DEV");
  expect(messages({ ...base, choices: [{ id: "x", label: "X", commands: ["open"] }] }).length).toBe(0);
});

test("v2 rejects unknown fields, invalid references, missing permission and unsafe/script-like data", () => {
  expect(messages({ ...base, script: "main.js" })).toContain("不支持的清单字段");
  expect(messages({ ...base, permissions: undefined })).toContain("composer.insert 动作需要声明权限");
  expect(messages({ ...base, contributes: { ...base.contributes, pages: [{ id: "help", title: "Help", content: [{ type: "button", command: "missing" }] }] } })).toContain("页面按钮引用了不存在的命令");
  expect(messages({ ...base, contributes: { ...base.contributes, commands: [{ id: "open", title: "Open", action: { type: "page.open", page: "missing" } }] } })).toContain("命令引用了不存在的页面");
  expect(messages({ ...base, contributes: { ...base.contributes, commands: [{ id: "open", title: "Open", action: { type: "run", code: "x" } }] } })).toContain("不支持的动作类型");
  expect(messages({ ...base, choices: [{ id: "x", label: "X", commands: ["page-action"] }] })).toContain("选项只能引用有入口的命令");
  expect(messages({ ...base, contributes: { ...base.contributes, commands: [{ id: "open", title: "Open", action: { type: "drawer.open", tab: "files" }, unknown: true }] } })).toContain("命令字段或标识无效");
  expect(messages({ ...base, contributes: { commands: [{ id: "hidden", title: "Hidden", action: { type: "drawer.open", tab: "files" }, locations: [] }] } })).toContain("至少需要一个工作台入口");
});

test("v1 continues to reject v2-only choice commands", () => {
  expect(messages({ apiVersion: 1, id: "sample.legacy", name: "Legacy", description: "v1", choices: [{ id: "x", label: "X", titleBadge: "DEV", commands: ["cmd"] }] })).toContain("不支持的选项字段");
});
