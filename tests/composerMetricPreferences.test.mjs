import { mkdtempSync } from "./helpers/tempDir.mjs";
import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { COMPOSER_METRIC_IDS, normalizeHiddenComposerMetrics, toggleHiddenComposerMetric } = loadTsCommonJs("src/shared/composerMetrics.ts");

function makeStore() {
	const userData = mkdtempSync(join(tmpdir(), "pideck-settings-user-"));
	const home = mkdtempSync(join(tmpdir(), "pideck-settings-home-"));
	const { SettingsStore } = loadTsCommonJs("src/main/settings/SettingsStore.ts", {
		stubs: {
			electron: {
				app: { getPath: (key) => (key === "userData" ? userData : key === "home" ? home : tmpdir()) },
				BrowserWindow: class {},
				Menu: { setApplicationMenu: () => undefined },
			},
			"../logging/sharedLogger": { getAppLogger: () => undefined },
			"../git/gitExecutable": { setConfiguredGitPath: () => undefined },
		},
	});
	return { SettingsStore, userData };
}

it("composer metric preferences default to showing every metric and normalize untrusted values", () => {
	assert.deepEqual([...COMPOSER_METRIC_IDS], ["turns", "llmDuration", "toolDuration", "ttft", "replyDuration", "tps", "sessionTps", "tokens", "cacheHit", "cacheTokens", "context", "cost", "modelCalls", "providerUsage"]);
	assert.deepEqual([...normalizeHiddenComposerMetrics(undefined)], []);
	assert.deepEqual([...normalizeHiddenComposerMetrics(["cost", "ttft", "cost", "unknown", 1, null])], ["cost", "ttft"]);
	assert.deepEqual([...normalizeHiddenComposerMetrics("cost")], []);
});

it("toggleHiddenComposerMetric adds/removes the requested id without duplicates", () => {
	assert.deepEqual([...toggleHiddenComposerMetric([], "ttft", false)], ["ttft"]);
	assert.deepEqual([...toggleHiddenComposerMetric(["ttft", "cost"], "ttft", true)], ["cost"]);
	assert.deepEqual([...toggleHiddenComposerMetric(["ttft", "ttft"], "ttft", false)], ["ttft"]);
});

it("SettingsStore persists normalized hidden composer metrics across restart", async () => {
	const { SettingsStore, userData } = makeStore();
	const store = new SettingsStore();
	await store.load();
	assert.deepEqual([...store.get().hiddenComposerMetrics], []);
	await store.update({ hiddenComposerMetrics: ["context", "bogus", "context", "tps"] });
	assert.deepEqual([...store.get().hiddenComposerMetrics], ["context", "tps"]);
	await store.flushPendingSave();
	assert.deepEqual(JSON.parse(readFileSync(join(userData, "settings.json"), "utf8")).hiddenComposerMetrics, ["context", "tps"]);
	const restarted = new SettingsStore();
	await restarted.load();
	assert.deepEqual([...restarted.get().hiddenComposerMetrics], ["context", "tps"]);
});

it("SettingsStore normalizes invalid hidden metric values loaded from disk", async () => {
	const { SettingsStore, userData } = makeStore();
	writeFileSync(join(userData, "settings.json"), JSON.stringify({ installationType: "installed", chatContentWidthPct: 80, hiddenComposerMetrics: ["cost", "bad", "cost", false] }));
	const store = new SettingsStore();
	await store.load();
	assert.deepEqual([...store.get().hiddenComposerMetrics], ["cost"]);
});
