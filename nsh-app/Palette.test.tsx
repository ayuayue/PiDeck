import { expect, open, test } from "nsh/test";

test("palette search filters commands", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.keyboard.press("mod+k");
  await app.waitUntil(() => app.texts().includes("切换到活动"));
  const before = app.layout("id:command-palette-content");
  await app.type("text:搜索会话、项目或命令…", "Alpha");
  await app.waitUntil(() => !app.texts().includes("切换到活动"), { timeout: 2000 });
  expect(app.texts()).not.toContain("切换到活动");
  const after = app.layout("id:command-palette-content");
  if (!before || !after) throw new Error("缺少命令面板");
  expect(after.height).toBeLessThan(before.height);
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
});