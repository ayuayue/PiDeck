import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { collectModelSpecPatches } = loadTsCommonJs("src/renderer/src/utils/modelSpecAutoFill.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));

/** Manual completions make the concurrency bound independent of timer scheduling. */
test("bulk autofill bounds in-flight lookups, preserves order and tolerates individual failures", async () => {
	const models = { providers: { relay: { models: Array.from({ length: 40 }, (_, i) => ({ id: `model-${i}`, name: `Name ${i}` })) }, empty: { models: [] } } };
	const snapshot = plain(models);
	const waiting = [];
	let active = 0;
	let peak = 0;
	let calls = 0;
	const done = collectModelSpecPatches(models, (provider, id, name) => {
		assert.equal(provider, "relay");
		assert.equal(name, `Name ${Number(id.slice(6))}`);
		calls++;
		peak = Math.max(peak, ++active);
		return new Promise((resolve, reject) =>
			waiting.push(() => {
				active--;
				if (id === "model-5") reject(new Error("lookup failed"));
				else resolve({ contextWindow: 10000 + Number(id.slice(6)) });
			}),
		);
	});
	assert.ok(calls > 1 && calls <= 8, `expected at most eight initial lookups, got ${calls}`);
	while (calls < 40 || waiting.length) {
		waiting
			.splice(0)
			.reverse()
			.forEach((finish) => finish());
		await new Promise((resolve) => setImmediate(resolve));
	}
	const result = await done;
	assert.ok(peak <= 8, `peak=${peak}`);
	assert.equal(calls, 40);
	assert.equal(result.filledCount, 40);
	assert.deepEqual(plain(models), snapshot, "input stays untouched");
	assert.deepEqual(plain(result.providers.empty), { models: [] });
	for (let i = 0; i < 40; i++) {
		const row = result.providers.relay.models[i];
		assert.equal(row.id, `model-${i}`);
		assert.equal(row.contextWindow, i === 5 ? undefined : 10000 + i);
		assert.equal(row.reasoning, true);
	}
});

test("bulk autofill handles blank ids, synchronous lookup throws and explicit values", async () => {
	const models = { providers: { relay: { models: [{ id: "" }, { id: "throws" }, { id: "manual", contextWindow: 42, reasoning: false, input: ["text"] }] } } };
	const called = [];
	const result = await collectModelSpecPatches(models, (_provider, id) => {
		called.push(id);
		if (id === "throws") throw new Error("sync failure");
		return Promise.resolve({ contextWindow: 1000, reasoning: true, input: ["text", "image"] });
	});
	assert.deepEqual(called, ["throws", "manual"]);
	assert.equal(result.filledCount, 1);
	assert.deepEqual(plain(result.providers.relay.models[0]), { id: "" });
	assert.equal(result.providers.relay.models[1].reasoning, true);
	assert.deepEqual(plain(result.providers.relay.models[2]), models.providers.relay.models[2]);
});
