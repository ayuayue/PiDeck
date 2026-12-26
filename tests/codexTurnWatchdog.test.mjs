import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as drain } from "node:timers/promises";
import { harness, sessionUpdate } from "./helpers/acpAgentHarness.mjs";

const CODEX = { id: "custom-id", name: "Renamed CLI", command: "npx", args: ["-y", "@agentclientprotocol/codex-acp"], enabled: true };
const MINUTE = 60_000;

async function startAdapter(testContext, { tool = CODEX, settings = {} } = {}) {
	testContext.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
	testContext.after(() => {
		for (const cli of setup.procs) cli.proc.kill();
	});
	const setup = harness(
		testContext,
		{
			handler(frame) {
				if (frame.method === "initialize") return { protocolVersion: 1, agentCapabilities: {} };
				if (frame.method === "session/new") return { sessionId: "thread" };
			},
		},
		{ getTools: () => [tool], readAcpTimeoutSettings: () => settings },
	);
	const tab = await setup.createAgent(tool.id);
	const cli = setup.lastProc();
	const send = () => setup.manager.sendPrompt({ agentId: tab.id, message: "long task" });
	const pending = send();
	await drain();
	assert.equal(cli.methodFrames("session/prompt").length, 1);
	return {
		...setup,
		tab,
		cli,
		send,
		pending,
		update: (text) => sessionUpdate(cli.writeFromCli, "thread", { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }),
		complete: (stopReason) => cli.writeFromCli({ jsonrpc: "2.0", id: cli.methodFrames("session/prompt").at(-1).id, result: { stopReason } }),
	};
}

test("codex-acp survives silent first response and inter-output gaps, with a rolling deadline", async (context) => {
	const adapter = await startAdapter(context);
	context.mock.timers.tick(4 * MINUTE);
	assert.equal(adapter.cli.methodFrames("session/cancel").length, 0);
	adapter.update("first");
	await drain();
	context.mock.timers.tick(14 * MINUTE);
	assert.equal(adapter.cli.methodFrames("session/cancel").length, 0);
	adapter.update(" last");
	adapter.complete("end_turn");
	assert.equal((await adapter.pending).accepted, true);
	assert.equal(adapter.manager.getMessages(adapter.tab.id).at(-1).text, "first last");
	assert.equal(adapter.cli.methodFrames("session/prompt").length, 1);
});

test("codex-acp without progress still times out once, retaining the prompt without replay", async (context) => {
	const adapter = await startAdapter(context, { tool: { ...CODEX, command: "C:/tools/codex-acp.cmd", args: [] } });
	context.mock.timers.tick(15 * MINUTE);
	await drain();
	context.mock.timers.tick(5000);
	const result = await adapter.pending;
	assert.equal(result.i18nKey, "acp.turnTimeout");
	assert.equal(result.delivery, "unknown");
	assert.deepEqual(
		adapter.cli.methodFrames("session/cancel").map((frame) => frame.params.reason),
		["turn_timeout"],
	);
	assert.equal(adapter.manager.getMessages(adapter.tab.id).find((message) => message.role === "user")?.text, "long task");
	assert.equal(adapter.events.runtimeStates.at(-1).state.isTurnActive, false);
	assert.equal(adapter.cli.methodFrames("session/prompt").length, 1);
	assert.equal(adapter.spawnCalls.length, 1);
	assert.equal(adapter.manager.list()[0].status, "error");
	assert.notEqual(adapter.cli.proc.exitCode, null);
	assert.equal((await adapter.send()).i18nKey, "acp.processNotRunning");
	adapter.update("late");
	await drain();
	assert.equal(adapter.manager.getMessages(adapter.tab.id).find((message) => message.role === "user")?.text, "long task");
});

test("Codex approval waits extend even a custom short turn deadline without a separate stall threshold", async (context) => {
	const adapter = await startAdapter(context, { settings: { promptTurnTimeoutMs: MINUTE } });
	adapter.cli.writeFromCli({ jsonrpc: "2.0", id: "approval", method: "session/request_permission", params: { sessionId: "thread", toolCall: { toolCallId: "call" }, options: [{ optionId: "once", kind: "allow_once", name: "Allow" }] } });
	await drain();
	const request = adapter.events.uiRequests.find((event) => event.method === "select");
	assert.ok(request);
	for (let tick = 0; tick < 48; tick++) context.mock.timers.tick(5000);
	await drain();
	assert.equal(adapter.cli.methodFrames("session/cancel").length, 0);
	assert.equal((await adapter.manager.sendUIResponse(adapter.tab.id, request.requestId, { type: "select", value: "Allow" })).accepted, true);
	adapter.update("done");
	adapter.complete("end_turn");
	assert.equal((await adapter.pending).accepted, true);
});

test("explicit Codex stall threshold publishes idle after partial cancellation and the next turn can finish", async (context) => {
	const settings = { promptStallTimeoutMs: MINUTE };
	const adapter = await startAdapter(context, { settings });
	adapter.update("partial");
	await drain();
	context.mock.timers.tick(MINUTE);
	assert.equal(adapter.cli.methodFrames("session/cancel")[0]?.params.reason, "stall");
	adapter.complete("cancelled");
	const result = await adapter.pending;
	assert.equal(result.i18nKey, "acp.stallForceStopped");
	assert.equal(result.delivery, "unknown");
	assert.equal(adapter.events.runtimeStates.at(-1).state.isTurnActive, false);
	settings.promptStallTimeoutMs = 3 * MINUTE;
	const next = adapter.send();
	await drain();
	context.mock.timers.tick(2 * MINUTE);
	assert.equal(adapter.cli.methodFrames("session/cancel").length, 1);
	adapter.update("done");
	adapter.complete("end_turn");
	assert.equal((await next).accepted, true);
});

test("non-Codex ACP tools also survive silent gaps beyond three minutes by default and still honor explicit stall thresholds", async (context) => {
	const settings = {};
	const adapter = await startAdapter(context, { tool: { ...CODEX, name: "CodeBuddy", command: "other-agent", args: [] }, settings });
	context.mock.timers.tick(5 * MINUTE);
	assert.equal(adapter.cli.methodFrames("session/cancel").length, 0);
	adapter.update("after deep thinking");
	adapter.complete("end_turn");
	assert.equal((await adapter.pending).accepted, true);

	settings.promptStallTimeoutMs = 3 * MINUTE;
	const next = adapter.send();
	await drain();
	context.mock.timers.tick(3 * MINUTE);
	assert.equal(adapter.cli.methodFrames("session/cancel")[0]?.params.reason, "stall");
	adapter.complete("cancelled");
	assert.equal((await next).i18nKey, "acp.emptyTurn");
});

test("manual cancellation near the stall deadline must not be cancelled a second time", async (context) => {
	const adapter = await startAdapter(context, { settings: { promptStallTimeoutMs: MINUTE } });
	context.mock.timers.tick(MINUTE - 1);
	await adapter.manager.abort(adapter.tab.id);
	context.mock.timers.tick(1);
	adapter.complete("cancelled");
	assert.equal((await adapter.pending).accepted, true);
	assert.deepEqual(
		adapter.cli.methodFrames("session/cancel").map((frame) => frame.params.reason),
		["user_stop"],
	);
});
