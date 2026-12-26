import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { loadSessionScanner } from "./helpers/loadSessionScanner.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
const { applySessionAutoArchiveSettingsFromDisk, createDefaultSessionAutoArchiveSettings, isSessionAutoArchivePresetDays, normalizeSessionAutoArchiveDays, parseSessionAutoArchiveDays, sanitizeSessionAutoArchivePatch, SESSION_AUTO_ARCHIVE_DEFAULT_DAYS } = loadTsCommonJs("src/shared/types/sessionAutoArchive.ts");
const { planSessionAutoArchive, SESSION_AUTO_ARCHIVE_STARTUP_DELAY_MS, SESSION_AUTO_ARCHIVE_SWEEP_INTERVAL_MS, SessionAutoArchiver } = loadTsCommonJs("src/main/sessions/SessionAutoArchiver.ts");

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);
/** loadTsCommonJs runs in a separate vm realm; normalize prototypes before deepEqual. */
const plain = (value) => JSON.parse(JSON.stringify(value));

function makeEntry(id, extra = {}) {
	return {
		id,
		projectId: "p1",
		title: `session-${id}`,
		source: "pi",
		environment: "native",
		status: "active",
		filePath: `/home/dev/.pi/agent/sessions/-proj/${id}.jsonl`,
		createdAt: NOW - 40 * DAY_MS,
		updatedAt: NOW - 20 * DAY_MS,
		...extra,
	};
}

function defaultPlanOptions(extra = {}) {
	return {
		enabled: true,
		olderThanDays: 14,
		excludePinned: true,
		pinnedSessionIds: [],
		hasLiveRuntime: () => false,
		isActivating: () => false,
		isSessionVisible: () => false,
		hasPendingUiRequest: () => false,
		...extra,
	};
}

function writeJsonl(filePath, lines) {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
}

function sessionLines(id, cwd, extraHeader = {}) {
	return [
		{ type: "session", id, parentId: null, timestamp: "2026-11-01T00:00:00.000Z", cwd, ...extraHeader },
		{ type: "message", id: `${id}-m1`, parentId: id, timestamp: "2026-11-01T00:00:01.000Z", message: { role: "user", content: `msg ${id}` } },
	];
}

// ── Shared defaults & validation ────────────────────────────────────────

test("defaults: disabled, 14 days, exclude pinned", () => {
	assert.deepEqual(plain(createDefaultSessionAutoArchiveSettings()), {
		sessionAutoArchiveEnabled: false,
		sessionAutoArchiveOlderThanDays: 14,
		sessionAutoArchiveExcludePinned: true,
	});
	for (const preset of [3, 7, 14, 30]) {
		assert.equal(isSessionAutoArchivePresetDays(preset), true);
		assert.equal(parseSessionAutoArchiveDays(preset), preset);
	}
	assert.equal(isSessionAutoArchivePresetDays(10), false);
});

test("days validation: accepts 1-365 integers and falls back to 14 on invalid values", () => {
	assert.equal(parseSessionAutoArchiveDays(1), 1);
	assert.equal(parseSessionAutoArchiveDays(365), 365);
	for (const invalid of [0, -1, 366, 14.5, Number.NaN, Number.POSITIVE_INFINITY, "14", null, undefined, true]) {
		assert.equal(parseSessionAutoArchiveDays(invalid), undefined, `expected undefined for ${String(invalid)}`);
		assert.equal(normalizeSessionAutoArchiveDays(invalid), SESSION_AUTO_ARCHIVE_DEFAULT_DAYS, `expected fallback for ${String(invalid)}`);
	}
});

