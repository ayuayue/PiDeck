import { expect, test } from "nsh/test";
import { coreApi, type ChatRuntime, type Session } from "./ui/api";
import { createWorkbench } from "./ui/workbench";

const acpSession: Session = {
  id: "acp-1",
  title: "ACP 会话",
  projectId: "p1",
  source: "acp",
  backend: "acp",
  filePath: "",
  archivePath: "C:\\state\\acp\\acp-1.json",
  status: "ready",
  updatedAt: 1000,
  model: "",
  provider: "",
  acpToolId: "tool-1",
};

test("ACP 会话运行中按运行时返回黄色 running 状态", () => {
  const wb = createWorkbench(coreApi);
  wb.sessions.set([acpSession]);
  wb.acpRuntimes.set([{
    runtimeId: 90,
    backend: "acp",
    projectId: "p1",
    sessionId: "acp-1",
    alive: true,
    status: "streaming",
    streaming: true,
  }]);
  expect(wb.sessionIndicator("acp-1")).toBe("running");
  expect(wb.sessionIndicator("other")).toBe("none");

  // 选中会话但前端流式状态尚未追平时，仍以 ACP 运行时为准。
  wb.selectedSessionId.set("acp-1");
  wb.chat.status.set("ready");
  wb.chat.streaming.set(false);
  expect(wb.sessionIndicator("acp-1")).toBe("running");

  // 运行结束后不再显示运行中状态。
  wb.acpRuntimes.set([{
    runtimeId: 90,
    backend: "acp",
    projectId: "p1",
    sessionId: "acp-1",
    alive: true,
    status: "ready",
    streaming: false,
  }]);
  wb.selectedSessionId.set(null);
  expect(wb.sessionIndicator("acp-1")).toBe("none");
});

test("ACP 后台会话切换标签后仍保持运行中黄色状态", async () => {
  const sessions: Session[] = [
    acpSession,
    { ...acpSession, id: "acp-2", title: "另一个 ACP 会话", archivePath: "C:\\state\\acp\\acp-2.json" },
  ];
  const acpRuntimes: ChatRuntime[] = [
    { runtimeId: 91, backend: "acp", projectId: "p1", sessionId: "acp-1", alive: true, status: "streaming", streaming: true },
    { runtimeId: 92, backend: "acp", projectId: "p1", sessionId: "acp-2", alive: true, status: "ready", streaming: false },
  ];
  const wb = createWorkbench({
    ...coreApi,
    chatRuntimes: async () => ({ runtimes: [], acpRuntimes }),
    chatClose: async () => ({ ok: true, closed: [] }),
  });
  wb.sessions.set(sessions);
  wb.selectedSessionId.set("acp-1");
  await wb.releaseIdleAgents(true);

  expect(wb.sessionIndicator("acp-1")).toBe("running");
  wb.selectedSessionId.set("acp-2");
  expect(wb.sessionIndicator("acp-1")).toBe("running");
  expect(wb.sessionIndicator("acp-2")).toBe("completed");
  expect(wb.runningSessionCount()).toBe(1);

  // 后台会话跑完后变为完成蓝点。
  acpRuntimes[0] = { ...acpRuntimes[0], status: "ready", streaming: false };
  await wb.releaseIdleAgents(true);
  expect(wb.sessionIndicator("acp-1")).toBe("completed");
});
