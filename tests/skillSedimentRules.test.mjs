import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const rules = loadTsCommonJs("src/main/skillSediment/sedimentRules.ts");
const policy = loadTsCommonJs("src/shared/types/skillSediment.ts");

function baseGateInput(overrides = {}) {
	return {
		autoProposeEnabled: true,
		liteMode: false,
		runtimeStopReason: "stop",
		lastRole: "assistant",
		totalToolCalls: 8,
		distinctToolNames: 2,
		minToolCalls: 8,
		lastAnalyzedToolCalls: 0,
		prevSnapshotHash: "snap-1",
		currentSnapshotHash: "snap-1",
		hasPendingForSession: false,
		isSessionMuted: false,
		cooldownUntil: 0,
		now: 1_000_000,
		...overrides,
	};
}

test("evaluateAutoTriggerGate covers all 5 gates and advanceWatermark", () => {
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput()).allow, true);
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ autoProposeEnabled: false })).reason, "disabled");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ liteMode: true })).reason, "lite-mode");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ runtimeStopReason: "error" })).reason, "not-stopped");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ runtimeStopReason: undefined })).allow, true);
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ lastRole: "user" })).reason, "not-assistant-end");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ totalToolCalls: 7 })).reason, "below-tool-threshold");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ distinctToolNames: 1 })).reason, "below-tool-diversity");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ hasPendingForSession: true })).reason, "session-has-pending");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ isSessionMuted: true })).reason, "session-muted");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ cooldownUntil: 1_000_001 })).reason, "cooldown-active");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ cooldownUntil: 1_000_000 })).allow, true);

	const modified = rules.evaluateAutoTriggerGate(baseGateInput({ prevSnapshotHash: "old", currentSnapshotHash: "new" }));
	assert.equal(modified.allow, false);
	assert.equal(modified.reason, "skills-modified");
	assert.equal(modified.advanceWatermark, true);
});

test("evaluateAutoTriggerGate enforces doubling watermark after first pass", () => {
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ lastAnalyzedToolCalls: 8, totalToolCalls: 15 })).reason, "below-watermark");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ lastAnalyzedToolCalls: 8, totalToolCalls: 16 })).allow, true);
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ lastAnalyzedToolCalls: 20, totalToolCalls: 39 })).reason, "below-watermark");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ lastAnalyzedToolCalls: 20, totalToolCalls: 40 })).allow, true);
	// When last < minToolCalls, delta must still reach minToolCalls.
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ lastAnalyzedToolCalls: 5, totalToolCalls: 12, minToolCalls: 8 })).reason, "below-watermark");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ lastAnalyzedToolCalls: 5, totalToolCalls: 13, minToolCalls: 8 })).allow, true);
});

test("evaluateAutoTriggerGate uses cumulative calls only for progress across compaction", () => {
	const afterCompaction = { lastAnalyzedToolCalls: 16, totalToolCalls: 16, cumulativeToolCalls: 32 };
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput(afterCompaction)).allow, true);
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ ...afterCompaction, cumulativeToolCalls: 31 })).reason, "below-watermark");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ ...afterCompaction, totalToolCalls: 7 })).reason, "below-tool-threshold");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ ...afterCompaction, distinctToolNames: 1 })).reason, "below-tool-diversity");
	assert.equal(rules.evaluateAutoTriggerGate(baseGateInput({ ...afterCompaction, lastRole: undefined })).reason, "not-assistant-end");
});

test("cooldown backoff follows [1, 3, 7, 14, 30] days and caps at 30 days", () => {
	const day = 24 * 60 * 60_000;
	const now = 10_000;
	assert.equal(rules.nextCooldownUntil(0, now), 0);
	assert.equal(rules.nextCooldownUntil(1, now), now + 1 * day);
	assert.equal(rules.nextCooldownUntil(2, now), now + 3 * day);
	assert.equal(rules.nextCooldownUntil(3, now), now + 7 * day);
	assert.equal(rules.nextCooldownUntil(4, now), now + 14 * day);
	assert.equal(rules.nextCooldownUntil(5, now), now + 30 * day);
	assert.equal(rules.nextCooldownUntil(9, now), now + 30 * day);
});

