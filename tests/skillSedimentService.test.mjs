import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { SkillSedimentService } = loadTsCommonJs("src/main/skillSediment/SkillSedimentService.ts");
const { normalizePathKey } = loadTsCommonJs("src/main/skillSediment/sedimentHelpers.ts");

function writePiSession(filePath, toolCount = 8) {
	const lines = [
		{ type: "session", id: "s1", cwd: "/repo" },
		{ type: "message", message: { role: "user", content: "Run full workflow" } },
	];
	const tools = [];
	for (let i = 0; i < toolCount; i += 1) tools.push({ type: "toolCall", name: i % 2 === 0 ? "read_file" : "run_command" });
	lines.push({
		type: "message",
		message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done and verified." }, ...tools] },
	});
	writeFileSync(filePath, lines.map((item) => JSON.stringify(item)).join("\n"), "utf8");
}

function makeFixture(t, options = {}) {
	const base = mkdtempSync(join(tmpdir(), "pideck-sediment-svc-"));
	const root = join(base, "skill-sediment");
	const globalHome = join(base, "home");
	const globalAgentDir = join(globalHome, ".pi", "agent");
	const projectRoot = join(base, "project");
	const sessionFile = join(base, "s1.jsonl");
	mkdirSync(globalAgentDir, { recursive: true });
	mkdirSync(projectRoot, { recursive: true });
	writePiSession(sessionFile, options.toolCount ?? 8);
	t.after(() => rmSync(base, { recursive: true, force: true }));

	let clock = 1_000_000;
	const events = [];
	const calls = [];
	let cancelled = 0;
	let cacheInvalidated = 0;
	const settings = {
		agentMemoryEnabled: false,
		liteMode: false,
		skillSediment: { autoProposeEnabled: options.autoEnabled ?? true, minToolCalls: 8, model: null },
	};

	const service = new SkillSedimentService({
		root,
		getSettings: () => settings,
		getSessionRecord: (id) => (id === "s1" ? { id: "s1", projectId: options.projectId ?? "p1", title: "Session 1", backend: "pi", filePath: sessionFile } : undefined),
		getProject:
			options.getProject ??
			((id) => {
				if (id === "p1") return { id: "p1", name: "proj", path: projectRoot, ...(options.projectOverride !== undefined ? { skillSedimentAuto: options.projectOverride } : {}) };
				if (id === "p-parent") return { id: "p-parent", name: "parent", path: projectRoot, ...(options.parentOverride !== undefined ? { skillSedimentAuto: options.parentOverride } : {}) };
				if (id === "p-child") return { id: "p-child", name: "child", path: projectRoot, worktreeParentId: "p-parent", ...(options.childOverride !== undefined ? { skillSedimentAuto: options.childOverride } : {}) };
				return undefined;
			}),
		resolveSessionFile: () => ({ backend: "pi", filePath: sessionFile }),
		resolveTargetRoots: () => ({ globalHome, globalAgentDir, projectRoot }),
		isProjectTrusted: async () => true,
		listExistingSkills: async () => (options.listExistingSkills ? options.listExistingSkills() : (options.existingSkills ?? [])),
		snapshotSkillRoots: async () => options.snapshotHash ?? "snap-1",
		complete: async (_sessionId, input) => {
			calls.push(input);
			if (options.complete) return options.complete(calls.length, input);
			if (input.systemPrompt.includes("Stage 1：")) {
				return JSON.stringify({
					decision: "create",
					reason: "Reusable workflow",
					confidence: "high",
					scope: "project",
					name: "verify-build",
					description: "Use when verifying builds before merge.",
					evidenceQuotes: [{ quote: "Done and verified." }],
				});
			}
			return JSON.stringify({
				name: "verify-build",
				description: "Use when verifying builds before merge.",
				whenToUse: "Before merging PRs.",
				procedure: ["Run typecheck", "Run tests"],
				pitfalls: ["Do not pipe exit codes"],
				verification: ["Exit code 0"],
			});
		},
		cancelCompletion: () => {
			cancelled += 1;
		},
		invalidateSkillCache: () => {
			cacheInvalidated += 1;
		},
		canReloadPiSession: () => true,
		emitChanged: (event) => events.push(event),
		now: () => clock,
	});

	return {
		service,
		settings,
		events,
		calls,
		getCancelled: () => cancelled,
		getCacheInvalidated: () => cacheInvalidated,
		setClock: (v) => {
			clock = v;
		},
	};
}

