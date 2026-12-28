import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildNextState, classifyCapabilities, collectSnapshot, compareSemver, computeDelta, extractInstalledVersion, renderReport } from "../scripts/checkPierreDiffsWatch.mjs";

test("compareSemver orders releases and prereleases correctly", () => {
	assert.ok(compareSemver("1.8.0", "1.7.3") > 0);
	assert.ok(compareSemver("1.8.0-beta.1", "1.7.3") > 0);
	assert.ok(compareSemver("1.8.0", "1.8.0-beta.2") > 0);
	assert.ok(compareSemver("1.8.0-beta.2", "1.8.0-beta.1") > 0);
	assert.equal(compareSemver("1.7.3", "1.7.3"), 0);
});

test("extractInstalledVersion prefers lockfile, then node_modules, then package.json", () => {
	assert.equal(extractInstalledVersion({ lock: { packages: { "node_modules/@pierre/diffs": { version: "1.7.3" } } } }), "1.7.3");
	assert.equal(extractInstalledVersion({ lock: { dependencies: { "@pierre/diffs": { version: "1.7.2" } } } }), "1.7.2");
	assert.equal(extractInstalledVersion({ nodePkg: { version: "1.7.4" } }), "1.7.4");
	assert.equal(extractInstalledVersion({ pkg: { devDependencies: { "@pierre/diffs": "^1.7.3" } } }), "1.7.3");
});

test("classifyCapabilities maps upstream wording to PiDeck custom capability areas", () => {
	assert.deepEqual(classifyCapabilities("feat(diffs): add folding support"), ["folding"]);
	assert.deepEqual(classifyCapabilities("[diffs] Add host-defined foldedRanges"), ["folding"]);
	assert.deepEqual(classifyCapabilities("feat(diffs): read-only search in FileDiff"), ["search"]);
	assert.deepEqual(classifyCapabilities("feat(diffs): add i18n keys for added lines"), ["i18n"]);
	assert.deepEqual(classifyCapabilities("Feature: support full-width file-level annotations"), ["annotations"]);
	assert.deepEqual(classifyCapabilities("Feature: mark more than one line range as selected"), ["selection"]);
	assert.deepEqual(classifyCapabilities("[misc] Make Tests Faster"), []);
});

function jsonResponse(data) {
	return {
		ok: true,
		status: 200,
		json: async () => data,
		text: async () => JSON.stringify(data),
	};
}

