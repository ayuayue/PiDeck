import assert from "node:assert/strict";
import test from "node:test";
import { launchPreferencesForCreate, resolveComposerModel, resolveComposerThinking } from "../src/renderer/src/web/composerDefaults.ts";

const model = { provider: "openai", modelId: "gpt-5.2", modelName: "GPT" };

test("composer shows the launch default before a session record exists", () => {
	assert.deepEqual(resolveComposerModel({ backend: "pi", pendingModel: model }), model);
	assert.equal(resolveComposerThinking({ backend: "pi", pendingThinking: "high" }), "high");
});

test("a live runtime fills an empty session record", () => {
	assert.deepEqual(resolveComposerModel({ backend: "pi", runtime: { provider: "openai", modelId: "gpt-5.2", modelName: "GPT" } }), model);
	assert.equal(resolveComposerThinking({ backend: "dsh", runtimeThinking: "low" }), "low");
});

test("ACP does not borrow the pi model or thinking level", () => {
	assert.equal(resolveComposerModel({ backend: "acp", pendingModel: model, runtime: { provider: "openai", modelId: "gpt-5.2" } }), undefined);
	assert.equal(resolveComposerThinking({ backend: "acp", pendingThinking: "high", runtimeThinking: "max" }), undefined);
	assert.deepEqual(launchPreferencesForCreate({ backend: "acp", model, thinkingLevel: "high" }), {});
	assert.deepEqual(launchPreferencesForCreate({ backend: "dsh", model, thinkingLevel: "low" }), { thinkingLevel: "low" });
	assert.deepEqual(launchPreferencesForCreate({ backend: "pi", model, thinkingLevel: "low" }), { model, thinkingLevel: "low" });
});
