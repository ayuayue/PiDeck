import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mkdtempSync } from "./helpers/tempDir.mjs";

const { AgentManager } = loadTsCommonJs("src/main/pi/AgentManager.ts");

/** 只注入内存 RPC 替身，观察 settled 后的公开完成订阅，不启动 pi 或读取会话文件。 */
function createManager() {
	const manager = new AgentManager(
		() => ({ id: "project-1", name: "Project", path: "/synthetic-project" }),
		() => null,
		{ get: () => ({ rpcTimeout: 30_000 }) },
		{},
	);
	const runtime = {
		tab: {
			id: "agent-1",
			deckSessionId: "session-1",
			runtimeGeneration: 1,
			projectId: "project-1",
			cwd: "/synthetic-project",
			title: "Session",
			status: "running",
			sessionEnvironment: "native",
			sessionSource: "pi",
			createdAt: 1,
		},
		process: {
			isRunning: () => true,
			getDiagnostics: () => null,
			stop: () => {},
			client: {
				request: async () => ({ success: true, data: { isStreaming: false, messages: [], entries: [] } }),
			},
		},
	};
	const completions = [];
	manager.agents.set("agent-1", runtime);
	manager.onAgentSettled((info) => completions.push(info));
	return { manager, runtime, completions };
}

for (const scenario of [
	{ name: "pi-reported cancellation without a local stop", event: { type: "agent_settled", aborted: true }, localAbort: false, expectedCompletions: 0 },
	{ name: "normal pi completion", event: { type: "agent_settled", aborted: false }, localAbort: false, expectedCompletions: 1 },
	{ name: "legacy pi completion without aborted", event: { type: "agent_settled" }, localAbort: false, expectedCompletions: 1 },
	{ name: "malformed aborted value is not a cancellation", event: { type: "agent_settled", aborted: "true" }, localAbort: false, expectedCompletions: 1 },
	{ name: "local stop remains authoritative when pi reports false", event: { type: "agent_settled", aborted: false }, localAbort: true, expectedCompletions: 0 },
	{ name: "legacy pi cancellation retains the local stop fallback", event: { type: "agent_settled" }, localAbort: true, expectedCompletions: 0 },
]) {
	test(`settled notifications: ${scenario.name}`, async (t) => {
		const { manager, runtime, completions } = createManager();
		t.after(() => manager.stopAll());
		if (scenario.localAbort) manager.recentlyAborted.add("agent-1");

		manager.handlePiEvent("agent-1", scenario.event);
		await new Promise((resolve) => setImmediate(resolve));

		assert.equal(runtime.tab.status, "idle", "取消仍须正常收敛为空闲，不能让 UI 卡在运行中");
		assert.equal(completions.length, scenario.expectedCompletions, "被取消的回合不得触发成功完成订阅");
		if (scenario.expectedCompletions) {
			assert.equal(completions[0].agentId, "agent-1");
			assert.equal(completions[0].title, "Session");
		}
	});
}

test("pi cancellation does not overwrite an existing error state", async (t) => {
	const { manager, runtime, completions } = createManager();
	t.after(() => manager.stopAll());
	runtime.tab.status = "error";

	manager.handlePiEvent("agent-1", { type: "agent_settled", aborted: true });
	await new Promise((resolve) => setImmediate(resolve));

	assert.equal(runtime.tab.status, "error");
	assert.equal(completions.length, 0);
});

test("#726: settled closes the turn even if the oversized agent_end frame was dropped", async (context) => {
	const { manager, runtime, completions } = createManager();
	context.after(() => manager.stopAll());
	manager.handlePiEvent("agent-1", { type: "agent_start" });
	assert.equal((await manager.getRuntimeState("agent-1")).isTurnActive, true);
	manager.handlePiEvent("agent-1", { type: "agent_settled" });
	assert.equal(runtime.tab.status, "idle");
	assert.equal((await manager.getRuntimeState("agent-1")).isTurnActive, false);
	assert.equal(completions.length, 1);
});

