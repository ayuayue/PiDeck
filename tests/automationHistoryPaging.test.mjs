import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const handlers = new Map();
const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
const { registerSessionMessageReadIpc } = loadTsCommonJs("src/main/ipc/sessionMessageReadIpc.ts", { stubs: { electron: { ipcMain: { handle: (k, v) => handlers.set(k, v) } } } });
const { automationMessageId } = loadTsCommonJs("src/shared/automationSessionEntries.ts");

const { createWebSurfaceDeps } = loadTsCommonJs("src/main/startup/webServiceDepsWeb.ts", { stubs: { electron: { app: {} }, "../web/MobileArchives": { MobileArchives: class {} } } });
for (const backend of ["pi", "dsh"])
	test("automation paging retains " + backend + " history and original process addresses", async () => {
		const entry = { id: "session", projectId: "project", backend, automationRun: { id: "b" }, ...(backend === "pi" ? { filePath: "prior.jsonl" } : { dshSessionId: "host" }) };
		const messages = ["a", "b"].flatMap((run) => ["user", "assistant"].map((role, i) => ({ role, id: automationMessageId(run, i), text: run + i, timestamp: i })));
		const prior = (before, addr, after) =>
			after === "prior" ? { messages: [], nextBefore: null, total: 2 } : after === "lost" ? { messages: [], nextBefore: null, total: 2, anchorLost: true } : { messages: [{ id: addr ?? "prior", text: "old", role: "assistant" }], total: 2, nextBefore: before === undefined ? 1 : null };
		const groups = [{ groupId: "prior" }];
		let reads = 0;
		const sessionCatalog = {
			get: () => entry,
			getLocalFilePath: () => entry.filePath,
			readAutomationTurns: async () => {
				reads++;
				return messages;
			},
		};
		const web = createWebSurfaceDeps({ getSessionCatalog: () => sessionCatalog, agentManager: { readSessionDisplayTurnPage: async (_path, _id, before) => prior(before) }, dshAgentManager: { readHistoryPage: async (_id, before) => prior(before) }, shouldUseDevRendererUrl: () => false });
		registerSessionMessageReadIpc({
			sessionCatalog,
			sessionRuntimeCoordinator: { getTarget: () => undefined },
			agentManager: { readSessionDisplayTurnPage: async (_path, _id, before, _size, addr, opts) => prior(before, addr, opts?.afterEntryId), timelineNodes: { readTimelineProcessGroups: async () => groups } },
			dshBackend: { readDshHistoryPage: async (_id, before, opts) => prior(before, opts.target?.beforeEntryId, opts.target?.afterEntryId), readDshTimelineProcessIndex: async () => ({ groupsForReply: () => groups }) },
			appLogger: { warn() {}, info() {} },
		});
		const read = (before, opts) => handlers.get(ipcChannels.sessionsCatalogReadMessagePage)(null, entry.id, before, 1, opts);
		// A numeric boundary must not require another read of all automation segments.
		for (const fetch of [read, (before) => web.readSessionMessagePage(entry.id, before, 1)]) {
			const current = await fetch();
			assert.equal(current.messages[0].text, "b0");
			const earlier = await fetch(current.nextBefore);
			assert.equal(earlier.messages[0].text, "a0");
			assert.ok(earlier.nextBefore > 0);
			const priorReads = reads;
			const original = await fetch(earlier.nextBefore);
			assert.equal(original.messages[0].text, "old");
			assert.equal((await fetch(original.nextBefore)).nextBefore, null);
			assert.equal(reads, priorReads, backend + " duplicate transcript scan at legacy boundary");
			assert.equal(earlier.nextBeforeEntryId, messages[0].id);
		}
		const initial = await web.readSessionMessagePage(entry.id, undefined, 1);
		assert.ok(initial.automationVersion);
		const savedFirst = messages[0];
		messages[0] = { ...savedFirst, id: automationMessageId("replacement", 0) };
		assert.notEqual((await web.readSessionMessagePage(entry.id, undefined, 1)).automationVersion, initial.automationVersion);
		messages[0] = savedFirst;
		assert.equal((await web.readSessionMessagePage(entry.id, initial.nextBefore, 1)).automationVersion, initial.automationVersion);
		const current = await read();
		const earlier = await read(current.nextBefore, { beforeEntryId: current.nextBeforeEntryId });
		assert.equal(earlier.messages[0].text, "a0");
		assert.equal((await read(earlier.nextBefore, { beforeEntryId: earlier.nextBeforeEntryId })).messages[0].text, "old");
		assert.equal((await read(undefined, { beforeEntryId: messages[0].id, includeBeforeEntry: true })).messages[0].text, "a0");
		assert.equal((await read(undefined, { beforeEntryId: automationMessageId("missing", 0) })).messages.length, 0);
		// A stable address wins when a numeric cursor was captured in the other source.
		assert.equal((await read(earlier.nextBefore, { beforeEntryId: "prior", includeBeforeEntry: true })).messages[0].id, "prior");
		const direct = await read(undefined, { beforeEntryId: "prior", includeBeforeEntry: true });
		assert.equal(direct.messages[0].id, "prior");
		const lastLegacy = await read(undefined, { afterEntryId: "older" });
		assert.equal(lastLegacy.nextAfterEntryId, "prior");
		assert.equal(direct.nextAfterEntryId, lastLegacy.nextAfterEntryId, "jumping to the last legacy row must also reach automation");
		const firstNew = await read(undefined, { afterEntryId: lastLegacy.nextAfterEntryId });
		assert.deepEqual(firstNew.messages.map((m) => m.text).join(","), "a0,a1");
		assert.equal((await read(undefined, { afterEntryId: firstNew.nextAfterEntryId })).messages[0].text, "b0");
		assert.equal((await read(undefined, { afterEntryId: "lost" })).anchorLost, true);
		const reply = await handlers.get(ipcChannels.sessionsCatalogReadTimelineNode)(null, entry.id, { kind: "groups", replyId: "prior" });
		assert.equal(reply.value[0]?.groupId, "prior");
		for (const fetch of [read, (before) => web.readSessionMessagePage(entry.id, before, 1)]) {
			const saved = messages.splice(0);
			assert.equal((await fetch()).messages[0].text, "old");
			messages.push(...saved);
		}
		const small = await web.readSessionMessages(entry.id);
		assert.equal(small.windowStart, 0);
		assert.equal(small.truncated, true);
		assert.equal((await web.readSessionMessagePage(entry.id, small.nextBefore, 1)).messages[0].text, "old");
		const original = messages.slice();
		messages.push(...Array.from({ length: 256 }, (_, i) => ({ role: "user", id: automationMessageId("more", i), text: String(i) })));
		const large = await web.readSessionMessages(entry.id);
		assert.equal(large.windowStart, 4);
		assert.equal(large.messages.length, 256);
		const rest = await web.readSessionMessagePage(entry.id, large.nextBefore, 10);
		assert.deepEqual(
			Array.from(rest.messages, (m) => m.text),
			original.map((m) => m.text),
		);
		assert.equal((await web.readSessionMessagePage(entry.id, rest.nextBefore, 1)).messages[0].text, "old");
		messages.splice(4);
		delete entry.filePath;
		delete entry.dshSessionId;
		for (const fetch of [read, (before) => web.readSessionMessagePage(entry.id, before, 1)]) {
			const recent = await fetch();
			assert.equal(recent.nextBefore, 2);
			const oldest = await fetch(recent.nextBefore);
			assert.equal(oldest.nextBefore, null);
			assert.equal(oldest.messages[0].text, "a0");
		}
	});

