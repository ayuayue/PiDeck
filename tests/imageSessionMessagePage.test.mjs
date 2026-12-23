/** Image/Video timelines use catalog cursors just like ACP; a full tail is not an older page. */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function turns(prefix, count = 20) {
	return Array.from({ length: count }, (_, index) => [
		{
			id: `${prefix}-u${index}`,
			agentId: "",
			role: "user",
			text: `Prompt ${index}`,
			timestamp: index,
		},
		{
			id: `${prefix}-a${index}`,
			agentId: "",
			role: "assistant",
			text: `Result ${index}`,
			timestamp: index,
		},
	]).flat();
}

function harness(backend, history) {
	const handlers = new Map();
	const { registerSessionIpc } = loadTsCommonJs("src/main/ipc/sessionIpc.ts", {
		stubs: {
			electron: {
				ipcMain: {
					handle: (channel, handler) => handlers.set(channel, handler),
				},
				dialog: {},
			},
		},
	});
	// 残留 filePath 是故意的：生成后端必须读独立存储，不能误读旧 pi 文件。
	const entry = {
		id: "deck-session",
		projectId: "p1",
		backend,
		filePath: "C:/stale/pi-session.jsonl",
	};
	registerSessionIpc({
		sessionCatalog: { get: () => entry },
		sessionRuntimeCoordinator: { getTarget: () => undefined },
		readImageSessionMessages: async () => (backend === "imagegen" ? history : []),
		readVideoSessionMessages: async () => (backend === "videogen" ? history : []),
	});
	return (before, size) => handlers.get("sessions:catalog-read-message-page")({}, "deck-session", before, size);
}

for (const backend of ["imagegen", "videogen"]) {
	test(`${backend}: catalog read paginates complete turns and terminates at the first turn`, async () => {
		const read = harness(backend, turns(backend));
		const newest = await read(undefined, 18);
		assert.equal(newest.messages.length, 36);
		assert.equal(newest.messages[0].id, `${backend}-u2`);
		assert.equal(newest.messages.at(-1).id, `${backend}-a19`);
		assert.equal(newest.total, 40);
		assert.equal(newest.nextBefore, 4);

		const oldest = await read(newest.nextBefore, 18);
		assert.deepEqual(
			Array.from(oldest.messages, (message) => message.id),
			[`${backend}-u0`, `${backend}-a0`, `${backend}-u1`, `${backend}-a1`],
		);
		assert.equal(oldest.total, 40);
		assert.equal(oldest.nextBefore, null);
	});
}