test("fingerprint dismissal expires after 30 days and ignores line endings", () => {
	const day = 24 * 60 * 60_000;
	const now = 100 * day;
	const fp = rules.computeProposalFingerprint("My-Skill", "Run checks\r\nbefore release");
	const fp2 = rules.computeProposalFingerprint("my-skill", "run checks before release");
	assert.equal(fp, fp2);
	assert.equal(rules.computeSha256("a\r\nb"), rules.computeSha256("a\nb"));

	const fresh = [{ fingerprint: fp, dismissedAt: now - 29 * day }];
	const expired = [{ fingerprint: fp, dismissedAt: now - 30 * day }];
	assert.equal(rules.isFingerprintDismissed(fresh, fp, now), true);
	assert.equal(rules.isFingerprintDismissed(expired, fp, now), false);
});

test("slug validation, snapshot hashing, and transcript bounding", () => {
	assert.equal(rules.isValidSkillSlug("vite-subpath-404"), true);
	assert.equal(rules.isValidSkillSlug("Bad_Slug"), false);
	assert.equal(rules.isValidSkillSlug("a".repeat(65)), false);
	assert.equal(rules.normalizeSkillSlug("Debug Vite: Subpath 404!"), "debug-vite-subpath-404");

	const h1 = rules.computeSkillRootsSnapshotHash([
		{ path: "a\\b\\SKILL.md", mtimeMs: 100.4, size: 12 },
		{ path: "c/d/SKILL.md", mtimeMs: 200, size: 20 },
	]);
	const h2 = rules.computeSkillRootsSnapshotHash([
		{ path: "c/d/SKILL.md", mtimeMs: 200, size: 20 },
		{ path: "a/b/SKILL.md", mtimeMs: 100, size: 12 },
	]);
	assert.equal(h1, h2);

	const messages = [];
	for (let i = 0; i < 12; i += 1) {
		messages.push({
			role: i % 2 === 0 ? "user" : "assistant",
			content: `msg-${i}-` + "x".repeat(i < 4 ? 500 : 120),
			toolCalls: i === 1 ? ["read_file", "run_command"] : [],
		});
	}
	const transcript = rules.buildSedimentTranscript(messages);
	assert.ok(transcript.includes("[tools] read_file run_command"));
	assert.ok(!transcript.includes("x".repeat(450)));
	assert.ok(transcript.includes("msg-11-"));

	const huge = Array.from({ length: 10 }, (_, idx) => ({ role: "assistant", content: `h-${idx}-` + "z".repeat(4000) }));
	const bounded = rules.buildSedimentTranscript(huge);
	assert.ok(bounded.startsWith("…（前文省略）"));
	assert.ok(bounded.length <= 14_020);
	assert.ok(bounded.includes("h-9-"));
});

test("resolveSkillSedimentAutoEnabled prefers project override, then parent override, then global default", () => {
	assert.equal(policy.resolveSkillSedimentAutoEnabled({ globalDefault: false }), false);
	assert.equal(policy.resolveSkillSedimentAutoEnabled({ globalDefault: false, projectOverride: true }), true);
	assert.equal(policy.resolveSkillSedimentAutoEnabled({ globalDefault: true, projectOverride: false }), false);
	assert.equal(policy.resolveSkillSedimentAutoEnabled({ globalDefault: true, projectOverride: null }), true);
	assert.equal(policy.resolveSkillSedimentAutoEnabled({ globalDefault: true, parentOverride: false }), false);
	assert.equal(policy.resolveSkillSedimentAutoEnabled({ globalDefault: false, parentOverride: false, projectOverride: true }), true);
});
