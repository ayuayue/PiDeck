import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { AGENT_ACTIVITY_STALL_WARNING_MS, advanceAgentActivity, isAgentActivityStalled } = loadTsCommonJs("src/shared/agentActivity.ts");

test("activity advances stages while preserving the activation or turn start", () => {
	const starting = advanceAgentActivity(undefined, "starting_process", 100);
	const sameStage = advanceAgentActivity(starting, "starting_process", 150);
	assert.equal(sameStage, starting);

	const waiting = advanceAgentActivity(starting, "waiting_response", 250);
	assert.equal(waiting.phase, "waiting_response");
	assert.equal(waiting.totalStartedAt, 100);
	assert.equal(waiting.phaseStartedAt, 250);
});

test("a new prompt cycle resets elapsed time", () => {
	const previous = { phase: "responding", totalStartedAt: 100, phaseStartedAt: 500 };
	const next = advanceAgentActivity(previous, "processing_request", 900, true);
	assert.equal(next.phase, "processing_request");
	assert.equal(next.totalStartedAt, 900);
	assert.equal(next.phaseStartedAt, 900);
});

test("stall warning begins at the threshold and excludes active output phases", () => {
	const waiting = { phase: "waiting_response", totalStartedAt: 100, phaseStartedAt: 1000 };
	assert.equal(isAgentActivityStalled(waiting, 1000 + AGENT_ACTIVITY_STALL_WARNING_MS - 1), false);
	assert.equal(isAgentActivityStalled(waiting, 1000 + AGENT_ACTIVITY_STALL_WARNING_MS), true);
	assert.equal(isAgentActivityStalled({ ...waiting, phase: "responding" }, 1000 + AGENT_ACTIVITY_STALL_WARNING_MS), false);
	assert.equal(isAgentActivityStalled(undefined, 1000 + AGENT_ACTIVITY_STALL_WARNING_MS), false);
});
