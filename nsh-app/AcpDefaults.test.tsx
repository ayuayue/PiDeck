import { expect, open, test } from "nsh/test";
import { makeAcpWorkbench } from "./testing/acpDefaults";

test("ACP 启动前显示工具目录，切换工具时隔离模型和预设", () => {
  const { wb, calls } = makeAcpWorkbench();
  try {
    expect(calls).toEqual([]);
    expect(wb.chat.models().map((model) => model.id)).toEqual(["m1", "m2"]);
    expect(wb.chat.model()).toBe(null);
    expect(wb.chat.configOptions().find((opt) => opt.id === "mode")?.currentValue).toBe("default");
    expect(wb.chat.configOptions().find((opt) => opt.id === "thought_level")?.currentValue).toBe("");
    wb.chooseBackend("codex");
    expect(wb.chat.models()).toEqual([]);
    expect(wb.chat.configOptions()[0].currentValue).toBe("ask");
    wb.chooseBackend("custom");
    expect(wb.chat.configOptions()).toEqual([]);
    expect(calls).toEqual([]);
  } finally { wb.goHome(); }
});

test("ACP 冷启动可直接发送，历史配置优先于工具预览", async () => {
  const { wb, calls } = makeAcpWorkbench(false);
  try {
    expect(wb.chat.models()).toEqual([]);
    wb.draft.set("直接发送");
    await wb.send();
    expect(calls).toEqual(["open", "send:m1:low"]);
    wb.goHome();
    wb.sessions.set([{ id: "history", title: "历史会话", projectId: "p", source: "acp", backend: "acp",
      filePath: "", archivePath: "history.json", acpToolId: "buddy", acpResumable: true,
      status: "ready", updatedAt: 1, model: "m2", provider: "CodeBuddy" }]);
    wb.selectSession("history");
    for (let i = 0; i < 30; i++) await Promise.resolve();
    expect(wb.chat.model()?.id).toBe("m2");
    expect(wb.chat.configOptions()[0].currentValue).toBe("acceptEdits");
    expect(calls).toEqual(["open", "send:m1:low"]);
  } finally { wb.goHome(); }
}, 3000);

test("ACP 启动期间选择预设、模型和思考档位，首条消息等待全部选择生效", async () => {
  let resolve!: () => void;
  const gate = new Promise<void>((done) => { resolve = done; });
  const { wb, calls } = makeAcpWorkbench(true, gate);
  try {
    await wb.setModel("CodeBuddy", "m2");
    await wb.setThinking("high");
    await wb.setConfigOption("mode", "acceptEdits");
    wb.draft.set("按选定配置发送");
    const sending = wb.send();
    expect(calls).toEqual(["open"]);
    resolve();
    await sending;
    expect(calls).toEqual(["open", "config:mode:acceptEdits", "model:m2", "thinking:high", "send:m2:high"]);
  } finally { resolve(); wb.goHome(); }
}, 3000);

test("ACP 新草稿优先工具配置模型，预选和手动换模均不启动运行时", async () => {
  const { wb, calls } = makeAcpWorkbench();
  try {
    const settings = wb.settings()!;
    const tool = settings.acp.tools.find((item) => item.id === "buddy")!;
    tool.defaultModelId = "m2";
    tool.sessionPreview = { ...tool.sessionPreview!, defaultModelId: "m1" };
    wb.settings.set(settings);
    wb.chooseBackend("codex");
    wb.chooseBackend("buddy");
    expect(wb.chat.model()?.id).toBe("m2");
    await wb.setModel("CodeBuddy", "m1");
    expect(wb.chat.model()?.id).toBe("m1");
    expect(calls).toEqual([]);
  } finally { wb.goHome(); }
});

test("ACP 新会话直接显示默认模型和预设，缓存目录可立即打开", async () => {
  const app = await open("./testing/AcpDefaultsPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  expect(app.shows("label:切换模型")).toBe(true);
  expect(app.shows("默认模型")).toBe(true);
  expect(app.shows("默认")).toBe(true);
  expect(app.texts("id:launch-count").join("")).toBe("0");
  await app.press("label:使用缓存");
  expect(app.texts("id:launch-count").join("")).toBe("0");
  await app.press("label:切换模型");
  await app.waitFor("Opus");
  expect(app.shows("Sonnet")).toBe(true);
});

test("ACP 缓存模型已失效时保留选择并提示，首条消息等待用户重新选择", async () => {
  let resolve!: () => void;
  const gate = new Promise<void>((done) => { resolve = done; });
  const { wb, calls, models } = makeAcpWorkbench(true, gate);
  try {
    await wb.setModel("CodeBuddy", "m2");
    models.pop();
    wb.draft.set("保留原消息");
    const sending = wb.send();
    resolve();
    await sending;
    expect(calls).toEqual(["open", "model:m2"]);
    expect(wb.draft()).toBe("保留原消息");
    expect(wb.toast()?.text.includes("模型已不可用")).toBe(true);
  } finally { resolve(); wb.goHome(); }
}, 3000);
