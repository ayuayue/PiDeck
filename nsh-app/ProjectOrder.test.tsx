import { expect, open, test, type App } from "nsh/test";
import { moveProject } from "./ui/projectOrder";

const alpha = "label:项目 Alpha";
const beta = "label:项目 Beta";
const gamma = "label:项目 Gamma";

async function openProjects() {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor(alpha);
  return app;
}

function offset(app: App, from: string, to: string, edge: "before" | "after") {
  const source = app.layout(from);
  const target = app.layout(to);
  if (!source || !target) throw new Error(`Missing project row: ${from} or ${to}`);
  return { y: target.y - source.y + (edge === "before" ? -10 : 10) };
}

function above(app: App, a: string, b: string) {
  const first = app.layout(a);
  const second = app.layout(b);
  return !!first && !!second && first.y < second.y;
}

test("project order moves in both directions and rejects stale or unchanged drops", () => {
  const ids = ["a", "b", "c", "d"];
  expect(moveProject(ids, "a", "c", "after")).toEqual(["b", "c", "a", "d"]);
  expect(moveProject(ids, "d", "a", "before")).toEqual(["d", "a", "b", "c"]);
  expect(moveProject(ids, "b", "a", "after")).toBe(null);
  expect(moveProject(ids, "a", "b", "before")).toBe(null);
  expect(moveProject(ids, "a", "a", "after")).toBe(null);
  expect(moveProject(ids, "gone", "a", "after")).toBe(null);
  expect(moveProject(ids, "a", "gone", "after")).toBe(null);
  expect(ids).toEqual(["a", "b", "c", "d"]);
});

test("sidebar drag reorders local and legacy project trees, restores order and preserves expansion", async () => {
  const app = await openProjects();
  await app.press("label:添加目录");
  await app.type("输入或粘贴目录路径，例如 D:\\work\\project", "C:\\work\\Gamma");
  await app.press("label:添加项目");
  await app.waitFor(gamma);
  expect(above(app, alpha, gamma)).toBe(true);
  await app.dragAndHold(gamma, offset(app, gamma, alpha, "before"));
  expect(app.shows("id:project-insert-before")).toBe(true);
  await app.drop();
  await app.waitUntil(() => above(app, gamma, alpha));
  expect(app.shows("id:project-insert-before")).toBe(false);
  expect(above(app, gamma, "label:新建会话 Gamma")).toBe(true);
  expect(above(app, "label:会话 重构 PiDeck", "label:会话 修复登录")).toBe(true);
  await app.press("label:活动");
  await app.press("label:项目");
  await app.waitUntil(() => above(app, gamma, alpha));
  await app.press("label:刷新项目与会话");
  await app.waitFor(gamma);
  await app.dragAndHold(gamma, offset(app, gamma, alpha, "after"));
  expect(app.shows("id:project-insert-after")).toBe(true);
  await app.drop();
  await app.waitUntil(() => above(app, alpha, gamma));
  await app.press(gamma);
  expect(app.shows("label:新建会话 Gamma")).toBe(false);
});

test("project drag respects membership, persists within a group and survives group edits", async () => {
  const app = await openProjects();
  await app.drag(alpha, offset(app, alpha, beta, "before"));
  expect(above(app, beta, alpha)).toBe(true);
  await app.press("label:编辑分组 客户端");
  await app.press("label:勾选项目 Alpha");
  await app.press("label:保存分组");
  await app.waitUntil(() => !app.shows("label:保存分组"));
  expect(above(app, beta, alpha)).toBe(true);
  await app.drag(alpha, offset(app, alpha, beta, "before"));
  await app.waitUntil(() => above(app, alpha, beta));
  await app.press("label:刷新项目与会话");
  await app.waitFor(beta);
  await app.drag(beta, offset(app, beta, alpha, "before"));
  await app.waitUntil(() => above(app, beta, alpha));
  await app.press("label:编辑分组 客户端");
  await app.press("label:保存分组");
  await app.waitUntil(() => !app.shows("label:保存分组"));
  await app.press("label:折叠分组 客户端");
  await app.waitUntil(() => !app.shows(alpha));
  await app.press("label:展开分组 客户端");
  await app.waitFor(alpha);
  expect(above(app, beta, alpha)).toBe(true);
});

test("dragging across the pinned boundary cannot unpin or displace a project", async () => {
  const app = await openProjects();
  await app.press("label:编辑分组 客户端");
  await app.press("label:删除分组");
  await app.waitUntil(() => !app.shows("label:编辑分组 客户端"));
  expect(above(app, beta, alpha)).toBe(true);
  await app.dragAndHold(alpha, offset(app, alpha, beta, "before"));
  expect(app.shows("id:project-insert-before")).toBe(false);
  await app.drop();
  expect(above(app, beta, alpha)).toBe(true);
});
