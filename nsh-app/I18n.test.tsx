import { expect, open, test } from "nsh/test";
import { applyLanguage } from "./ui/i18n";
import { buildGoalPrompt, computeGoalProgress, createSessionGoal } from "./ui/goalMode";
import { selectTraySessions } from "./ui/TrayPopover";
import { createWorkbench } from "./ui/workbench";

test("localized progress leaves agent prompts and dictionary-shaped user titles unchanged", () => {
  const goal = createSessionGoal({ goal: "保留用户目标", steps: ["- [ ] 新建会话"], maxTurns: 2, now: 1000 });
  const wb = createWorkbench();
  wb.globalSessions.set([{ id: "literal", projectId: "p", title: "新建会话", source: "pi", status: "idle", updatedAt: 1000, model: "m", provider: "p", filePath: "/fixture/session", backend: "pi", archivePath: "" }]);
  applyLanguage("zh-CN");
  const prompt = buildGoalPrompt(goal, "start");
  expect(computeGoalProgress(goal).turnLabel).toBe("第 0/2 轮");
  applyLanguage("en");
  expect(computeGoalProgress(goal).turnLabel).toBe("Turn 0/2");
  expect(computeGoalProgress(goal).stepLabel).toBe("0/1 steps");
  expect(buildGoalPrompt(goal, "start")).toBe(prompt);
  expect(selectTraySessions(wb)[0].title).toBe("新建会话");
  applyLanguage("system");
});

test("interface language follows system and switches in place without changing content", async () => {
  const app = await open("./testing/I18nPreview.tsx", { locale: "en-US", platform: "windows", width: 1040, height: 640 });
  await app.waitFor("text:New session");
  await app.press("id:language-zh-CN");
  await app.waitFor("text:新建会话");
  await app.setLocaleSettings({ languages: ["en-US"] });
  expect(app.texts("id:translated")).toEqual(["新建会话"]);
  await app.press("id:language-system");
  await app.waitFor("text:New session");
  await app.setLocaleSettings({ languages: ["zh-Hans-CN"] });
  await app.waitFor("text:新建会话");
  await app.press("id:language-en");
  await app.waitFor("text:New session");
  expect(app.texts("id:unchanged")).toEqual(["用户内容：Keep this 原文"]);
});

test("English timeline localizes actions but preserves user messages and model output", async () => {
  const app = await open("./ui/ShellPreview.tsx", { locale: "en-US", platform: "windows", width: 1440, height: 900 });
  await app.waitFor("label:新建会话");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:language-en");
  await app.press("id:language-en");
  await app.waitFor("text:Interface language");
  await app.keyboard.press("escape");
  await app.press("label:Resume latest session");
  await app.waitFor("label:Quick reply: Show preview");
  await app.waitFor("label:Quick reply: Try another style");
  expect(app.texts().includes("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。")).toBe(true);
  expect(app.texts().includes("测试全部通过，第一版界面已可上手。")).toBe(true);
});

test("settings language updates the mounted shell and survives settings reload", async () => {
  const app = await open("./ui/ShellPreview.tsx", { locale: "en-US", platform: "windows", width: 1440, height: 900 });
  await app.waitFor("label:新建会话");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:language-en");
  await app.press("id:language-en");
  await app.waitFor("text:Interface language");
  await app.keyboard.press("escape");
  await app.waitFor("label:New session");
  await app.waitFor("text:Context");
  await app.waitFor("text:Files");
  await app.waitFor("text:Terminal");
  // A user-created Chinese title is data, not a dictionary key.
  expect(app.texts().some((s) => s.includes("重构 PiDeck"))).toBe(true);
  await app.keyboard.press("mod+,");
  await app.waitFor("text:Interface language");
  await app.press("id:language-zh-CN");
  await app.waitFor("text:界面语言");
  await app.keyboard.press("escape");
  await app.waitFor("label:新建会话");
});
