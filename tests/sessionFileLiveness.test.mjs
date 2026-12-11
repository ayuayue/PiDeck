import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { sessionFileExistsCached, clearSessionFileLivenessCache } = loadTsCommonJs("src/main/sessions/sessionFileLiveness.ts");
test.afterEach(() => clearSessionFileLivenessCache());

test("存在与不存在都按 TTL 缓存，过期后异步重新判定", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-liveness-"));
	try {
		const present = join(root, "a.jsonl");
		const missing = join(root, "gone.jsonl");
		writeFileSync(present, "{}");
		const now = 1_000_000;
		assert.equal(await sessionFileExistsCached(present, now), true);
		assert.equal(await sessionFileExistsCached(missing, now), false);
		rmSync(present);
		assert.equal(await sessionFileExistsCached(present, now + 1_000), true, "TTL 内命中缓存");
		assert.equal(await sessionFileExistsCached(present, now + 3_000), false, "过期后重判");
		assert.equal(await sessionFileExistsCached(missing, now + 3_000), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("容量上限触发整体清空，删除路径的缓存键不会无界积累", async () => {
	const root = mkdtempSync(join(tmpdir(), "pideck-liveness-cap-"));
	try {
		const first = join(root, "0.jsonl");
		writeFileSync(first, "{}");
		const now = 1_000_000;
		assert.equal(await sessionFileExistsCached(first, now), true);
		rmSync(first);
		for (let index = 1; index <= 2_000; index += 1) await sessionFileExistsCached(join(root, `${index}.jsonl`), now);
		assert.equal(await sessionFileExistsCached(first, now + 1), false, "容量清空必须让旧结果失效");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("并发同路径只探测一次，清空期间未完成的旧探测不会重新插入缓存", async () => {
	const pending = [];
	const h = loadTsCommonJs("src/main/sessions/sessionFileLiveness.ts", { stubs: { "node:fs/promises": { access: () => new Promise((resolve) => pending.push(resolve)) } } });
	const first = h.sessionFileExistsCached("/same", 1);
	assert.equal(h.sessionFileExistsCached("/same", 10_000), first, "未完成的 I/O 也要去重");
	assert.equal(pending.length, 1);
	h.clearSessionFileLivenessCache();
	pending[0]();
	assert.equal(await first, true);
	const second = h.sessionFileExistsCached("/same", 1);
	assert.notEqual(second, first);
	assert.equal(pending.length, 2);
	pending[1]();
	assert.equal(await second, true);
});

test("冷缓存的文件探测有界并发，挂起 I/O 不阻塞事件循环且结果保持原顺序", async () => {
	let active = 0;
	let peak = 0;
	let probes = 0;
	let release;
	const gate = new Promise((resolve) => {
		release = resolve;
	});
	const h = loadTsCommonJs("src/main/sessions/sessionFileLiveness.ts", {
		stubs: {
			"node:fs/promises": {
				access: async () => {
					active += 1;
					probes += 1;
					peak = Math.max(peak, active);
					await gate;
					active -= 1;
				},
			},
			"node:fs": {
				existsSync: () => {
					throw new Error("synchronous liveness I/O is forbidden");
				},
			},
		},
	});
	const rows = Array.from({ length: 25 }, (_, index) => ({ id: String(index), filePath: `/local/${index}.jsonl` }));
	const result = h.filterLiveSessionRecords(rows, () => false);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(active, 8, "主进程可以在 access 未完成时继续处理事件，且最多 8 个探测");
	release();
	assert.deepEqual(
		Array.from(await result, (row) => row.id),
		rows.map((row) => row.id),
	);
	assert.equal(probes, 25);
	assert.equal(peak, 8);
});

test("无文件/宿主/WSL/UNC/活运行时豁免，并保护等待探测期间新绑定的 standby", async () => {
	let rejectProbe;
	const probes = [];
	const h = loadTsCommonJs("src/main/sessions/sessionFileLiveness.ts", {
		stubs: {
			"node:fs/promises": {
				access: (path) => {
					probes.push(path);
					return new Promise((_, reject) => {
						rejectProbe = reject;
					});
				},
			},
		},
	});
	const live = new Set(["live"]);
	const rows = [
		{ id: "draft" },
		{ id: "dsh", backend: "dsh", filePath: "/host" },
		{ id: "acp", backend: "acp", filePath: "/agent" },
		{ id: "wsl", environment: "wsl", filePath: "/home/u/history" },
		{ id: "unc", filePath: "\\\\offline\\share\\history" },
		{ id: "live", filePath: "/not-yet-created" },
		{ id: "binding", filePath: "/becomes-live" },
	];
	const result = h.filterLiveSessionRecords(rows, (id) => live.has(id));
	assert.deepEqual(probes, ["/becomes-live"]);
	live.add("binding");
	rejectProbe(new Error("ENOENT"));
	assert.deepEqual(
		Array.from(await result, (row) => row.id),
		rows.map((row) => row.id),
	);
});