test("disk load and patch sanitization coerce strictly", () => {
	const target = createDefaultSessionAutoArchiveSettings();
	applySessionAutoArchiveSettingsFromDisk(target, {
		sessionAutoArchiveEnabled: "true",
		sessionAutoArchiveOlderThanDays: 999,
		sessionAutoArchiveExcludePinned: "false",
	});
	assert.deepEqual(plain(target), {
		sessionAutoArchiveEnabled: false,
		sessionAutoArchiveOlderThanDays: 14,
		sessionAutoArchiveExcludePinned: true,
	});

	applySessionAutoArchiveSettingsFromDisk(target, {
		sessionAutoArchiveEnabled: true,
		sessionAutoArchiveOlderThanDays: 7,
		sessionAutoArchiveExcludePinned: false,
	});
	assert.deepEqual(plain(target), {
		sessionAutoArchiveEnabled: true,
		sessionAutoArchiveOlderThanDays: 7,
		sessionAutoArchiveExcludePinned: false,
	});

	const dirtyPatch = {
		sessionAutoArchiveEnabled: "yes",
		sessionAutoArchiveOlderThanDays: 0,
		sessionAutoArchiveExcludePinned: 1,
	};
	sanitizeSessionAutoArchivePatch(dirtyPatch);
	assert.equal("sessionAutoArchiveEnabled" in dirtyPatch, false);
	assert.equal("sessionAutoArchiveExcludePinned" in dirtyPatch, false);
	assert.equal(dirtyPatch.sessionAutoArchiveOlderThanDays, 14);
});

// ── Pure policy: planSessionAutoArchive ─────────────────────────────────

test("disabled flag or missing/invalid updatedAt never selects sessions", () => {
	const old = makeEntry("old");
	assert.deepEqual(plain(planSessionAutoArchive([old], NOW, defaultPlanOptions({ enabled: false }))), []);
	assert.deepEqual(plain(planSessionAutoArchive([makeEntry("zero", { updatedAt: 0 }), makeEntry("neg", { updatedAt: -5 }), makeEntry("nan", { updatedAt: Number.NaN })], NOW, defaultPlanOptions())), []);
});

test("threshold boundary and oldest-first ordering", () => {
	const justUnder = makeEntry("under", { updatedAt: NOW - 14 * DAY_MS + 1 });
	const exact = makeEntry("exact", { updatedAt: NOW - 14 * DAY_MS });
	const older = makeEntry("older", { updatedAt: NOW - 30 * DAY_MS });
	const plan = planSessionAutoArchive([exact, justUnder, older], NOW, defaultPlanOptions({ olderThanDays: 14 }));
	assert.deepEqual(plain(plan.map((item) => item.rootId)), ["older", "exact"]);
});

test("skips non-local/non-pi/draft/transient/ssh sessions safely", () => {
	const entries = [
		makeEntry("draft", { status: "draft" }),
		makeEntry("anon", { noSession: true }),
		makeEntry("superseded", { supersededBy: "successor" }),
		makeEntry("dsh", { backend: "dsh", dshSessionId: "session-dsh-1" }),
		makeEntry("acp", { backend: "acp", acpSessionId: "acp-1" }),
		makeEntry("img", { backend: "imagegen" }),
		makeEntry("vid", { backend: "videogen" }),
		makeEntry("wsl", { environment: "wsl", filePath: "/home/u/.pi/agent/sessions/a.jsonl" }),
		makeEntry("ssh", { filePath: undefined, locator: { kind: "ssh", hostId: "00000000-0000-4000-8000-000000000001", remoteSessionId: "r.jsonl" } }),
		makeEntry("no-file", { filePath: undefined }),
		makeEntry("local-ok"),
	];
	const plan = planSessionAutoArchive(
		entries,
		NOW,
		defaultPlanOptions({
			getLocalFilePath: (id) => {
				if (id === "ssh") throw new Error("UNSUPPORTED_PROJECT_LOCATION");
				return entries.find((entry) => entry.id === id)?.filePath;
			},
		}),
	);
	assert.deepEqual(plain(plan.map((item) => item.rootId)), ["local-ok"]);
});

test("pinned sessions and merged pinned aliases are excluded when enabled", () => {
	const pinnedDirect = makeEntry("direct");
	const pinnedViaAlias = makeEntry("canonical", { mergedSessionIds: ["legacy-pin"] });
	const unpinned = makeEntry("free");
	const skipped = planSessionAutoArchive([pinnedDirect, pinnedViaAlias, unpinned], NOW, defaultPlanOptions({ excludePinned: true, pinnedSessionIds: ["direct", "legacy-pin"] }));
	assert.deepEqual(plain(skipped.map((item) => item.rootId)), ["free"]);

	const included = planSessionAutoArchive([pinnedDirect, pinnedViaAlias, unpinned], NOW, defaultPlanOptions({ excludePinned: false, pinnedSessionIds: ["direct", "legacy-pin"] }));
	assert.deepEqual(plain(included.map((item) => item.rootId).sort()), ["canonical", "direct", "free"]);
});

