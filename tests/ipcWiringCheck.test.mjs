import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { discoverChannelModules, extractObject, parseEntries } from "../scripts/check-ipc-wiring.mjs";

test("discoverChannelModules 自动发现 src/shared/ipc.ts 中所有展开的拆分通道模块", () => {
	const ipcPath = join(process.cwd(), "src/shared/ipc.ts");
	const source = readFileSync(ipcPath, "utf8");
	const modules = discoverChannelModules(source, ipcPath);
	assert.ok(modules.length >= 9, `预期至少发现 9 个拆分模块，实际 ${modules.length}`);
	const files = modules.map((m) => m.file);
	assert.ok(files.includes("src/shared/ipcGitPanelChannels.ts"));
	assert.ok(files.includes("src/shared/automationIpc.ts"));
	// 每个发现的模块都必须能正常解析出非空通道表
	for (const mod of modules) {
		const entries = parseEntries(extractObject(readFileSync(mod.absPath, "utf8"), mod.exportName));
		assert.ok(entries.length > 0, `${mod.file} 未解析出通道条目`);
	}
});

test("discoverChannelModules 支持别名 import，且遇到未知展开时显式报错而不是静默漏检", () => {
	const dir = mkdtempSync(join(tmpdir(), "pideck-ipc-discover-"));
	try {
		const subPath = join(dir, "extraChannels.ts");
		writeFileSync(subPath, 'export const rawExtra = {\n\tfooPing: "extra:ping",\n} as const;\n', "utf8");
		const ipcPath = join(dir, "ipc.ts");
		const goodSource = ['import { rawExtra as extraAlias } from "./extraChannels";', "export const ipcChannels = {", "\t...extraAlias,", '\trootPing: "root:ping",', "} as const;"].join("\n");
		const discovered = discoverChannelModules(goodSource, ipcPath);
		assert.equal(discovered.length, 1);
		assert.equal(discovered[0].exportName, "rawExtra");

		const badSource = ["export const ipcChannels = {", "\t...mysteryChannels,", "} as const;"].join("\n");
		assert.throws(() => discoverChannelModules(badSource, ipcPath), /mysteryChannels/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