test("auto pass works independent of agentMemoryEnabled, only runs Stage 1, and dismiss triggers mute + cooldown while approve clears cooldown", async (t) => {
	const fx = makeFixture(t);
	const res = await fx.service.handleAgentSettled({ sessionId: "s1", backend: "pi", projectId: "p1", stopReason: "stop" });
	assert.equal(res.ran, true);
	assert.ok(res.proposalId);
	assert.equal(fx.calls.length, 1);

	const proposals = fx.service.list({ status: "active" });
	assert.equal(proposals.length, 1);
	assert.equal(proposals[0].status, "pending-brief");
	assert.equal(proposals[0].draft, undefined);

	// Dismiss mutes session and activates 1-day cooldown.
	const dismissed = fx.service.dismiss(res.proposalId);
	assert.equal(dismissed.ok, true);
	assert.equal(fx.service.status().consecutiveDismisses, 1);
	assert.equal(fx.service.status().mutedSessionCount, 1);
	assert.ok(fx.service.status().cooldownUntil > 1_000_000);

	// Idempotent second dismiss does not bump cooldown again.
	fx.service.dismiss(res.proposalId);
	assert.equal(fx.service.status().consecutiveDismisses, 1);

	// Manual trigger ignores mute/cooldown and executes Stage 1 -> Stage 2 directly.
	const manual = await fx.service.triggerManual("s1");
	assert.equal(manual.ok, true);
	assert.equal(manual.value.status, "ready");
	assert.ok(manual.value.draft?.approvalHash);
	assert.equal(fx.calls.length, 3);

	// Approving clears global cooldown.
	const approved = await fx.service.approve({
		proposalId: manual.value.id,
		targetKind: "project-agents",
		name: manual.value.draft.name,
		markdown: manual.value.draft.markdown,
		approvalHash: manual.value.draft.approvalHash,
	});
	assert.equal(approved.ok, true);
	assert.equal(approved.value.canReloadPi, true);
	assert.equal(fx.service.status().consecutiveDismisses, 0);
	assert.equal(fx.service.status().cooldownUntil, 0);
	assert.equal(fx.getCacheInvalidated(), 1);
	assert.equal(fx.service.listManaged().length, 1);
});

test("auto pass advances watermark on skip and does not advance on model failure", async (t) => {
	let mode = "fail";
	const fx = makeFixture(t, {
		complete: async () => {
			if (mode === "fail") throw new Error("timeout");
			return JSON.stringify({ decision: "skip", reason: "Not reusable" });
		},
	});

	const failed = await fx.service.handleAgentSettled({ sessionId: "s1", backend: "pi", stopReason: "stop" });
	assert.equal(failed.ran, false);
	assert.equal(failed.reason, "timeout");
	assert.equal(fx.service.status().lastSkipReason, "timeout");

	// Because watermark did not advance, next pass retries immediately.
	mode = "skip";
	const skipped = await fx.service.handleAgentSettled({ sessionId: "s1", backend: "pi", stopReason: "stop" });
	assert.equal(skipped.ran, true);
	assert.equal(skipped.reason, "skip");

	// Now watermark is at 8, so 8 tools does not trigger again.
	const blocked = await fx.service.handleAgentSettled({ sessionId: "s1", backend: "pi", stopReason: "stop" });
	assert.equal(blocked.ran, false);
	assert.equal(blocked.reason, "below-watermark");
});

test("manual trigger preempts running auto pass and materialize converts brief to ready", async (t) => {
	let releaseAuto;
	let firstCall = true;
	const fx = makeFixture(t, {
		complete: async (_count, input) => {
			if (firstCall) {
				firstCall = false;
				return await new Promise((resolve) => {
					releaseAuto = () => resolve(JSON.stringify({ decision: "skip", reason: "old" }));
				});
			}
			if (input.systemPrompt.includes("Stage 1：")) {
				return JSON.stringify({
					decision: "create",
					reason: "Good workflow",
					confidence: "medium",
					scope: "global",
					name: "clean-release",
					description: "Run release checks.",
				});
			}
			return JSON.stringify({
				name: "clean-release",
				description: "Run release checks.",
				whenToUse: "At release time.",
				procedure: ["Step 1"],
				pitfalls: [],
				verification: ["Verify output"],
			});
		},
	});

	const autoPromise = fx.service.handleAgentSettled({ sessionId: "s1", backend: "pi", stopReason: "stop" });
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(fx.service.status().runningKind, "auto");

	const manual = await fx.service.triggerManual("s1");
	assert.equal(manual.ok, true);
	assert.equal(fx.getCancelled(), 1);
	releaseAuto();
	const autoResult = await autoPromise;
	assert.equal(autoResult.reason, "preempted");

	// Materialize regenerates draft and updates status.
	const materialized = await fx.service.materialize(manual.value.id);
	assert.equal(materialized.ok, true);
	assert.equal(materialized.value.status, "ready");
	assert.ok(materialized.value.draft?.markdown.includes("## When to Use"));
});