test("temporary DSH executions do not replace the adopted history or appear as unrelated sessions", async (t) => {
	const { mkdtemp, rm } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const { tmpdir } = await import("node:os");
	const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts");
	const { knownForeignSessionIds } = loadTsCommonJs("src/main/dsh/dshForeignSync.ts");
	const root = await mkdtemp(join(tmpdir(), "pideck-adopt-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const boot = async () => {
		const catalog = new SessionCatalog(join(root, "sessions.json"));
		await catalog.load();
		return catalog;
	};
	const catalog = await boot();
	const input = { projectId: "p", source: "pi", environment: "native", title: "scheduled", backend: "dsh" };
	const prior = await catalog.createDraft({ ...input, dshSessionId: "original" });
	const adopted = await catalog.createDraft({ ...input, priorAutomationSessions: [prior.id], automationRun: { id: "r", projectId: "p", taskId: "task", queuedAt: 1 } });
	assert.equal(adopted.id, prior.id);
	for (const dshSessionId of ["temporary1", "temporary2", "temporary2"]) await catalog.attachRuntime({ sessionId: prior.id, dshSessionId, promoteToActive: true });
	const after = await boot();
	assert.equal(after.get(prior.id).dshSessionId, "original");
	assert.deepEqual([...after.get(prior.id).automationDshHistory], ["temporary1", "temporary2"]);
	assert.deepEqual([...knownForeignSessionIds(after.listEntries())].sort(), ["original", "temporary1", "temporary2"]);
});