test("live, activating, focused, visible, and pending-UI sessions are never archived", () => {
	const entries = [makeEntry("live"), makeEntry("activating"), makeEntry("focused", { mergedSessionIds: ["old-focus"] }), makeEntry("visible"), makeEntry("ui-wait"), makeEntry("safe")];
	const plan = planSessionAutoArchive(
		entries,
		NOW,
		defaultPlanOptions({
			focusedSessionId: "old-focus",
			hasLiveRuntime: (id) => id === "live",
			isActivating: (id) => id === "activating",
			isSessionVisible: (id) => id === "visible",
			hasPendingUiRequest: (id) => id === "ui-wait",
		}),
	);
	assert.deepEqual(plain(plan.map((item) => item.rootId)), ["safe"]);
});

test("parent-child consistency: subtrees archive atomically at root or skip as a whole", () => {
	const dir = "/home/dev/.pi/agent/sessions/-proj";
	const pOk = makeEntry("p-ok", { filePath: `${dir}/p-ok.jsonl`, updatedAt: NOW - 25 * DAY_MS });
	const cFlatOk = makeEntry("c-flat-ok", { filePath: `${dir}/c-flat-ok.jsonl`, parentSessionPath: pOk.filePath, updatedAt: NOW - 15 * DAY_MS });
	const cNestedOk = makeEntry("c-nested-ok", { filePath: `${dir}/p-ok/c-nested-ok.jsonl`, updatedAt: NOW - 18 * DAY_MS });

	const pRecentChild = makeEntry("p-recent", { filePath: `${dir}/p-recent.jsonl`, updatedAt: NOW - 30 * DAY_MS });
	const cRecent = makeEntry("c-recent", { filePath: `${dir}/c-recent.jsonl`, parentSessionPath: pRecentChild.filePath, updatedAt: NOW - 2 * DAY_MS });

	const pLiveChild = makeEntry("p-live", { filePath: `${dir}/p-live.jsonl`, updatedAt: NOW - 30 * DAY_MS });
	const cLive = makeEntry("c-live", { filePath: `${dir}/p-live/c-live.jsonl`, updatedAt: NOW - 30 * DAY_MS });

	const pPinnedChild = makeEntry("p-pinned", { filePath: `${dir}/p-pinned.jsonl`, updatedAt: NOW - 30 * DAY_MS });
	const cPinned = makeEntry("c-pinned", { filePath: `${dir}/c-pinned.jsonl`, parentSessionPath: pPinnedChild.filePath, mergedSessionIds: ["old-child-pin"], updatedAt: NOW - 30 * DAY_MS });

	const pSupersededChild = makeEntry("p-superseded", { filePath: `${dir}/p-superseded.jsonl`, updatedAt: NOW - 30 * DAY_MS });
	const cSuperseded = makeEntry("c-superseded", { filePath: `${dir}/c-superseded.jsonl`, parentSessionPath: pSupersededChild.filePath, supersededBy: "c-replacement", updatedAt: NOW - 30 * DAY_MS });

	const pLiveParent = makeEntry("p-active", { filePath: `${dir}/p-active.jsonl`, updatedAt: NOW - 1 * DAY_MS });
	const cOldOfLiveParent = makeEntry("c-old-of-active", { filePath: `${dir}/p-active/c-old.jsonl`, updatedAt: NOW - 30 * DAY_MS });

	const orphanChild = makeEntry("orphan-child", { filePath: `${dir}/orphan-child.jsonl`, parentSessionPath: `${dir}/missing-parent.jsonl`, updatedAt: NOW - 20 * DAY_MS });
	const independentFork = makeEntry("fork", { filePath: `${dir}/fork.jsonl`, forked: true, updatedAt: NOW - 20 * DAY_MS });

	const cycleA = makeEntry("cycle-a", { filePath: `${dir}/cycle-a.jsonl`, parentSessionPath: `${dir}/cycle-b.jsonl`, updatedAt: NOW - 30 * DAY_MS });
	const cycleB = makeEntry("cycle-b", { filePath: `${dir}/cycle-b.jsonl`, parentSessionPath: `${dir}/cycle-a.jsonl`, updatedAt: NOW - 30 * DAY_MS });

	const otherProject = makeEntry("p-other", { projectId: "p2", filePath: `${dir}/c-old-other.jsonl`, parentSessionPath: pLiveParent.filePath, updatedAt: NOW - 20 * DAY_MS });

	const plan = planSessionAutoArchive(
		[pOk, cFlatOk, cNestedOk, pRecentChild, cRecent, pLiveChild, cLive, pPinnedChild, cPinned, pSupersededChild, cSuperseded, pLiveParent, cOldOfLiveParent, orphanChild, independentFork, cycleA, cycleB, otherProject],
		NOW,
		defaultPlanOptions({
			pinnedSessionIds: ["old-child-pin"],
			hasLiveRuntime: (id) => id === "c-live",
		}),
	);

	assert.deepEqual(plain(plan.map((item) => item.rootId).sort()), ["fork", "orphan-child", "p-ok", "p-other"]);
	const okTree = plan.find((item) => item.rootId === "p-ok");
	assert.deepEqual(plain([...okTree.memberIds].sort()), ["c-flat-ok", "c-nested-ok", "p-ok"]);
});