function mockFetch() {
	const urls = [];
	const fetchImpl = async (url) => {
		const text = String(url);
		urls.push(text);
		if (text.includes("registry.npmjs.org")) {
			return jsonResponse({
				"dist-tags": { latest: "1.8.0", beta: "1.8.0-beta.1" },
				versions: { "1.7.3": {}, "1.8.0": {} },
			});
		}
		if (text.includes("/releases?")) {
			return jsonResponse([
				{
					tag_name: "diffs-v1.8.0",
					name: "@pierre/diffs v1.8.0",
					published_at: "2026-12-20T00:00:00Z",
					body: "## What's new\n- **Code folding** is now available for File and FileDiff.",
					html_url: "https://github.com/pierrecomputer/pierre/releases/tag/diffs-v1.8.0",
					draft: false,
					prerelease: false,
				},
				{
					tag_name: "diffs-v1.7.3",
					name: "@pierre/diffs v1.7.3",
					published_at: "2026-12-08T00:00:00Z",
					body: "old release",
					html_url: "https://github.com/pierrecomputer/pierre/releases/tag/diffs-v1.7.3",
					draft: false,
					prerelease: false,
				},
			]);
		}
		if (text.includes("/commits?")) {
			assert.match(text, /path=packages(?:%2F|\/)diffs/);
			return jsonResponse([
				{
					sha: "abcdef1234567890",
					html_url: "https://github.com/pierrecomputer/pierre/commit/abcdef1234567890",
					commit: {
						message: "feat(diffs): add folding support (#999)\n\nlong body",
						committer: { date: "2026-12-21T00:00:00Z" },
						author: { name: "ije" },
					},
					author: { login: "ije" },
				},
				{
					sha: "bump000000000000",
					html_url: "https://github.com/pierrecomputer/pierre/commit/bump000000000000",
					commit: {
						message: "chore: update @pierre/diffs to `1.8.0`",
						committer: { date: "2026-12-20T00:00:00Z" },
						author: { name: "amadeus" },
					},
					author: { login: "amadeus" },
				},
			]);
		}
		if (text.includes("/issues?")) {
			return jsonResponse([
				{
					number: 999,
					title: "[diffs] add folding support",
					body: "folding",
					state: "open",
					updated_at: "2026-12-20T00:00:00Z",
					comments: 8,
					html_url: "https://github.com/pierrecomputer/pierre/pull/999",
					user: { login: "ije", type: "User" },
					pull_request: {},
				},
				{
					number: 1378,
					title: "Feature: mark more than one line range as selected",
					body: "selection",
					state: "open",
					updated_at: "2026-12-05T00:00:00Z",
					comments: 0,
					html_url: "https://github.com/pierrecomputer/pierre/issues/1378",
					user: { login: "someone", type: "User" },
				},
				{
					number: 1303,
					title: "test(docs): add search panel visual test page",
					body: "search panel",
					state: "open",
					updated_at: "2026-12-01T00:00:00Z",
					comments: 0,
					html_url: "https://github.com/pierrecomputer/pierre/pull/1303",
					user: { login: "someone", type: "User" },
					pull_request: {},
				},
				{
					number: 700,
					title: "Unrelated performance issue",
					body: "nothing relevant here",
					state: "open",
					updated_at: "2026-12-01T00:00:00Z",
					comments: 0,
					html_url: "https://github.com/pierrecomputer/pierre/issues/700",
					user: { login: "someone", type: "User" },
				},
			]);
		}
		if (text.includes("/pulls/999")) {
			return jsonResponse({
				title: "[diffs] add folding support",
				state: "open",
				merged: false,
				draft: false,
				updated_at: "2026-12-20T00:00:00Z",
				comments: 8,
				review_comments: 1,
				commits: 15,
				html_url: "https://github.com/pierrecomputer/pierre/pull/999",
				body: "Add `folding` option for File and FileDiff.",
			});
		}
		if (text.includes("/pulls/1346")) {
			return jsonResponse({
				title: "[diffs] Add host-defined folded line ranges",
				state: "open",
				merged: false,
				draft: false,
				updated_at: "2026-11-26T00:00:00Z",
				comments: 2,
				review_comments: 10,
				commits: 1,
				html_url: "https://github.com/pierrecomputer/pierre/pull/1346",
				body: "Adds `foldedRanges` to FileDiff.",
			});
		}
		if (text.includes("/issues/1146")) {
			return jsonResponse({
				title: "Feature: host-defined folded line ranges inside a FileDiff",
				state: "open",
				updated_at: "2026-12-20T00:00:00Z",
				comments: 4,
				html_url: "https://github.com/pierrecomputer/pierre/issues/1146",
				body: "Proposal for foldedRanges.",
			});
		}
		throw new Error(`unexpected URL: ${text}`);
	};
	return { fetchImpl, urls };
}