test("#726: a late abort settlement releases the new turn without ending it", async (context) => {
	const { manager, runtime, completions } = createManager();
	context.after(() => manager.stopAll());
	manager.handlePiEvent("agent-1", { type: "agent_start" });
	await manager.abort("agent-1");
	manager.handlePiEvent("agent-1", { type: "agent_start" });
	manager.handlePiEvent("agent-1", { type: "agent_settled", aborted: true });
	assert.equal(runtime.tab.status, "running");
	assert.equal((await manager.getRuntimeState("agent-1")).isTurnActive, true);
	assert.equal(manager.isAgentStreamSealed("agent-1"), false);
	assert.equal(completions.length, 0);
	manager.handlePiEvent("agent-1", { type: "agent_settled" });
	assert.equal(runtime.tab.status, "idle");
	assert.equal((await manager.getRuntimeState("agent-1")).isTurnActive, false);
	assert.equal(completions.length, 1);
});

test("settled publishes the entry-bound history without replaying the unchanged window first", async (t) => {
	const { manager, runtime, completions } = createManager();
	t.after(() => manager.stopAll());
	const path = join(mkdtempSync(join(tmpdir(), "pideck-settled-")), "session.jsonl");
	runtime.tab.sessionPath = path;
	const message = { role: "assistant", content: [{ type: "text", text: "finished" }] };
	await writeFile(path, JSON.stringify({ id: "entry-final", type: "message", parentId: null, message }) + "\n");
	manager.addMessage("agent-1", "assistant", "finished");
	const snapshots = [];
	const projected = Promise.withResolvers();
	manager.onOutput((channel, payload) => {
		if (channel !== "agents:message") return;
		snapshots.push(payload);
		if (payload.messages.at(-1)?.meta?.entryId === "entry-final") projected.resolve();
	});
	manager.handlePiEvent("agent-1", { type: "agent_settled" });
	assert.equal(completions.length, 1);
	await projected.promise;
	assert.equal(snapshots.length, 1);
	assert.equal(snapshots[0].messages.at(-1).text, "finished");
});

test("settled flushes pending changes before completion even without message_end", async (t) => {
	const { manager, runtime } = createManager();
	t.after(() => manager.stopAll());
	runtime.tab.sessionPath = join(mkdtempSync(join(tmpdir(), "pideck-pending-")), "session.jsonl");
	manager.addMessage("agent-1", "user", "start");
	const events = [];
	manager.onOutput((channel, payload) => {
		if (channel === "agents:message") events.push(payload.messages.at(-1)?.text);
	});
	manager.onAgentSettled(() => events.push("complete"));
	manager.upsertAssistantMessage("agent-1", { role: "assistant", content: [{ type: "text", text: "last delta" }] });
	manager.handlePiEvent("agent-1", { type: "agent_settled" });
	assert.deepEqual(events, ["last delta", "complete"]);
});

test("#726: large persisted tool images are retrievable without resending them in every runtime window", async (context) => {
	const { manager, runtime } = createManager();
	context.after(() => manager.stopAll());
	const path = join(mkdtempSync(join(tmpdir(), "pideck-tool-window-")), "session.jsonl");
	runtime.tab.sessionPath = path;
	const image = { type: "image", mimeType: "image/png", data: "A".repeat(1024 * 1024) };
	const results = [1, 2, 3].map((number) => ({ role: "toolResult", toolName: "read", toolCallId: `read-${number}`, content: [{ type: "text", text: `result ${number}` }, image] }));
	const rows = [{ role: "user", content: [{ type: "text", text: "inspect" }] }, ...results, { role: "assistant", content: [{ type: "text", text: "finished" }] }];
	await writeFile(path, rows.map((message, index) => JSON.stringify({ type: "message", id: `entry-${index}`, parentId: index ? `entry-${index - 1}` : null, message })).join("\n") + "\n");
	const snapshots = [];
	manager.onOutput((channel, payload) => {
		if (channel === "agents:message") snapshots.push(payload);
	});
	await manager.loadMessages("agent-1");
	manager.flushMessageEmit("agent-1");
	assert.equal(snapshots.length, 2);
	for (const snapshot of [...snapshots, manager.getMessageWindow("agent-1")]) {
		const tools = snapshot.messages.filter((message) => message.role === "tool");
		assert.equal(tools.length, 3);
		assert.ok(tools.every((tool) => !tool.images && tool.meta.deferredImageCount === 1));
		assert.equal(snapshot.messages.at(-1).text, "finished");
	}
	assert.equal(manager.getMessages("agent-1")[2].images[0].data.length, image.data.length);
	const page = await manager.readSessionDisplayTurnPage(path, "session-1", undefined, 1, "entry-2", { includeBeforeEntry: true });
	assert.equal(page.messages.find((message) => message.meta?.entryId === "entry-2").images[0].data.length, image.data.length);
});
