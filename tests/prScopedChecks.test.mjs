import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { collectScrollIds, fileOfFingerprint, formatProbe, hookProbe, introducedIds, isFormatCandidate, isHookCandidate, isIntroducedComplianceFailure, isScrollMaterial, parseNameStatus, remapPathPrefix, scrollFailures } from "../scripts/prScopedChecks.mjs";

const biome = join("node_modules/@biomejs/biome/bin/biome");

test("clean head is never an introduced failure", () => {
	assert.equal(isIntroducedComplianceFailure({ headOk: true, baseOk: false }), false);
	assert.equal(isIntroducedComplianceFailure({ headOk: true, baseOk: null }), false);
	assert.equal(isIntroducedComplianceFailure({ headOk: true, baseOk: true }), false);
});

test("a new or previously clean file fails when head is noncompliant", () => {
	assert.equal(isIntroducedComplianceFailure({ headOk: false, baseOk: null }), true);
	assert.equal(isIntroducedComplianceFailure({ headOk: false, baseOk: true }), true);
});

test("dirt that already existed on base is not this PR's failure", () => {
	assert.equal(isIntroducedComplianceFailure({ headOk: false, baseOk: false }), false);
});

test("introduced ids are only those missing from base", () => {
	assert.deepEqual(introducedIds(["a", "b"], ["a"]), ["b"]);
	assert.deepEqual(introducedIds(["a"], ["a"]), []);
});

test("deleting a baseline entry fails only while the container is still undecided", () => {
	const removed = ["src/Old.tsx :: overflow"];
	assert.deepEqual(scrollFailures({ changedHeadIds: [], baseIds: [], removedBaselineIds: removed, headIds: removed }), removed);
	assert.deepEqual(scrollFailures({ changedHeadIds: [], baseIds: [], removedBaselineIds: removed, headIds: [] }), []);
});

test("a container already undecided on base is not introduced", () => {
	assert.deepEqual(scrollFailures({ changedHeadIds: ["src/A.tsx :: old"], baseIds: ["src/A.tsx :: old"], removedBaselineIds: [], headIds: ["src/A.tsx :: old"] }), []);
});

test("format and hook candidates stay inside the full-tree check scope", () => {
	assert.equal(isFormatCandidate("src/foo.ts"), true);
	assert.equal(isFormatCandidate("e2e/foo.spec.ts"), true);
	assert.equal(isFormatCandidate("scripts/prScopedChecks.mjs"), true);
	assert.equal(isFormatCandidate("src/foo.css"), false);
	assert.equal(isFormatCandidate("src/foo.json"), false);
	assert.equal(isFormatCandidate("package.json"), false);
	assert.equal(isHookCandidate("src/App.tsx"), true);
	assert.equal(isHookCandidate("tests/prScopedChecks.test.mjs"), false);
	assert.equal(isScrollMaterial("src/renderer/src/A.tsx"), true);
	assert.equal(isScrollMaterial("e2e/foo.spec.ts"), false);
});

test("name-status keeps the base path of a rename", () => {
	assert.deepEqual(parseNameStatus("R100\told.tsx\tnew.tsx\nM\tsrc/a.ts\nA\tsrc/b.ts\nC090\tsrc/c.ts\tsrc/d.ts\n"), [
		{ head: "new.tsx", base: "old.tsx" },
		{ head: "src/a.ts", base: "src/a.ts" },
		{ head: "src/b.ts", base: null },
		{ head: "src/d.ts", base: "src/c.ts" },
	]);
});

test("rename remap only rewrites the path before the fingerprint separator", () => {
	assert.equal(remapPathPrefix("old.tsx :: overflow #2", "old.tsx", "new.tsx"), "new.tsx :: overflow #2");
	assert.equal(remapPathPrefix("older.tsx :: overflow", "old.tsx", "new.tsx"), "older.tsx :: overflow");
	assert.equal(fileOfFingerprint("src/A.tsx :: overflow"), "src/A.tsx");
});

test("PR scroll check blocks virtualizer measureElement leaks and only flags containers when opted in", () => {
	const container = 'export function X(){ return <div className="overflow-y-auto">a</div>; }\n';
	assert.deepEqual(collectScrollIds([{ rel: "src/renderer/src/New.tsx", content: container }], new Set()), []);
	const strictIds = collectScrollIds([{ rel: "src/renderer/src/New.tsx", content: container }], new Set(), { includeContainers: true });
	assert.equal(strictIds.length, 1);
	assert.equal(strictIds[0].startsWith("src/renderer/src/New.tsx :: "), true);
	assert.deepEqual(collectScrollIds([{ rel: "src/renderer/src/New.tsx", content: container }], new Set(strictIds), { includeContainers: true }), []);

	const leak = "export const ref = (node: HTMLElement | null) => { if (!node) return; virtualizer.measureElement(node); };\n";
	const leakIds = collectScrollIds([{ rel: "src/renderer/src/Leak.tsx", content: leak }], new Set());
	assert.equal(leakIds.length, 1);
	assert.match(leakIds[0], /measure:/);
});

test("formatProbe uses stdout equality, not the exit code", { skip: !existsSync(biome) }, () => {
	assert.equal(formatProbe("src/x.ts", "const x = 1\n").ok, false);
	assert.equal(formatProbe("src/x.ts", "const x = 1;\n").ok, true);
	assert.equal(formatProbe("src/x.json", '{ "a": 1 }\n').ok, true);
});

test("hookProbe fails a hook called after a conditional return", { skip: !existsSync(biome) }, () => {
	const bad = "export function Bad(){ if (Math.random() > 2) return null; const x = useState(1); return x; }\n";
	const good = "export function Ok(){ const x = useState(1); return x; }\n";
	assert.equal(hookProbe("src/Bad.tsx", bad).ok, false);
	assert.equal(hookProbe("src/Ok.tsx", good).ok, true);
});
