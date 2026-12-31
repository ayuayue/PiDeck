import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { buildChangesGroupSpecs } = loadTsCommonJs("src/renderer/src/components/app/git/changeGroupSpecs.ts", { stubs: { "../../../i18n": { t: (key) => key } } });
function specs(truncated) {
	const resource = { target: { projectId: "project", relativePath: "file" } };
	const groups = { merge: [], workingTree: [], index: [resource], untracked: [resource], truncated };
	return buildChangesGroupSpecs({ groups, props: { projectId: "project" }, gitCapabilities: { write: true }, workingChanges: groups.untracked, resourceOpen: { staged: true, changes: true }, stageFiles: () => {}, stageFile: () => {}, discardDir: () => {} });
}
test("a partial window has no group or directory writes; individual actions remain available", () => {
	const [index, working] = specs(true);
	for (const spec of [index, working]) {
		assert.equal(spec.allAction, undefined);
		assert.equal(spec.stageDir, undefined);
		assert.equal(spec.discardDir, undefined);
	}
	assert.equal(typeof working.stageFile, "function");
	const [fullIndex, full] = specs(false);
	for (const action of [fullIndex.allAction, full.allAction, full.stageDir, full.discardDir]) assert.equal(typeof action, "function");
});
test("verify local commit paths after Git folds deletes and adds into a rename", () => {
	const { matchesCommitScope } = loadTsCommonJs("src/renderer/src/utils/gitTargetBatches.ts");
	const { GitStatus } = loadTsCommonJs("src/shared/types/git.ts");
	const expected = [{ path: "src/old" }, { path: "src/new" }];
	const latest = { merge: [], index: [{ path: "src/new", oldPath: "src/old", status: GitStatus.INDEX_RENAMED }], workingTree: [], untracked: [] };
	assert.ok(matchesCommitScope(latest, expected, true));
	assert.ok(!matchesCommitScope({ ...latest, index: [{ path: "src/new" }, { path: "other" }] }, expected, true));
	assert.ok(!matchesCommitScope({ ...latest, truncated: true }, expected, true));
	assert.ok(!matchesCommitScope({ ...latest, merge: [{}] }, expected, false));
	assert.ok(!matchesCommitScope({ ...latest, untracked: [{}] }, expected, true));
	assert.ok(matchesCommitScope({ ...latest, untracked: [{}] }, expected, false));
});
test("directory discard rejects oversized requests and rechecks current status on confirmation", () => {
	const state = [],
		notices = [],
		writes = [];
	let cursor;
	const { useGitDiscardConfirm } = loadTsCommonJs("src/renderer/src/components/app/git/useGitDiscardConfirm.ts", {
		stubs: {
			react: {
				useCallback: (fn) => fn,
				useState: (initial) => {
					const key = cursor++;
					return [
						state[key] ?? initial,
						(value) => {
							state[key] = value;
						},
					];
				},
			},
			"../../../i18n": { t: (key, { limit }) => key + ":" + limit },
			"../../../utils/notice": { showNotice: (message) => notices.push(message) },
		},
	});
	const render = (batchBlocked) => {
		cursor = 0;
		return useGitDiscardConfirm({ batchBlocked, props: { projectId: "p", discardFiles: (id, resources) => writes.push([id, resources.length]) }, act: (fn) => fn() });
	};
	const targets = Array(1000).fill({ group: "workingTree" });
	render(false).discardDir([...targets, targets[0]], "src");
	assert.deepEqual(notices, ["git.discardLimit:1000"]);
	assert.equal(render(false).directoryDiscardTarget, null);
	render(false).discardDir(targets, "src");
	render(true).confirmDirectoryDiscard();
	assert.deepEqual(writes, []);
	render(false).discardDir(targets, "src");
	render(false).confirmDirectoryDiscard();
	assert.deepEqual(writes, [["p", 1000]]);
});
test("local staging batches cover all paths, stop on the first error and never start a later batch", async () => {
	const { runGitTargetBatches } = loadTsCommonJs("src/renderer/src/utils/gitTargetBatches.ts");
	const paths = Array.from({ length: 2201 }, (_, i) => ({ projectId: "project", relativePath: String(i) }));
	const requests = [];
	await runGitTargetBatches(paths, async (batch) => {
		requests.push(batch);
	});
	assert.deepEqual(
		requests.map((b) => b.length),
		[1000, 1000, 201],
	);
	assert.deepEqual(requests.flat(), paths);
	let attempts = 0;
	await assert.rejects(
		runGitTargetBatches(paths, async () => {
			if (++attempts === 2) throw new Error("write failed");
		}),
		/write failed/,
	);
	assert.equal(attempts, 2);
});