// ── Archiver runtime behavior ───────────────────────────────────────────

test("sweep only rechecks the candidate subtree and notices new parents and protected children", async () => {
	const first = makeEntry("first", { updatedAt: NOW - 30 * DAY_MS });
	const parent = makeEntry("parent");
	const reparented = makeEntry("reparented");
	const entries = [first, parent, reparented, ...Array.from({ length: 20 }, (_, i) => makeEntry(`free-${i}`))];
	const checks = new Map();
	const archived = [];
	const archiver = new SessionAutoArchiver({
		catalog: { listEntries: () => entries, getLocalFilePath: (id) => entries.find((entry) => entry.id === id)?.filePath },
		runtime: {
			getFocusedSession: () => undefined,
			hasLiveRuntime: (id) => {
				checks.set(id, (checks.get(id) ?? 0) + 1);
				return false;
			},
			isActivating: () => false,
		},
		getSettings: () => ({ sessionAutoArchiveEnabled: true, sessionAutoArchiveOlderThanDays: 14, sessionAutoArchiveExcludePinned: true }),
		archiveSession: async (id) => {
			archived.push(id);
			if (id === first.id) {
				entries.push(makeEntry("new-child", { parentSessionPath: parent.filePath, updatedAt: NOW }));
				const newParent = makeEntry("new-parent");
				entries.push(newParent);
				reparented.parentSessionPath = newParent.filePath;
			}
			return true;
		},
		now: () => NOW,
	});
	await archiver.sweep();
	assert.equal(archived.length, 21);
	assert.ok(!archived.includes(parent.id) && !archived.includes(reparented.id));
	for (const id of archived) assert.equal(checks.get(id), 2, `${id}: initial plan and own pre-archive check only`);
});