test("normalizePathKey canonicalizes native paths for existing and sibling files", (t) => {
	const base = mkdtempSync(join(tmpdir(), "pideck-sediment-pathkey-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const file = join(base, "SKILL.md");
	writeFileSync(file, "demo", "utf8");
	assert.equal(normalizePathKey(file), normalizePathKey(realpathSync.native(file)));
	const missingSibling = join(base, "NEXT.md");
	assert.equal(normalizePathKey(missingSibling), normalizePathKey(join(realpathSync.native(base), "NEXT.md")));
});

test("project override can enable auto pass while global default is off, and manual trigger still bypasses project-off", async (t) => {
	const enabledByProject = makeFixture(t, { autoEnabled: false, projectOverride: true });
	const ran = await enabledByProject.service.handleAgentSettled({ sessionId: "s1", backend: "pi", projectId: "p1", stopReason: "stop" });
	assert.equal(ran.ran, true);

	const blockedByProject = makeFixture(t, { autoEnabled: true, projectOverride: false });
	const skipped = await blockedByProject.service.handleAgentSettled({ sessionId: "s1", backend: "pi", projectId: "p1", stopReason: "stop" });
	assert.equal(skipped.ran, false);
	assert.equal(skipped.reason, "project-disabled");
	assert.equal(blockedByProject.calls.length, 0);

	const manual = await blockedByProject.service.triggerManual("s1");
	assert.equal(manual.ok, true);
	assert.equal(manual.value.status, "ready");
});

test("worktree child inherits parent project override before falling back to global", async (t) => {
	const inheritedOff = makeFixture(t, { autoEnabled: true, projectId: "p-child", parentOverride: false });
	const skipped = await inheritedOff.service.handleAgentSettled({ sessionId: "s1", backend: "pi", projectId: "p-child", stopReason: "stop" });
	assert.equal(skipped.reason, "project-disabled");

	const childOverrideOn = makeFixture(t, { autoEnabled: true, projectId: "p-child", parentOverride: false, childOverride: true });
	const ran = await childOverrideOn.service.handleAgentSettled({ sessionId: "s1", backend: "pi", projectId: "p-child", stopReason: "stop" });
	assert.equal(ran.ran, true);

	const liteMode = makeFixture(t, { autoEnabled: true, projectOverride: true });
	liteMode.settings.liteMode = true;
	const skippedLite = await liteMode.service.handleAgentSettled({ sessionId: "s1", backend: "pi", projectId: "p1", stopReason: "stop" });
	assert.equal(skippedLite.reason, "lite-mode");
});

test("project override turned off during analysis aborts before model call with project-disabled reason", async (t) => {
	const entered = Promise.withResolvers();
	const release = Promise.withResolvers();
	const options = {
		projectOverride: true,
		listExistingSkills: async () => {
			entered.resolve();
			await release.promise;
			return [];
		},
	};
	const fx = makeFixture(t, options);
	const run = fx.service.handleAgentSettled({ sessionId: "s1", backend: "pi", projectId: "p1", stopReason: "stop" });
	await entered.promise;
	options.projectOverride = false;
	release.resolve();
	const result = await run;
	assert.equal(result.ran, false);
	assert.equal(result.reason, "project-disabled");
	assert.equal(fx.calls.length, 0);
});

test("worktree child inherits parent override on when global default is off", async (t) => {
	const fx = makeFixture(t, { autoEnabled: false, projectId: "p-child", parentOverride: true });
	const result = await fx.service.handleAgentSettled({ sessionId: "s1", backend: "pi", projectId: "p-child", stopReason: "stop" });
	assert.equal(result.ran, true);
});

test("project lookup failure during auto precheck resolves as skipped instead of throwing", async (t) => {
	const fx = makeFixture(t, {
		getProject: () => {
			throw new Error("PROJECT_STORE_NEEDS_REPAIR");
		},
	});
	const result = await fx.service.handleAgentSettled({ sessionId: "s1", backend: "pi", projectId: "p1", stopReason: "stop" });
	assert.equal(result.ran, false);
	assert.equal(fx.calls.length, 0);
});
