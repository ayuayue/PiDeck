import { expect, open, test } from "nsh/test";

test("ACP 授权卡在宽窄会话栏都保持三个操作单行等高，拒绝后取消操作", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.waitUntil(() => app.shows("label:打开会话 重构 PiDeck"));
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:更多会话操作"));
  await app.type("text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）", "需要审批");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.shows("label:拒绝"), { timeout: 4000 });

  const checkActions = () => {
    const once = app.layout("label:允许本次")!;
    for (const label of ["允许本次", "始终允许", "拒绝"]) {
      const button = app.layout(`label:${label}`)!;
      const text = app.layout(`text:${label}`)!;
      expect(button.y).toBe(once.y);
      expect(button.height).toBe(once.height);
      expect(text.height).toBe(app.layout("text:允许本次")!.height);
      expect(text.clipped).toBe(false);
    }
  };
  checkActions();
  const wide = app.layout("label:允许本次")!;
  const title = app.layout("text:写入 README.md")!;
  expect(title.y + title.height).toBeGreaterThan(wide.y);
  await app.setViewport(1040, 640);
  await app.waitUntil(() => app.layout("label:允许本次")!.x < wide.x);
  checkActions();
  const compactTitle = app.layout("text:写入 README.md")!;
  expect(compactTitle.y + compactTitle.height).toBeLessThan(app.layout("label:允许本次")!.y);
  await app.press("label:拒绝");
  await app.waitUntil(() => app.texts().includes("审批被拒绝，操作已取消。"), { timeout: 4000 });
  expect(app.shows("label:允许本次")).toBe(false);
});