test("collectSnapshot parses releases, commits, watched items, and relevant open items", async () => {
	const root = mkdtempSync(join(tmpdir(), "pierre-diffs-watch-"));
	try {
		writeFileSync(join(root, "package-lock.json"), JSON.stringify({ packages: { "node_modules/@pierre/diffs": { version: "1.7.3" } } }));
		const { fetchImpl } = mockFetch();
		const snapshot = await collectSnapshot({ root, fetchImpl });

		assert.equal(snapshot.installedVersion, "1.7.3");
		assert.equal(snapshot.latestVersion, "1.8.0");
		assert.equal(snapshot.newVersions.length, 1);
		assert.equal(snapshot.newVersions[0].version, "1.8.0");
		assert.deepEqual(snapshot.newVersions[0].capabilities, ["folding"]);
		assert.match(snapshot.newVersions[0].bodyExcerpt, /Code folding/);

		assert.equal(snapshot.commits.length, 1);
		assert.equal(snapshot.commits[0].sha, "abcdef1234567890");
		assert.deepEqual(snapshot.commits[0].capabilities, ["folding"]);

		assert.equal(snapshot.watched.length, 3);
		assert.equal(snapshot.watched[0].number, 999);
		assert.equal(snapshot.watched[0].snapshot.merged, false);
		assert.equal(snapshot.watched[1].snapshot.reviewComments, 10);

		assert.equal(snapshot.openRelevant.length, 1);
		assert.equal(snapshot.openRelevant[0].number, 1378);
		assert.deepEqual(snapshot.openRelevant[0].capabilities, ["selection"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("computeDelta is idempotent across runs and reports only changes", async () => {
	const root = mkdtempSync(join(tmpdir(), "pierre-diffs-watch-"));
	try {
		writeFileSync(join(root, "package-lock.json"), JSON.stringify({ packages: { "node_modules/@pierre/diffs": { version: "1.7.3" } } }));
		const { fetchImpl } = mockFetch();
		const snapshot = await collectSnapshot({ root, fetchImpl });

		const firstDelta = computeDelta(null, snapshot);
		assert.equal(firstDelta.hasFindings, true);
		assert.equal(firstDelta.newVersions.length, 1);
		assert.equal(firstDelta.newCommits.length, 1);
		assert.equal(firstDelta.watchedChanges.length, 3);
		assert.equal(firstDelta.openChanges.length, 1);

		const state = buildNextState(null, snapshot, new Date("2026-12-28T02:00:00Z"));
		const secondDelta = computeDelta(state, snapshot);
		assert.equal(secondDelta.hasFindings, false);

		const updated = structuredClone(snapshot);
		updated.watched[0].snapshot = { ...updated.watched[0].snapshot, state: "closed", merged: true };
		const thirdDelta = computeDelta(state, updated);
		assert.equal(thirdDelta.hasFindings, true);
		assert.equal(thirdDelta.watchedChanges.length, 1);
		assert.equal(thirdDelta.watchedChanges[0].item.number, 999);
		assert.equal(thirdDelta.watchedChanges[0].previous.state, "open");

		const nextState = buildNextState(state, updated, new Date("2026-12-29T02:00:00Z"));
		assert.equal(computeDelta(nextState, updated).hasFindings, false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("renderReport returns exactly 无发现 when clean and maps capabilities when findings exist", async () => {
	const root = mkdtempSync(join(tmpdir(), "pierre-diffs-watch-"));
	try {
		writeFileSync(join(root, "package-lock.json"), JSON.stringify({ packages: { "node_modules/@pierre/diffs": { version: "1.7.3" } } }));
		const { fetchImpl } = mockFetch();
		const snapshot = await collectSnapshot({ root, fetchImpl });
		const delta = computeDelta(null, snapshot);

		const cleanReport = renderReport({ delta: computeDelta(buildNextState(null, snapshot), snapshot), current: snapshot, generatedAt: new Date("2026-12-28T02:00:00Z") });
		assert.equal(cleanReport, "无发现\n");

		const report = renderReport({ delta, current: snapshot, generatedAt: new Date("2026-12-28T02:00:00Z") });
		assert.match(report, /diffs-v1\.8\.0/);
		assert.match(report, /新增上游提交/);
		assert.match(report, /跟踪项变化/);
		assert.match(report, /代码折叠：diffs-v1\.8\.0、commit abcdef12、PR #999、PR #1346、issue #1146/);
		assert.match(report, /划选引用 \/ 侧边提问：issue #1378/);
		assert.match(report, /docs\/pierre-diffs-upstream-watch\.md/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
