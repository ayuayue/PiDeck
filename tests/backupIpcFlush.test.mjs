import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

test("backup creation and restoration stop before touching files when settings flush fails", async () => {
	const handlers = new Map();
	const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
	const { registerBackupIpc } = loadTsCommonJs("src/main/ipc/backupIpc.ts", { stubs: { electron: { ipcMain } } });
	const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");
	let operations = 0;
	const touchBackup = () => {
		operations++;
		return { ok: true };
	};
	registerBackupIpc({
		configBackupManager: { create: touchBackup, restore: touchBackup },
		appLogger: { info() {} },
		flushSettings: async () => {
			throw new Error("settings write failed");
		},
	});
	await assert.rejects(handlers.get(ipcChannels.configBackupCreate)(null), /settings write failed/);
	await assert.rejects(handlers.get(ipcChannels.configBackupRestore)(null, "backup-1.json"), /settings write failed/);
	assert.equal(operations, 0);
});
