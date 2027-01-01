import { expect, open, test } from "nsh/test";
import { NSH_KNOWN_ISSUES_URL } from "./ui/nshFeedback";

test("关于页只在用户点击后打开反馈草稿和已知问题链接", async () => {
  const app = await open("./ui/ShellPreview.tsx", { platform: "windows", width: 1040, height: 640 });
  await app.waitFor("label:新建会话");
  await app.press("label:打开设置");
  await app.press("label:设置分类 关于");
  await app.waitFor("label:报告问题");
  expect(app.openedUrls()).toEqual([]);
  await app.press("label:报告问题");
  const draft = app.openedUrls()[0];
  expect(draft.startsWith("https://github.com/ayuayue/PiDeck/issues/new?body=")).toBe(true);
  const body = decodeURIComponent(draft.split("?body=")[1]);
  expect(body).toContain("- Architecture: NSH");
  expect(body).toContain("- OS: Windows");
  expect(body.includes("C:\\")).toBe(false);
  await app.press("label:查看已知问题");
  expect(app.openedUrls()[1]).toBe(NSH_KNOWN_ISSUES_URL);
});

test("浏览器不可用时复制已知问题链接（模拟）", async () => {
  const app = await open("./ui/ShellPreview.tsx", { platform: "windows", width: 1040, height: 640 });
  await app.waitFor("label:新建会话");
  await app.press("label:打开设置");
  await app.press("label:设置分类 关于");
  await app.failOpenUrls("https://github.com/*");
  await app.press("label:查看已知问题");
  expect(app.clipboard()).toBe(NSH_KNOWN_ISSUES_URL);
});