test("sweep re-validates live state mid-run, isolates errors, dedupes concurrent calls, and honors timers", async (t) => {
	const entries = [makeEntry("first", { updatedAt: NOW - 30 * DAY_MS }), makeEntry("turns-live", { updatedAt: NOW - 25 * DAY_MS }), makeEntry("fails", { updatedAt: NOW - 20 * DAY_MS }), makeEntry("last", { updatedAt: NOW - 15 * DAY_MS })];
	const live = new Set();
	const archived = [];
	const refreshed = [];
	const warns = [];
	const settings = { sessionAutoArchiveEnabled: true, sessionAutoArchiveOlderThanDays: 14, sessionAutoArchiveExcludePinned: true, pinnedSessionIds: [] };
	let archiveCalls = 0;

	const archiver = new SessionAutoArchiver({
		catalog: {
			listEntries: () => entries,
			getLocalFilePath: (id) => entries.find((entry) => entry.id === id)?.filePath,
		},
		runtime: {
			getFocusedSession: () => undefined,
			hasLiveRuntime: (id) => live.has(id),
			isActivating: () => false,
		},
		getSettings: () => settings,
		archiveSession: async (id) => {
			archiveCalls += 1;
			await Promise.resolve();
			if (id === "first") live.add("turns-live");
			if (id === "fails") throw new Error("disk busy");
			archived.push(id);
			return { leftoverCount: 0 };
		},
		onArchived: (projectIds) => refreshed.push(...projectIds),
		logger: { info: () => undefined, warn: (...args) => warns.push(args), error: () => undefined, debug: () => undefined },
		now: () => NOW,
	});

	const [resA, resB] = await Promise.all([archiver.sweep(), archiver.sweep()]);
	assert.deepEqual(plain(resA), ["first", "last"]);
	assert.deepEqual(plain(resB), ["first", "last"]);
	assert.equal(archiveCalls, 3, "concurrent sweeps must share one in-flight run");
	assert.deepEqual(archived, ["first", "last"]);
	assert.deepEqual(refreshed, ["p1"]);
	assert.equal(warns.length, 1);

	const twoEntries = [makeEntry("a", { updatedAt: NOW - 30 * DAY_MS }), makeEntry("b", { updatedAt: NOW - 25 * DAY_MS })];
	const stoppedIds = [];
	const dynamicSettings = { ...settings };
	const stopMidSweep = new SessionAutoArchiver({
		catalog: { listEntries: () => twoEntries, getLocalFilePath: (id) => twoEntries.find((e) => e.id === id)?.filePath },
		runtime: { getFocusedSession: () => undefined, hasLiveRuntime: () => false, isActivating: () => false },
		getSettings: () => dynamicSettings,
		archiveSession: async (id) => {
			stoppedIds.push(id);
			dynamicSettings.sessionAutoArchiveEnabled = false;
			return { leftoverCount: 0 };
		},
		now: () => NOW,
	});
	assert.deepEqual(plain(await stopMidSweep.sweep()), ["a"]);
	assert.deepEqual(stoppedIds, ["a"]);

	t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
	const { SessionAutoArchiver: TimedArchiver } = loadTsCommonJs("src/main/sessions/SessionAutoArchiver.ts");
	let timerRuns = 0;
	const scheduled = new TimedArchiver({
		catalog: { listEntries: () => [makeEntry("t1")], getLocalFilePath: () => "/home/dev/.pi/agent/sessions/-proj/t1.jsonl" },
		runtime: { getFocusedSession: () => undefined, hasLiveRuntime: () => false, isActivating: () => false },
		getSettings: () => ({ ...settings }),
		archiveSession: async () => {
			timerRuns += 1;
			return false;
		},
		now: () => NOW,
	});
	scheduled.start();
	scheduled.start();
	t.mock.timers.tick(SESSION_AUTO_ARCHIVE_STARTUP_DELAY_MS - 1);
	await Promise.resolve();
	assert.equal(timerRuns, 0);
	t.mock.timers.tick(1);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(timerRuns, 1);
	t.mock.timers.tick(SESSION_AUTO_ARCHIVE_SWEEP_INTERVAL_MS);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(timerRuns, 2);
	scheduled.stop();
	scheduled.stop();
	t.mock.timers.tick(SESSION_AUTO_ARCHIVE_SWEEP_INTERVAL_MS * 2);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(timerRuns, 2);
});

// ── End-to-end: real SessionScanner + SessionCatalog + archive IPC ──────

