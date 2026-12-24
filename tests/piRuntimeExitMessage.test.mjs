import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { formatRuntimeExitMessage } = loadTsCommonJs("src/main/pi/piRuntimeExitMessage.ts");
const { AgentManager } = loadTsCommonJs("src/main/pi/AgentManager.ts");

function makeDiag(overrides = {}) {
	return {
		command: "C:\\nvm4w\\nodejs\\pi.cmd",
		args: ["--mode", "rpc"],
		cwd: "C:\\Temp\\中文目录测试\\demo",
		stderr: [],
		exitCode: 3221226505,
		exitSignal: null,
		customPiPath: undefined,
		versionCheck: true,
		versionCheckProbed: true,
		piVersion: "1.10.0",
		...overrides,
	};
}

test("formatRuntimeExitMessage: 区分运行期崩溃与启动失败，Windows 退出码附带十六进制", () => {
	const msg = formatRuntimeExitMessage({ code: 3221226505, signal: null }, makeDiag(), { platform: "win32", arch: "x64" });
	assert.match(msg, /⚠️ Pi 进程运行期异常退出/);
	assert.doesNotMatch(msg, /Pi RPC 启动失败/);
	assert.match(msg, /3221226505 \(0xC0000409\)/);
	assert.match(msg, /进程错误输出: （空，可能是原生层崩溃或被外部终止）/);
	assert.match(msg, /并非启动失败/);
});

test("formatRuntimeExitMessage: 包含非空 stderr、signal 与无诊断兜底", () => {
	const withStderr = formatRuntimeExitMessage({ code: 1, signal: "SIGSEGV" }, makeDiag({ stderr: ["fatal error: boom"], exitCode: 1, exitSignal: "SIGSEGV" }), { platform: "linux", arch: "x64" });
	assert.match(withStderr, /code=1 signal=SIGSEGV/);
	assert.match(withStderr, /退出码: 1 \(signal: SIGSEGV\)/);
	assert.match(withStderr, /fatal error: boom/);
	assert.doesNotMatch(withStderr, /Pi RPC 启动失败/);

	const noDiag = formatRuntimeExitMessage({ code: 139, signal: "SIGSEGV" }, null, { platform: "linux", arch: "arm64" });
	assert.match(noDiag, /⚠️ Pi 进程运行期异常退出/);
	assert.match(noDiag, /platform=linux arch=arm64/);
	assert.doesNotMatch(noDiag, /Pi RPC 启动失败/);
});

function createManagerWithMessages() {
	const manager = new AgentManager(
		() => ({ id: "project-1", name: "Project", path: "C:/project" }),
		() => null,
		{ get: () => ({}) },
		{},
	);
	const runtime = {
		tab: {
			id: "agent-crash",
			projectId: "project-1",
			cwd: "C:/Temp/中文目录测试/demo",
			title: "Session",
			status: "running",
			sessionPath: "C:/project/.pi/sessions/xxx.jsonl",
			sessionEnvironment: "native",
			sessionSource: "pi",
			createdAt: 1,
		},
		process: {
			client: { request: async () => ({ success: true, data: {} }) },
			getDiagnostics: () => makeDiag(),
		},
	};
	manager.agents.set("agent-crash", runtime);
	return { manager, runtime };
}

test("行为：handleCreateProcessExit 遇到 3221226505 时发运行期异常退出卡（不误报启动失败）", () => {
	const { manager, runtime } = createManagerWithMessages();
	manager.handleCreateProcessExit("agent-crash", runtime.tab, { code: 3221226505, signal: null });
	assert.equal(runtime.tab.status, "closed");
	const msgs = manager.messages.get("agent-crash") ?? [];
	const errorMsg = msgs.find((m) => m.role === "error");
	assert.ok(errorMsg, "应写入错误诊断消息");
	assert.match(errorMsg.text, /⚠️ Pi 进程运行期异常退出/);
	assert.match(errorMsg.text, /3221226505/);
	assert.doesNotMatch(errorMsg.text, /Pi RPC 启动失败/);
});

test("行为：handleReattachProcessExit 遇到 3221226505 时同样发运行期异常退出卡", () => {
	const { manager, runtime } = createManagerWithMessages();
	manager.processReattach.handleReattachProcessExit("agent-crash", runtime, { code: 3221226505, signal: null });
	assert.equal(runtime.tab.status, "closed");
	const msgs = manager.messages.get("agent-crash") ?? [];
	const errorMsg = msgs.find((m) => m.role === "error");
	assert.ok(errorMsg, "reattach 路径异常退出也应写入错误诊断消息");
	assert.match(errorMsg.text, /⚠️ Pi 进程运行期异常退出/);
	assert.match(errorMsg.text, /3221226505/);
	assert.doesNotMatch(errorMsg.text, /Pi RPC 启动失败/);
});
