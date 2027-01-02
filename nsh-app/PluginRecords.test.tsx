import { expect, open, test } from "nsh/test";
import notes from "./examples/ui-plugins/project-notes.json";
import { createRecords, validRecord } from "./ui/plugins/records";
import { registerPlugins } from "./ui/plugins/registry";

test("项目列表仅接受明确授权的集合，不能自行指定项目或路径", () => {
  const page = notes.contributes.pages[0];
  const block = page.content[0];
  const errors = (content: unknown[], permissions = notes.permissions) => registerPlugins({ manifests: [
    { ...notes, permissions, contributes: { ...notes.contributes, pages: [{ ...page, content }] } },
  ], errors: [] }).errors;
  expect(errors([block])).toEqual([]);
  expect(errors([block], []).length).toBe(1);
  expect(errors([block], ["storage.project", "storage.project"]).length).toBe(1);
  expect(errors([block, block]).length).toBe(1);
  for (const extra of [{ projectId: "p2" }, { path: "custom" }, { collection: "../other" }, { collection: "prototype" }]) {
    expect(errors([{ ...block, ...extra }]).length).toBe(1);
  }
});

test("项目记录：冲突和请求失败保留快照，切换项目后拒绝写入及旧结果", async () => {
  const scope = { pluginId: notes.id, collection: "notes", projectId: "p1" };
  const draft = { id: "", title: "本周安排", body: "第一行\n第二行" };
  const initial = { revision: 2, items: [{ ...draft, id: "r1" }] };
  let active = true, writes = 0;
  const data = createRecords({
    pluginRecordsGet: async () => initial,
    pluginRecordsSave: async payload => {
      writes++;
      expect(payload.projectId).toBe("p1");
      expect(payload.revision).toBe(2);
      if (writes === 1) throw Error("PLUGIN_RECORDS_CONFLICT");
      if (writes === 2) throw Error("写入失败");
      return { revision: 3, items: payload.items };
    },
  }, scope, () => active);
  expect(await data.load()).toBe(true);
  expect(await data.save(draft)).toBe(false);
  expect(data.error()).toContain("其他窗口");
  expect(await data.remove("r1")).toBe(false);
  expect(data.snapshot()).toBe(initial);
  const pending = data.save(draft);
  const duplicate = data.save(draft);
  active = false;
  expect(await duplicate).toBe(false);
  expect(await pending).toBe(false);
  expect(await data.remove("r1")).toBe(false);
  expect(writes).toBe(3);
  expect(data.snapshot()).toBe(initial);
  expect(validRecord({ ...draft, title: " " })).toBe(false);
  expect(validRecord({ ...draft, body: "x".repeat(4097) })).toBe(false);
  expect(validRecord({ ...draft, title: "x".repeat(81) })).toBe(false);
});

test("记录达到上限后只能修改已有项或删除，重新加载显示最新版本", async () => {
  const items = Array.from({ length: 100 }, (_, n) => ({ id: `r${n + 1}`, title: `标题 ${n}`, body: "" }));
  const draft = { id: "", title: "新记录", body: "" };
  let stored = { revision: 1, items };
  const data = createRecords({
    pluginRecordsGet: async () => stored,
    pluginRecordsSave: async payload => stored = { revision: payload.revision + 1, items: payload.items },
  }, { pluginId: notes.id, collection: "notes", projectId: "p1" }, () => true);
  expect(await data.load()).toBe(true);
  expect(await data.save(draft)).toBe(false);
  expect(await data.save({ ...draft, id: "r101" })).toBe(false);
  expect(await data.save({ ...draft, id: "r100" })).toBe(true);
  expect(stored.items.length).toBe(100);
  expect(await data.remove("r50")).toBe(true);
  expect(await data.save(draft)).toBe(true);
  expect(stored.items[0].id).toBe("r50");
  stored = { revision: 5, items: [] };
  expect(await data.load()).toBe(true);
  expect(data.snapshot()).toEqual(stored);
});

test("项目笔记：原生页面创建、搜索、停用保留、跨项目隔离、面板编辑与删除确认", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const tap = async (label: string) => { await app.waitFor(`label:${label}`); await app.press(`label:${label}`); };
  const shot = async (name: string) => { await app.wait(350); await app.screenshot(`.nsh/records-${name}.png`); };
  const entry = "项目笔记 · 项目笔记";
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("开发指南");
  await app.waitFor("label:复制项目笔记示例");
  await app.scroll("id:plugin-settings-scroll", 160);
  await shot("guide");
  await tap("返回插件列表");
  await tap("插件详情：项目笔记");
  await app.waitFor("text:本地存储 · 记录按项目隔离，停用插件后保留。");
  await tap("启用项目笔记");
  await tap("关闭设置");
  await tap(entry);
  await app.waitFor("text:当前项目：Alpha");
  await tap("新增记录");
  await app.type("id:record-title", "发布前检查");
  await app.type("id:record-body", "确认文档与版本号一致");
  await shot("editor");
  await tap("保存记录");
  await app.waitFor("label:编辑记录：发布前检查");
  await app.type("id:records-search", "文档");
  expect(app.shows("label:编辑记录：发布前检查")).toBe(true);
  await shot("list");
  await app.type("id:records-search", "不存在");
  await app.waitFor("text:没有匹配的内容");
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("插件详情：项目笔记");
  await tap("启用项目笔记");
  await tap("关闭设置");
  await app.waitUntil(() => !app.shows("id:project-records") && !app.shows(`label:${entry}`));
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("插件详情：项目笔记");
  await tap("启用项目笔记");
  await tap("关闭设置");
  await tap("项目 Beta");
  await tap(entry);
  await app.waitFor("text:当前项目：Beta");
  await app.waitFor("text:此项目还没有记录。点击新增开始记录。");
  expect(app.shows("label:编辑记录：发布前检查")).toBe(false);
  await tap("返回工作台");
  await tap("项目 Alpha");
  await app.setViewport(1440, 900);
  await tap("切换主题");
  await app.press("id:plugin-actions-composer");
  await tap("随手记 · 项目笔记");
  await app.waitFor("id:extension-panel");
  await tap("编辑记录：发布前检查");
  await app.type("id:record-body", "已完成");
  await shot("panel-dark");
  await tap("保存记录");
  await app.waitUntil(() => app.texts().some(t => t.includes("已完成")));
  await tap("编辑记录：发布前检查");
  expect(app.value("id:record-body")).toContain("已完成");
  await tap("删除记录");
  await app.waitFor("text:删除这条记录？此操作无法撤销。");
  await tap("确认删除记录");
  await app.waitFor("text:此项目还没有记录。点击新增开始记录。");
});