test("end-to-end auto-archive and unarchive preserve parent/flat/nested consistency and refuse live child subtrees", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "pideck-auto-archive-e2e-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));

	const sessionsRoot = join(home, ".pi", "agent", "sessions");
	const projectDir = join(sessionsRoot, "-proj");
	const catalogPath = join(home, "session-catalog.json");

	const idleParentPath = join(projectDir, "idle-parent.jsonl");
	const idleNestedPath = join(projectDir, "idle-parent", "nested-child.jsonl");
	const idleFlatPath = join(projectDir, "idle-flat.jsonl");
	const guardedParentPath = join(projectDir, "guarded-parent.jsonl");
	const guardedChildPath = join(projectDir, "guarded-child.jsonl");

	writeJsonl(idleParentPath, sessionLines("idle-p", "C:\\proj"));
	writeJsonl(idleNestedPath, sessionLines("idle-n", "C:\\proj", { parentSession: idleParentPath }));
	writeJsonl(idleFlatPath, [...sessionLines("idle-f", "C:\\proj", { parentSession: idleParentPath }), { type: "session_info", name: "explore#1234abcd" }]);
	writeJsonl(guardedParentPath, sessionLines("guard-p", "C:\\proj"));
	writeJsonl(guardedChildPath, [...sessionLines("guard-c", "C:\\proj", { parentSession: guardedParentPath }), { type: "session_info", name: "scout#abcd1234" }]);

	const { SessionScanner } = loadSessionScanner(home);
	const scanner = new SessionScanner();
	const scanned = await scanner.list();

	const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts");
	const catalog = new SessionCatalog(catalogPath, {}, undefined, (filePath, options) => scanner.inferSessionNameAndValidity(filePath, options));
	await catalog.load();
	await catalog.mergeScanned("p1", scanned);

	const idByFile = new Map(catalog.listEntries().map((entry) => [entry.filePath, entry.id]));
	const idleParentId = idByFile.get(idleParentPath);
	const idleNestedId = idByFile.get(idleNestedPath);
	const idleFlatId = idByFile.get(idleFlatPath);
	const guardedParentId = idByFile.get(guardedParentPath);
	const guardedChildId = idByFile.get(guardedChildPath);
	assert.ok(idleParentId && idleNestedId && idleFlatId && guardedParentId && guardedChildId, "all scanned sessions must be registered");
	for (const id of [idleParentId, idleNestedId, idleFlatId, guardedParentId, guardedChildId]) {
		await catalog.update(id, { updatedAt: NOW - 20 * DAY_MS });
	}
	assert.equal(catalog.get(idleFlatId)?.parentSessionPath, idleParentPath);
	assert.equal(catalog.get(guardedChildId)?.parentSessionPath, guardedParentPath);

	const bound = new Set([guardedChildId]);
	const handlers = new Map();
	const { registerSessionCatalogArchiveIpc } = loadTsCommonJs("src/main/ipc/sessionCatalogArchiveIpc.ts", {
		stubs: { electron: { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } } },
	});
	const archiveActions = registerSessionCatalogArchiveIpc({
		sessionCatalog: catalog,
		sessionRuntimeCoordinator: {
			getTarget: (sessionId) => (bound.has(sessionId) ? { sessionId, agentId: `agent-${sessionId}`, runtimeGeneration: 1 } : undefined),
			isActivating: () => false,
		},
		projectStore: { get: () => ({ id: "p1", path: "C:\\proj" }) },
		sessionScanner: scanner,
		mainCopy: (key) => key,
		appLogger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
	});

	await assert.rejects(() => handlers.get(ipcChannels.sessionsCatalogArchive)({}, guardedParentId), /session\.stopBeforeDelete/);
	assert.equal(existsSync(guardedParentPath), true);
	assert.equal(existsSync(guardedChildPath), true);

	const refreshedProjects = [];
	const archiver = new SessionAutoArchiver({
		catalog,
		runtime: {
			getFocusedSession: () => undefined,
			hasLiveRuntime: (id) => bound.has(id),
			isActivating: () => false,
		},
		getSettings: () => ({
			sessionAutoArchiveEnabled: true,
			sessionAutoArchiveOlderThanDays: 14,
			sessionAutoArchiveExcludePinned: true,
			pinnedSessionIds: [],
		}),
		archiveSession: (id) => archiveActions.archive(id),
		onArchived: (projectIds) => refreshedProjects.push(...projectIds),
		now: () => NOW,
	});

	const archivedIds = await archiver.sweep();
	assert.deepEqual(plain(archivedIds), [idleParentId]);
	assert.deepEqual(refreshedProjects, ["p1"]);

	assert.equal(existsSync(idleParentPath), false);
	assert.equal(existsSync(idleNestedPath), false);
	assert.equal(existsSync(idleFlatPath), false);
	assert.equal(existsSync(guardedParentPath), true);
	assert.equal(existsSync(guardedChildPath), true);

	assert.equal(catalog.get(idleParentId), undefined);
	assert.equal(catalog.get(idleNestedId), undefined);
	assert.equal(catalog.get(idleFlatId), undefined);
	assert.ok(catalog.get(guardedParentId));
	assert.ok(catalog.get(guardedChildId));

	const archivedList = await archiveActions.listArchived();
	const archivedParent = archivedList.find((row) => row.originalPath === idleParentPath);
	assert.ok(archivedParent, "archived parent must appear in the existing archive listing");

	assert.equal(await archiveActions.restore(archivedParent.summary.filePath), true);
	assert.equal(existsSync(idleParentPath), true);
	assert.equal(existsSync(idleNestedPath), true);
	assert.equal(existsSync(idleFlatPath), true);
	assert.deepEqual(JSON.parse(readFileSync(join(sessionsRoot, ".pideck-archive", "index.json"), "utf8")), {});
});

