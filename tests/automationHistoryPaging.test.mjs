import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const handlers = new Map();
const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
const { registerSessionMessageReadIpc } = loadTsCommonJs("src/main/ipc/sessionMessageReadIpc.ts", { stubs: { electron: { ipcMain: { handle: (k, v) => handlers.set(k, v) } } } });
const { automationMessageId } = loadTsCommonJs("src/shared/automationSessionEntries.ts");

for (const backend of ["pi", "dsh"])
	test("automation paging retains " + backend + " history and original process addresses", async () => {
		const entry = { id: "session", projectId: "project", backend, automationRun: { id: "b" }, ...(backend === "pi" ? { filePath: "prior.jsonl" } : { dshSessionId: "host" }) };
		const messages = ["a", "b"].flatMap((run) => ["user", "assistant"].map((role, i) => ({ role, id: automationMessageId(run, i), text: run + i, timestamp: i })));
		const prior = (before, addr) => ({ messages: [{ id: addr ?? "prior", text: "old", role: "assistant" }], total: 2, nextBefore: before === undefined ? 1 : null });
		const groups = [{ groupId: "prior" }];
		registerSessionMessageReadIpc({
			sessionCatalog: { get: () => entry, getLocalFilePath: () => entry.filePath, readAutomationTurns: async () => messages },
			sessionRuntimeCoordinator: { getTarget: () => undefined },
			agentManager: { readSessionDisplayTurnPage: async (_path, _id, before, _size, addr) => prior(before, addr), timelineNodes: { readTimelineProcessGroups: async () => groups } },
			dshBackend: { readDshHistoryPage: async (_id, before, opts) => prior(before, opts.target?.beforeEntryId), readDshTimelineProcessIndex: async () => ({ groupsForReply: () => groups }) },
			appLogger: { warn() {}, info() {} },
		});
		const read = (before, opts) => handlers.get(ipcChannels.sessionsCatalogReadMessagePage)(null, entry.id, before, 1, opts);
		const current = await read();
		assert.equal(current.messages[0].text, "b0");
		const earlier = await read(current.nextBefore, { beforeEntryId: current.nextBeforeEntryId });
		assert.equal(earlier.messages[0].text, "a0");
		assert.ok(earlier.nextBefore > 0);
		const original = await read(earlier.nextBefore, { beforeEntryId: earlier.nextBeforeEntryId });
		assert.equal(original.messages[0].text, "old");
		assert.equal((await read(original.nextBefore)).nextBefore, null);
		const direct = await read(undefined, { beforeEntryId: "prior", includeBeforeEntry: true });
		assert.equal(direct.messages[0].id, "prior");
		const reply = await handlers.get(ipcChannels.sessionsCatalogReadTimelineNode)(null, entry.id, { kind: "groups", replyId: "prior" });
		assert.equal(reply.value[0]?.groupId, "prior");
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
