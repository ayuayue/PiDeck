import { expect, open, test } from "nsh/test";
import { applyLanguage } from "./ui/i18n";
import { formatElapsed } from "./ui/activityClock";
import { createEditorPaneState } from "./ui/editorPaneState";
import { buildGoalPrompt, computeGoalProgress, createSessionGoal } from "./ui/goalMode";
import { selectTraySessions } from "./ui/TrayPopover";
import { networkDiagnostic, networkRoute } from "./ui/network";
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

test("activity timing and open diff labels follow the language without changing filenames", () => {
  const pane = createEditorPaneState();
  applyLanguage("zh-CN");
  pane.openGitDiff("");
  expect(pane.activeTab()?.name).toBe("全部更改 · Git");
  expect(formatElapsed(3723000)).toBe("1小时2分3秒");
  applyLanguage("en");
  expect(formatElapsed(9000)).toBe("9s");
  expect(formatElapsed(62000)).toBe("1m 2s");
  expect(formatElapsed(3723000)).toBe("1h 2m 3s");
  expect(pane.activeTab()?.name).toBe("All changes · Git");
  pane.openGitDiff("src/新建会话");
  expect(pane.activeTab()?.name).toBe("新建会话 · Git");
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
  await app.press("label:Share message 2");
  await app.press("label:Add to selection 1");
  await app.waitFor("text:2 selected");
  await app.waitFor("label:Create share image");
  await app.press("label:Copy Plain text");
  await app.waitFor("label:Share message 2");
  expect(app.clipboard()).toContain("Me:\n继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。");
  expect(app.clipboard()).toContain("Assistant:\n已读取 ui/AppShell.tsx");
  expect(app.texts().includes("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。")).toBe(true);
  expect(app.texts().includes("测试全部通过，第一版界面已可上手。")).toBe(true);
  await app.press("label:View session usage");
  await app.waitFor("text:Session usage");
  await app.waitFor("text:Time to first token");
  await app.waitFor("label:Choose pinned metric");
});

test("network diagnostics translate timings and status without changing custom profile names", () => {
  applyLanguage("en");
  expect(networkDiagnostic("服务可达（HTTP 302），未跟随重定向")).toBe("Service reachable (HTTP 302); redirect not followed");
  expect(networkDiagnostic("请求路径：环境变量 HTTPS_PROXY · http://example.org")).toBe("Route: Environment variable HTTPS_PROXY · http://example.org");
  expect(networkRoute("新建会话 · http://example.org")).toBe("新建会话 · http://example.org");
  expect(networkDiagnostic("到代理的 TCP 连接：1.2 ms")).toBe("TCP connection to proxy: 1.2 ms");
  expect(networkDiagnostic("HTTP 200，总耗时 17.1 ms")).toBe("HTTP 200, total 17.1 ms");
  applyLanguage("system");
});

test("English settings cover built-in categories, preset descriptions and import sources", async () => {
  const app = await open("./ui/ShellPreview.tsx", { platform: "windows", width: 1440, height: 900 });
  await app.waitFor("label:新建会话");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:language-en");
  await app.press("id:language-en");
  await app.waitFor("text:Interface language");
  // The fixture has no custom settings content. Keep the language endonym and exclude the chat behind the modal.
  const untranslated = () => {
    const panel = app.texts("id:settings-dialog-panel").join("");
    expect(panel).toContain("Settings");
    return panel.replace("简体中文", "").match(/[一-龥]+/g) ?? [];
  };
  expect(untranslated()).toEqual([]);
  for (const section of ["Plugins", "Models & providers", "MCP & extensions", "ACP tool", "Network", "Memory",
    "Remote access", "Session import", "Data & indexing", "Software updates", "About", "Support the developer"]) {
    await app.press("label:Settings category: " + section);
    await app.waitFor("text:" + section);
    if (section === "Plugins") await app.waitFor("label:Interface motion: Normal");
    if (section === "MCP & extensions") {
      await app.press("label:Built-in servers");
      await app.waitFor("label:Search built-in servers");
    }
    expect(untranslated()).toEqual([]);
  }
  await app.press("label:Settings category: ACP tool");
  await app.press("label:ACP presets");
  await app.waitFor("label:Filter ACP presets");
  expect(untranslated()).toEqual([]);
  await app.press("label:Settings category: Models & providers");
  await app.press("label:Add model provider");
  await app.waitFor("text:Featured gateway");
  expect(untranslated()).toEqual([]);
});

test("new settings sections switch languages, including network test results and profile validation", async () => {
  const app = await open("./ui/ShellPreview.tsx", { platform: "windows", width: 1440, height: 900 });
  await app.waitFor("label:新建会话");
  await app.keyboard.press("mod+,");
  await app.waitFor("id:language-en");
  await app.press("id:language-en");
  await app.waitFor("text:Interface language");
  await app.press("label:Settings category: Network");
  await app.waitFor("text:No proxy detected");
  await app.press("label:Test connection");
  await app.waitFor("text:Service reachable (HTTP 401)");
  expect(app.texts().includes("TCP connection: 2 ms · TLS handshake: 15 ms")).toBe(true);
  await app.press("label:Proxy mode Manual");
  await app.press("label:Add proxy profile");
  await app.type("label:Proxy profile name", "新建会话");
  await app.press("label:Save network settings");
  await app.waitFor("text:新建会话: Enter the protocol, host and port without credentials.");
  await app.press("label:Settings category: MCP & extensions");
  await app.waitFor("text:Local Pi user settings apply after restarting the agent. Project settings can override them.");
  await app.press("label:Settings category: Support the developer");
  await app.waitFor("text:Buy the author a coffee");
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