test("stop awaits in-flight archive, halts remaining candidates, and blocks post-stop sweeps", async () => {
	const entries = [makeEntry("first", { updatedAt: NOW - 30 * DAY_MS }), makeEntry("second", { updatedAt: NOW - 25 * DAY_MS })];
	const calls = [];
	let releaseFirst;
	let firstStarted;
	let pauseFirst = true;
	const startedPromise = new Promise((resolve) => {
		firstStarted = resolve;
	});
	const archiver = new SessionAutoArchiver({
		catalog: { listEntries: () => entries, getLocalFilePath: (id) => entries.find((e) => e.id === id)?.filePath },
		runtime: { getFocusedSession: () => undefined, hasLiveRuntime: () => false, isActivating: () => false },
		getSettings: () => ({ sessionAutoArchiveEnabled: true, sessionAutoArchiveOlderThanDays: 14, sessionAutoArchiveExcludePinned: true, pinnedSessionIds: [] }),
		archiveSession: async (id) => {
			calls.push(id);
			if (id === "first" && pauseFirst) {
				pauseFirst = false;
				firstStarted();
				await new Promise((resolve) => {
					releaseFirst = resolve;
				});
			}
			return { leftoverCount: 0 };
		},
		now: () => NOW,
	});

	const sweepPromise = archiver.sweep();
	await startedPromise;
	let stopResolved = false;
	const stopPromise = archiver.stop().then(() => {
		stopResolved = true;
	});
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(stopResolved, false, "stop() must wait for in-flight archive before returning");
	releaseFirst();
	await stopPromise;
	const swept = await sweepPromise;
	assert.deepEqual(plain(swept), ["first"]);
	assert.deepEqual(calls, ["first"], "stopped archiver must not start archiving second candidate");
	assert.deepEqual(plain(await archiver.sweep()), [], "post-stop sweep must be a no-op");
	archiver.start();
	assert.deepEqual(plain(await archiver.sweep()), ["first", "second"]);
	await archiver.stop();
});

