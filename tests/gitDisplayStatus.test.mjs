import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

let raw = "";
const { GitService } = loadTsCommonJs("src/main/git/GitService.ts", {
	stubs: {
		electron: {},
		"./gitRun": {
			execGit: async ([cmd]) => {
				if (cmd === "rev-parse") return { stdout: process.cwd() };
				if (raw instanceof Error) throw raw;
				return { stdout: raw };
			},
		},
	},
});
const service = new GitService();
const read = (limit) => service.getStatus(process.cwd(), limit);
const changes = (n) => Array.from({ length: n }, (_, i) => " M a" + i + "\0").join("");
test("display limits do not truncate an ordinary caller or miscount the boundary", async () => {
	for (const n of [4999, 5000, 5001]) {
		raw = changes(n);
		const shown = await read(5000);
		assert.equal(shown.workingTree.length, Math.min(n, 5000));
		assert.equal(shown.truncated, n > 5000);
		if (n > 5000) assert.equal(shown.counts.workingTree, n);
		assert.equal((await read()).workingTree.length, n);
	}
});
test("prioritize conflicts, preserve both sides of MM, count resources outside the display window", async () => {
	raw = changes(5000) + "MM b\0UU c\0?? d\0";
	const page = await read(2);
	assert.deepEqual({ ...page.counts }, { merge: 1, index: 1, workingTree: 5001, untracked: 1 });
	assert.equal(page.merge.length, 1);
	assert.equal(page.index[0].path, page.workingTree[0].path);
	assert.equal(page.workingTree.length, 1);
	const all = await read(5004);
	assert.equal(all.truncated, false);
	assert.equal(all.untracked.length, 1);
});
test("intent-to-add participates in full counts and is not mistaken for a clean repository", async () => {
	raw = " A draft.ts\0";
	assert.equal((await read()).workingTree.length, 1);
	raw += " M other.ts\0";
	assert.equal((await read(1)).counts.workingTree, 2);
});
test("a project-external path must not consume a display slot or affect the counts", async () => {
	raw = "UU ../other\0 M valid\0?? b\0";
	const page = await read(1);
	assert.equal(page.workingTree.length, 1);
	assert.equal(page.counts.merge, 0);
});
test("output overflow, timeout and permission failures are not a clean working tree", async () => {
	for (const reason of ["stdout maxBuffer length exceeded", "timed out", "permission denied"]) {
		raw = new Error(reason);
		await assert.rejects(read(5000), new RegExp(reason));
	}
});
