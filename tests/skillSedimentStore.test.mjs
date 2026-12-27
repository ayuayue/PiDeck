import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { SedimentStore, SEDIMENT_PROPOSALS_FILENAME, SEDIMENT_REGISTRY_FILENAME, SEDIMENT_STATE_FILENAME } = loadTsCommonJs("src/main/skillSediment/sedimentStore.ts");

function makeTempRoot(t) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-sediment-store-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function makeProposal(overrides = {}) {
	return {
		id: "p1",
		action: "create",
		status: "pending-brief",
		discovery: { version: "test", messageCount: 1 },
		confidence: "high",
		scope: "project",
		suggestedTargetKind: "project-agents",
		name: "sample-skill",
		description: "Use when testing store",
		reason: "Reusable workflow",
		sessionId: "s1",
		backend: "pi",
		evidenceQuotes: [],
		fingerprint: "fp-1",
		createdAt: 1000,
		updatedAt: 1000,
		expiresAt: 1000 + 14 * 24 * 60 * 60_000,
		...overrides,
	};
}

test("SedimentStore writes state/proposals/registry atomically and expires/caps records", (t) => {
	const root = makeTempRoot(t);
	let clock = 1000;
	const store = new SedimentStore(root, undefined, () => clock);

	const day = 24 * 60 * 60_000;
	const fps = Array.from({ length: 520 }, (_, i) => ({ fingerprint: `fp-${i}`, dismissedAt: 1000 + i }));
	fps.push({ fingerprint: "expired", dismissedAt: 1000 - 31 * day });

	store.writeState({
		version: 1,
		sessions: { s1: { lastAnalyzedToolCalls: 12, skillSnapshotHash: "h1", lastCheckedAt: 1000 } },
		mutedSessions: ["s1", "s1"],
		consecutiveDismisses: 2,
		cooldownUntil: 9999,
		dismissedFingerprints: fps,
		lastRunAt: 1000,
		lastSkipReason: null,
	});
	const loadedState = store.readState();
	assert.equal(loadedState.sessions.s1.lastAnalyzedToolCalls, 12);
	assert.deepEqual([...loadedState.mutedSessions], ["s1"]);
	assert.equal(loadedState.dismissedFingerprints.length, 500);
	assert.ok(!loadedState.dismissedFingerprints.some((item) => item.fingerprint === "expired"));

	const many = Array.from({ length: 105 }, (_, i) =>
		makeProposal({
			id: `p-${i}`,
			status: i < 10 ? "approved" : "pending-brief",
			updatedAt: 1000 + i,
			expiresAt: i === 10 ? 2000 : 1000 + 14 * day,
		}),
	);
	clock = 5000;
	const saved = store.writeProposals(many);
	assert.equal(saved.length, 100);
	const reread = store.readProposals();
	const expiredItem = reread.find((item) => item.id === "p-10");
	assert.equal(expiredItem.status, "expired");
	// Active proposals survive over older terminal proposals.
	assert.ok(reread.some((item) => item.id === "p-104"));

	store.writeRegistry([
		{
			id: "m1",
			name: "sample-skill",
			path: "/tmp/sample-skill/SKILL.md",
			scope: "project",
			targetKind: "project-agents",
			contentHash: "abc",
			createdAt: 1000,
			updatedAt: 1000,
		},
	]);
	assert.equal(store.readRegistry().length, 1);
	assert.ok(existsSync(join(root, SEDIMENT_STATE_FILENAME)));
	assert.ok(existsSync(join(root, SEDIMENT_PROPOSALS_FILENAME)));
	assert.ok(existsSync(join(root, SEDIMENT_REGISTRY_FILENAME)));
});

test("SedimentStore quarantines corrupt JSON files and recovers to empty defaults", (t) => {
	const root = makeTempRoot(t);
	mkdirSync(root, { recursive: true });
	writeFileSync(join(root, SEDIMENT_STATE_FILENAME), "{corrupt", "utf8");
	writeFileSync(join(root, SEDIMENT_PROPOSALS_FILENAME), JSON.stringify({ version: 99, proposals: [] }), "utf8");
	writeFileSync(join(root, SEDIMENT_REGISTRY_FILENAME), "not-json", "utf8");

	const warnings = [];
	const store = new SedimentStore(root, { warn: (msg, meta) => warnings.push({ msg, meta }) }, () => 42_000);

	assert.equal(store.readState().consecutiveDismisses, 0);
	assert.deepEqual([...store.readProposals()], []);
	assert.deepEqual([...store.readRegistry()], []);
	assert.equal(warnings.length, 3);
	const backups = readdirSync(root).filter((name) => name.includes(".corrupt.42000"));
	assert.equal(backups.length, 3);
});