test("hasBoundRuntime protects error-state and pending-UI sessions without reviving them", async () => {
	const { SessionRuntimeCoordinator } = loadTsCommonJs("src/main/sessions/SessionRuntimeCoordinator.ts");
	const tabs = [
		{ id: "agent-err", projectId: "p1", cwd: "/w", title: "err", status: "error", createdAt: 1 },
		{ id: "agent-closed", projectId: "p1", cwd: "/w", title: "closed", status: "closed", createdAt: 1 },
	];
	let reviveCalls = 0;
	const coordinator = new SessionRuntimeCoordinator(
		{ get: () => undefined, resolveSessionId: (id) => id },
		{
			list: () => tabs,
			reviveIfProcessAlive: () => {
				reviveCalls += 1;
				tabs[0].status = "idle";
				return true;
			},
		},
	);
	coordinator.agentIdBySession.set("s-err", "agent-err");
	coordinator.agentIdBySession.set("s-closed", "agent-closed");
	coordinator.pendingUiRequests.set("s-unbound\u0000r1", { sessionId: "s-unbound", agentId: "agent-x", runtimeGeneration: 1, requestId: "r1", method: "confirm", title: "ok?" });

	assert.equal(coordinator.hasBoundRuntime("s-err"), true);
	assert.equal(tabs[0].status, "error", "hasBoundRuntime must not mutate error status");
	assert.equal(reviveCalls, 0, "hasBoundRuntime must not invoke reviveIfProcessAlive");
	assert.equal(coordinator.hasBoundRuntime("s-closed"), false);
	assert.equal(coordinator.hasBoundRuntime("s-unbound"), true);
	assert.equal(coordinator.hasBoundRuntime("s-none"), false);

	const handlers = new Map();
	let getTargetCalls = 0;
	const { registerSessionCatalogArchiveIpc } = loadTsCommonJs("src/main/ipc/sessionCatalogArchiveIpc.ts", {
		stubs: { electron: { ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } } },
	});
	const archiveActions = registerSessionCatalogArchiveIpc({
		sessionCatalog: {
			get: () => makeEntry("s-err"),
			getLocalFilePath: () => "/home/dev/.pi/agent/sessions/-proj/s-err.jsonl",
			listSubtreeEntries: () => [{ id: "s-err" }],
		},
		sessionRuntimeCoordinator: {
			hasBoundRuntime: (id) => coordinator.hasBoundRuntime(id),
			getTarget: () => {
				getTargetCalls += 1;
				return undefined;
			},
			isActivating: () => false,
		},
		projectStore: { get: () => ({ id: "p1", path: "/w" }) },
		sessionScanner: { archive: async () => "/archived.jsonl" },
		mainCopy: (key) => key,
		appLogger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
	});
	await assert.rejects(() => archiveActions.archive("s-err"), /session\.stopBeforeDelete/);
	assert.equal(getTargetCalls, 0, "archive guard must prefer non-mutating hasBoundRuntime over getTarget");
	assert.equal(tabs[0].status, "error");
});

test("startSessionAutoArchiver wires hasBoundRuntime, hasPendingUiRequest, catalog refresh, and async stop", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
	const { startSessionAutoArchiver } = loadTsCommonJs("src/main/startup/sessionAutoArchive.ts");
	const entries = [makeEntry("ui-wait"), makeEntry("err-live"), makeEntry("eligible")];
	const archived = [];
	const refreshed = [];
	let releaseEligible;
	const stop = startSessionAutoArchiver({
		sessionCatalog: {
			listEntries: () => entries,
			getLocalFilePath: (id) => entries.find((e) => e.id === id)?.filePath,
		},
		sessionRuntimeCoordinator: {
			getFocusedSession: () => undefined,
			hasBoundRuntime: (id) => id === "err-live",
			isActivating: () => false,
			listPendingUiRequests: (id) => (id === "ui-wait" ? [{ sessionId: "ui-wait", agentId: "a", runtimeGeneration: 1, requestId: "r", method: "confirm", title: "?" }] : []),
		},
		settingsStore: {
			get: () => ({ sessionAutoArchiveEnabled: true, sessionAutoArchiveOlderThanDays: 14, sessionAutoArchiveExcludePinned: true, pinnedSessionIds: [] }),
		},
		windowVisibleSessions: { isVisible: () => false },
		archiveSession: async (id) => {
			archived.push(id);
			await new Promise((resolve) => {
				releaseEligible = resolve;
			});
			return { leftoverCount: 0 };
		},
		getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: (channel, payload) => refreshed.push({ channel, payload }) } }),
		appLogger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
	});

	t.mock.timers.tick(SESSION_AUTO_ARCHIVE_STARTUP_DELAY_MS);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(archived, ["eligible"]);
	let stopped = false;
	const stopDone = stop().then(() => {
		stopped = true;
	});
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(stopped, false, "returned stop must await active startup sweep");
	releaseEligible();
	await stopDone;
	assert.deepEqual(plain(refreshed), [{ channel: ipcChannels.sessionsCatalogRefreshed, payload: { projectId: "p1" } }]);
});
