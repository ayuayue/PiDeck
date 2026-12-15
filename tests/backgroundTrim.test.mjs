import assert from "node:assert/strict";
import test from "node:test";

import { hasActiveSwap, localAllocatorTrim, pageOutPass, pageOutRanges, startBackgroundTrim, windowsWorkingSetTrim } from "../src/main/memory/backgroundTrim.ts";

const MiB = 1024 * 1024;
const SWAPS_HEADER = "Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority";
const SWAPS_WITH_SPACE = `${SWAPS_HEADER}\n/dev/sdc                                partition\t8388608\t\t0\t\t-2\n`;

// WSL Ubuntu 22.04 / node 22 的 /proc/self/maps 实测行，原样保留用于校验解析：
// 匿名段行尾是一个空格（不是用 0 填充），[heap] 前有对齐用的空格。
const REAL_ANON_LINE = "06b46000-06b7d000 rw-p 00000000 00:00 0 ";
// 同一次 dump 的 [heap] 行：地址 0x083a2000，长度 0x1e6000，名字列对齐到第 73 列。
const REAL_HEAP_LINE = `${(0x083a_2000n).toString(16)}-${(0x083a_2000n + 0x1e6000n).toString(16)} rw-p 00000000 00:00 0`.padEnd(72) + "[heap]";
const REAL_STACK_LINE = "7ffd3a1f1000-7ffd3a212000 rw-p 00000000 00:00 0                          [stack]";

// 按内核格式拼一行 maps：名字列从第 73 列开始，匿名段保持行尾单空格。
function mapsLine({ start, size, perms = "rw-p", offset = "00000000", dev = "00:00", inode = "0", name = "" }) {
	const head = `${start.toString(16)}-${(start + BigInt(size)).toString(16)} ${perms} ${offset} ${dev} ${inode} `;
	return name ? head.padEnd(72) + name : head;
}

function withEnv(t, name, value) {
	const previous = process.env[name];
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
	t.after(() => {
		if (previous === undefined) delete process.env[name];
		else process.env[name] = previous;
	});
}

// 队列式 defer：把换页工作攒起来一次跑完，让"调用时不做同步 madvise"可断言。
function drain(queue) {
	let guard = 0;
	while (queue.length) {
		guard += 1;
		assert.ok(guard < 10_000, "defer 队列没有收敛");
		queue.shift()();
	}
}

function fakeLibc(behaviour = {}) {
	const calls = { trim: 0, madvise: [] };
	const load = () => ({
		func(signature) {
			if (signature === "int malloc_trim(size_t pad)") {
				return (pad) => {
					assert.equal(pad, 0);
					calls.trim += 1;
					return 1;
				};
			}
			assert.equal(signature, "int madvise(uintptr_t addr, size_t len, int advice)");
			return (start, length, advice) => {
				calls.madvise.push([start, length, advice]);
				return behaviour.advise ? behaviour.advise(start, length, advice) : 0;
			};
		},
	});
	return { load, calls };
}

function linuxTrim(behaviour, io) {
	const { load, calls } = fakeLibc(behaviour);
	return { calls, trim: localAllocatorTrim("linux", load, io) };
}

const sixBigSegments = Array.from({ length: 8 }, (_, index) => mapsLine({ start: BigInt(0x1000_0000 + index * 0x400_0000), size: 32 * MiB })).join("\n");

test("swap 探测：表头、空输出和 size=0 的残留条目都不算可用 swap", () => {
	assert.equal(hasActiveSwap(""), false);
	assert.equal(hasActiveSwap(`${SWAPS_HEADER}\n`), false);
	assert.equal(hasActiveSwap(`${SWAPS_HEADER}\n/swap.img                               file\t\t0\t\t0\t\t-3\n`), false);
});

test("swap 探测：只剩 Size > Used 的空闲空间才算可用 swap", () => {
	assert.equal(hasActiveSwap(SWAPS_WITH_SPACE), true);
	assert.equal(hasActiveSwap(`${SWAPS_HEADER}\r\n/swapfile file 2097148 12 -3\r\n`), true);
	// 已写满的 swap 加不进任何页，不该触发换页。
	assert.equal(hasActiveSwap(`${SWAPS_HEADER}\n/swapfile file 1048576 1048576 -2\n`), false);
	assert.equal(hasActiveSwap(`${SWAPS_HEADER}\n/swapfile file 1048576 1048577 -2\n`), false);
	assert.equal(hasActiveSwap(`${SWAPS_HEADER}\n/swapfile file 1048576 1048575 -2\n`), true);
});

test("swap 探测：文件名带空格时 Size 仍按行尾列解析", () => {
	assert.equal(hasActiveSwap(`${SWAPS_HEADER}\n/media/My Disk/swapfile file 1048576 0 -2\n`), true);
	assert.equal(hasActiveSwap(`${SWAPS_HEADER}\n/media/My Disk/swapfile file 0 0 -2\n`), false);
});

test("解析真实内核 maps 行：匿名段与 [heap] 都算候选，[stack] 不算", () => {
	assert.deepEqual(pageOutRanges([REAL_ANON_LINE, REAL_HEAP_LINE, REAL_STACK_LINE].join("\n")), [
		{ start: BigInt("0x06b46000"), length: 0x37000 },
		{ start: 0x083a_2000n, length: 0x1e6000 },
	]);
});

test("只挑私有匿名可写段：共享/文件/只读/可执行/带偏移/其它命名映射一律不碰", () => {
	const maps = [
		mapsLine({ start: 0x1000_0000n, size: 2 * MiB }),
		mapsLine({ start: 0x2000_0000n, size: 2 * MiB, name: "[heap]" }),
		mapsLine({ start: 0x3000_0000n, size: 8 * MiB, name: "[stack]" }),
		mapsLine({ start: 0x4000_0000n, size: 2 * MiB, perms: "rw-s" }),
		mapsLine({ start: 0x5000_0000n, size: 2 * MiB, name: "/usr/lib/libGL.so.1" }),
		mapsLine({ start: 0x6000_0000n, size: 2 * MiB, perms: "r--p" }),
		mapsLine({ start: 0x7000_0000n, size: 2 * MiB, perms: "rwxp" }),
		mapsLine({ start: 0x8000_0000n, size: 2 * MiB, offset: "00001000" }),
		mapsLine({ start: 0x9000_0000n, size: 2 * MiB, dev: "08:01", inode: "4212" }),
		mapsLine({ start: 0xa000_0000n, size: 2 * MiB, name: "[anon:glibc]" }),
		mapsLine({ start: 0xb000_0000n, size: 96 * MiB }),
		mapsLine({ start: 0xc000_0000n, size: 32 * 1024 }),
		mapsLine({ start: 0xd000_0000n, size: 64 * 1024 }),
		mapsLine({ start: 0xe000_0000n, size: 32 * MiB }),
	].join("\n");
	assert.deepEqual(pageOutRanges(maps), [
		{ start: 0x1000_0000n, length: 2 * MiB },
		{ start: 0x2000_0000n, length: 2 * MiB },
		{ start: 0xd000_0000n, length: 64 * 1024 },
		{ start: 0xe000_0000n, length: 32 * MiB },
	]);
});

test("每轮预算 192 MiB：多出来的段不进计划", () => {
	const ranges = pageOutRanges(sixBigSegments);
	assert.equal(ranges.length, 6);
	assert.equal(
		ranges.reduce((sum, range) => sum + range.length, 0),
		192 * MiB,
	);
});

test("预算不足时按剩余额度截断最后一段，不超发", () => {
	const maps = [mapsLine({ start: 0x1000_0000n, size: 32 * MiB }), mapsLine({ start: 0x4000_0000n, size: 8 * MiB })].join("\n");
	assert.deepEqual(pageOutRanges(maps, 36 * MiB), [
		{ start: 0x1000_0000n, length: 32 * MiB },
		{ start: 0x4000_0000n, length: 4 * MiB },
	]);
});

test("换页按 8 MiB 分块推进地址，advice 为 MADV_PAGEOUT", () => {
	const calls = [];
	const pass = pageOutPass([{ start: 0x1000_0000n, length: 32 * MiB }], (start, length, advice) => {
		calls.push([start, length, advice]);
		return 0;
	});
	let steps = 0;
	while (pass.step()) steps += 1;
	assert.equal(steps, 3, "每成功一块就交还一次事件循环");
	assert.deepEqual(calls, [
		[0x1000_0000n, 8 * MiB, 21],
		[0x1080_0000n, 8 * MiB, 21],
		[0x1100_0000n, 8 * MiB, 21],
		[0x1180_0000n, 8 * MiB, 21],
	]);
	assert.equal(pass.advisedBytes(), 32 * MiB);
});

test("单段收不回来只跳过该段：不影响其余段，也不中断整轮", () => {
	const calls = [];
	const ranges = [
		{ start: 0x1000_0000n, length: 8 * MiB },
		{ start: 0x2000_0000n, length: 8 * MiB },
		{ start: 0x3000_0000n, length: 8 * MiB },
	];
	const pass = pageOutPass(ranges, (start) => {
		calls.push(start);
		return start === 0x2000_0000n ? 11 : 0; // 11 = EAGAIN
	});
	while (pass.step()) {
		/* 走完一轮 */
	}
	assert.deepEqual(calls, [0x1000_0000n, 0x2000_0000n, 0x3000_0000n]);
	assert.equal(pass.advisedBytes(), 16 * MiB);
});

test("段内续块的失败不会重复计数，该段剩余部分放弃", () => {
	const ranges = [{ start: 0x1000_0000n, length: 16 * MiB }];
	const pass = pageOutPass(ranges, (start) => (start === 0x1080_0000n ? -1 : 0));
	assert.equal(pass.step(), true);
	assert.equal(pass.step(), false);
	assert.equal(pass.advisedBytes(), 8 * MiB);
});

test("整轮没有任何建议被接受：返回 0，不抛异常", () => {
	const pass = pageOutPass([{ start: 0x1000_0000n, length: 8 * MiB }], () => -1);
	assert.equal(pass.step(), false);
	assert.equal(pass.advisedBytes(), 0);
	assert.deepEqual(pageOutPass([]).step(), false);
});

test("Windows 只回收指定进程的工作集：0x1100 打开、句柄必关", () => {
	const calls = [];
	const load = () => ({
		func(signature) {
			if (signature.includes("OpenProcess")) {
				return (access, inherit, pid) => {
					calls.push(["open", access, inherit, pid]);
					return pid === 404 ? null : { pid };
				};
			}
			if (signature.includes("K32EmptyWorkingSet")) {
				return (handle) => {
					calls.push(["trim", handle.pid]);
					return 1;
				};
			}
			return (handle) => {
				calls.push(["close", handle.pid]);
				return 1;
			};
		},
	});
	const trim = windowsWorkingSetTrim(load);
	trim(404);
	trim(7);
	assert.deepEqual(calls, [
		["open", 0x1100, 0, 404],
		["open", 0x1100, 0, 7],
		["trim", 7],
		["close", 7],
	]);
});

test("Windows 回收失败也要关句柄", () => {
	const calls = [];
	const load = () => ({
		func(signature) {
			if (signature.includes("OpenProcess")) return () => ({ pid: 9 });
			if (signature.includes("K32EmptyWorkingSet")) {
				return () => {
					throw new Error("denied");
				};
			}
			return () => {
				calls.push("close");
				return 1;
			};
		},
	});
	assert.throws(() => windowsWorkingSetTrim(load)(9), /denied/);
	assert.deepEqual(calls, ["close"]);
});

test("Linux 默认只做 malloc_trim：不读 /proc、不排队换页", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", undefined);
	const reads = [];
	const queue = [];
	const { calls, trim } = linuxTrim({}, { readText: (path) => (reads.push(path), ""), defer: (run) => queue.push(run) });
	trim(process.pid);
	assert.equal(calls.trim, 1);
	assert.deepEqual(calls.madvise, []);
	assert.deepEqual(reads, []);
	assert.deepEqual(queue, []);
});

test("显式软件渲染模式：换页延后分块执行，调用时不同步 madvise", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const reads = [];
	const queue = [];
	const { calls, trim } = linuxTrim(
		{},
		{
			readText: (path) => {
				reads.push(path);
				return path === "/proc/swaps" ? SWAPS_WITH_SPACE : sixBigSegments;
			},
			defer: (run) => queue.push(run),
		},
	);
	trim(process.pid);
	assert.equal(calls.trim, 1);
	assert.deepEqual(calls.madvise, [], "扫描阶段不允许同步换页");
	assert.equal(queue.length, 1);
	assert.deepEqual(reads, ["/proc/swaps", "/proc/self/maps"]);
	drain(queue);
	assert.equal(calls.madvise.length, 24, "192 MiB / 8 MiB");
	assert.ok(calls.madvise.every(([, length, advice]) => length <= 8 * MiB && advice === 21));
	assert.equal(
		calls.madvise.reduce((sum, [, length]) => sum + length, 0),
		192 * MiB,
	);
	assert.deepEqual(
		calls.madvise.slice(0, 4).map(([start]) => start),
		[0x1000_0000n, 0x1080_0000n, 0x1100_0000n, 0x1180_0000n],
	);
	// 上一轮结束后下一次空闲可以再开一轮（main 回到 idle 仍会回收）。
	trim(process.pid);
	assert.equal(queue.length, 1);
});

test("无可用 swap 不换页，也不读 maps", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const reads = [];
	const queue = [];
	const swaps = `${SWAPS_HEADER}\n/swap.img                               file\t\t0\t\t0\t\t-3\n`;
	const { calls, trim } = linuxTrim({}, { readText: (path) => (reads.push(path), path === "/proc/swaps" ? swaps : sixBigSegments), defer: (run) => queue.push(run) });
	trim(process.pid);
	assert.equal(calls.trim, 1);
	assert.deepEqual(calls.madvise, []);
	assert.deepEqual(reads, ["/proc/swaps"]);
	assert.deepEqual(queue, []);
});

test("swap 已写满（Size == Used）只做 malloc_trim，不读 maps", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const reads = [];
	const queue = [];
	const swaps = `${SWAPS_HEADER}\n/swapfile file 1048576 1048576 -2\n`;
	const { calls, trim } = linuxTrim({}, { readText: (path) => (reads.push(path), path === "/proc/swaps" ? swaps : sixBigSegments), defer: (run) => queue.push(run) });
	trim(process.pid);
	assert.equal(calls.trim, 1);
	assert.deepEqual(reads, ["/proc/swaps"]);
	assert.deepEqual(queue, []);
});

test("/proc 读不到时降级：malloc_trim 照常，换页跳过且不抛错", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const queue = [];
	const { calls, trim } = linuxTrim(
		{},
		{
			readText: () => {
				throw new Error("EACCES");
			},
			defer: (run) => queue.push(run),
		},
	);
	assert.doesNotThrow(() => trim(process.pid));
	assert.equal(calls.trim, 1);
	assert.deepEqual(calls.madvise, []);
	assert.deepEqual(queue, []);
});

test("上一轮换页没结束时不会叠加排队", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const queue = [];
	const { calls, trim } = linuxTrim({}, { readText: (path) => (path === "/proc/swaps" ? SWAPS_WITH_SPACE : sixBigSegments), defer: (run) => queue.push(run) });
	trim(process.pid);
	trim(process.pid);
	assert.equal(queue.length, 1);
	drain(queue);
	assert.equal(calls.madvise.length, 24);
});

test("取消后已排队的换页分块不再调用 madvise，之后空闲可重新开始", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const queue = [];
	const { calls, trim } = linuxTrim(
		{},
		{
			readText: (path) => (path === "/proc/swaps" ? SWAPS_WITH_SPACE : sixBigSegments),
			defer: (run) => queue.push(run),
		},
	);
	trim(process.pid);
	assert.equal(queue.length, 1, "一轮换页已在排队");
	trim.cancel();
	assert.doesNotThrow(() => drain(queue));
	assert.deepEqual(calls.madvise, [], "取消后旧回调不得再换页");
	// 下一次空闲（冷却已过）仍能重新计划并完整执行一轮。
	trim(process.pid);
	assert.equal(queue.length, 1);
	drain(queue);
	assert.equal(calls.madvise.length, 24);
});

test("分块之间重新确认空闲：用户恢复交互后剩余分块停止", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	let idle = true;
	const queue = [];
	const { calls, trim } = linuxTrim(
		{},
		{
			readText: (path) => (path === "/proc/swaps" ? SWAPS_WITH_SPACE : sixBigSegments),
			defer: (run) => queue.push(run),
			shouldPageOut: () => idle,
		},
	);
	trim(process.pid);
	for (let index = 0; index < 3; index += 1) {
		assert.equal(queue.length, 1);
		queue.shift()();
	}
	assert.deepEqual(
		calls.madvise.map(([start]) => start),
		[0x1000_0000n, 0x1080_0000n, 0x1100_0000n],
	);
	idle = false;
	drain(queue);
	assert.equal(calls.madvise.length, 3, "第 4 个分块在 madvise 前被拦下");
	assert.deepEqual(queue, [], "停止后不再排后续分块");
	// 已停止的旧轮不会自动续跑，只在下一次 trim 时从头重新计划。
	idle = true;
	assert.deepEqual(queue, []);
	trim(process.pid);
	assert.equal(queue.length, 1);
	drain(queue);
	assert.equal(calls.madvise.length, 27);
});

test("换页过程中空闲判定抛错：按停止处理且不冒泡", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const queue = [];
	let probes = 0;
	const { calls, trim } = linuxTrim(
		{},
		{
			readText: (path) => (path === "/proc/swaps" ? SWAPS_WITH_SPACE : sixBigSegments),
			defer: (run) => queue.push(run),
			shouldPageOut: () => {
				probes += 1;
				if (probes > 2) throw new Error("idle probe failed");
				return true;
			},
		},
	);
	trim(process.pid);
	assert.doesNotThrow(() => drain(queue));
	assert.equal(calls.madvise.length, 1);
});

test("调用时已不空闲：只做 malloc_trim，不读 /proc、不排队", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const reads = [];
	const queue = [];
	const { calls, trim } = linuxTrim(
		{},
		{
			readText: (path) => {
				reads.push(path);
				return sixBigSegments;
			},
			defer: (run) => queue.push(run),
			shouldPageOut: () => false,
		},
	);
	trim(process.pid);
	assert.equal(calls.trim, 1);
	assert.deepEqual(reads, []);
	assert.deepEqual(queue, []);
});

test("没有可换出的段不算失败：不告警、不关闭换页", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const warn = t.mock.method(console, "warn", () => {});
	const queue = [];
	let maps = REAL_STACK_LINE;
	const { calls, trim } = linuxTrim(
		{},
		{
			readText: (path) => (path === "/proc/swaps" ? SWAPS_WITH_SPACE : maps),
			defer: (run) => queue.push(run),
		},
	);
	trim(process.pid);
	assert.deepEqual(queue, []);
	maps = sixBigSegments;
	trim(process.pid);
	assert.equal(queue.length, 1, "空计划不能永久关闭换页");
	assert.equal(warn.mock.callCount(), 0);
	drain(queue);
	assert.ok(calls.madvise.length > 0);
});

test("旧内核不认识 advice：告警一次后停用换页，malloc_trim 仍然可用", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const warn = t.mock.method(console, "warn", () => {});
	const reads = [];
	const queue = [];
	const { calls, trim } = linuxTrim(
		{ advise: () => -1 },
		{
			readText: (path) => (reads.push(path), path === "/proc/swaps" ? SWAPS_WITH_SPACE : sixBigSegments),
			defer: (run) => queue.push(run),
		},
	);
	trim(process.pid);
	drain(queue);
	const attempts = calls.madvise.length;
	assert.ok(attempts > 0);
	assert.equal(warn.mock.callCount(), 1);
	assert.equal(calls.trim, 1);
	// 之后不再读 /proc、不再尝试 madvise，但分配器回收继续。
	trim(process.pid);
	assert.equal(calls.trim, 2);
	assert.equal(calls.madvise.length, attempts);
	assert.equal(reads.length, 2);
});

test("原生调用在异步分块里抛错：不冒泡、停用换页且保留 malloc_trim", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const warn = t.mock.method(console, "warn", () => {});
	const queue = [];
	let attempts = 0;
	const { calls, trim } = linuxTrim(
		{
			advise: () => {
				attempts += 1;
				throw new Error("ABI mismatch");
			},
		},
		{ readText: (path) => (path === "/proc/swaps" ? SWAPS_WITH_SPACE : sixBigSegments), defer: (run) => queue.push(run) },
	);
	trim(process.pid);
	assert.doesNotThrow(() => drain(queue));
	assert.equal(attempts, 1);
	assert.equal(warn.mock.callCount(), 1);
	trim(process.pid);
	assert.equal(attempts, 1, "停用后不再尝试");
	assert.equal(calls.trim, 2);
});

test("Linux 不处理别的进程：malloc_trim 也只作用于本进程", (t) => {
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const reads = [];
	const queue = [];
	const { calls, trim } = linuxTrim({}, { readText: (path) => (reads.push(path), ""), defer: (run) => queue.push(run) });
	trim(process.pid + 1);
	assert.equal(calls.trim, 0);
	assert.deepEqual(reads, []);
	assert.deepEqual(queue, []);
});

test("macOS 只归还本进程分配器，软件渲染开关不改变行为", (t) => {
	const previous = process.env.PIDECK_SOFTWARE_RENDERING;
	t.after(() => {
		if (previous === undefined) delete process.env.PIDECK_SOFTWARE_RENDERING;
		else process.env.PIDECK_SOFTWARE_RENDERING = previous;
	});
	const reads = [];
	for (const flag of ["1", undefined]) {
		if (flag === undefined) delete process.env.PIDECK_SOFTWARE_RENDERING;
		else process.env.PIDECK_SOFTWARE_RENDERING = flag;
		const calls = [];
		const load = (path) => {
			assert.equal(path, "/usr/lib/libSystem.dylib");
			return {
				func(signature) {
					assert.equal(signature, "size_t malloc_zone_pressure_relief(void *zone, size_t goal)");
					return (zone, goal) => {
						calls.push([zone, goal]);
						return 0;
					};
				},
			};
		};
		const trim = localAllocatorTrim("darwin", load, {
			readText: (path) => {
				reads.push(path);
				return "";
			},
		});
		trim(process.pid + 1);
		assert.deepEqual(calls, []);
		trim(process.pid);
		assert.deepEqual(calls, [[null, 0]]);
	}
	assert.deepEqual(reads, [], "macOS 分支不读 /proc");
});

test("不支持的系统直接抛错，不静默降级", () => {
	assert.throws(
		() =>
			localAllocatorTrim("aix", () => {
				throw new Error("should not load");
			}),
		/Unsupported allocator/,
	);
});

function tick(t, times = 1) {
	for (let index = 0; index < times; index += 1) t.mock.timers.tick(30_000);
}

test("后台回收：连续空闲、去重、冷却与退出", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	const trimLog = [];
	const stop = startBackgroundTrim(
		() => true,
		() => [process.pid, 12, 12, 13],
		() => (pid) => trimLog.push(pid),
	);
	tick(t, 5);
	assert.deepEqual(trimLog, [process.pid, 12, 13]);
	tick(t, 30);
	assert.deepEqual(trimLog, [process.pid, 12, 13, process.pid, 12, 13]);
	tick(t, 8640);
	// 累计 8675 个 tick = 260250s：首次在 150s，之后每 900s 一次，最后一次正好落在 260250s，共 290 次。
	assert.equal(trimLog.length, 3 * 290);
	for (let index = 0; index < 290; index += 1) {
		assert.deepEqual(trimLog.slice(3 * index, 3 * index + 3), [process.pid, 12, 13]);
	}
	stop();
	tick(t, 4);
	assert.equal(trimLog.length, 3 * 290);
});

test("后台回收：用户恢复交互后在下一个分块前停手", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	let idle = false;
	const queue = [];
	const { load, calls } = fakeLibc({});
	const stop = startBackgroundTrim(
		() => idle,
		() => [process.pid],
		(gate) =>
			localAllocatorTrim("linux", load, {
				readText: (path) => (path === "/proc/swaps" ? SWAPS_WITH_SPACE : sixBigSegments),
				defer: (run) => queue.push(run),
				shouldPageOut: gate,
			}),
	);
	tick(t, 4);
	idle = true;
	tick(t, 5);
	assert.equal(queue.length, 1, "连续空闲 2 分钟后开始一轮换页");
	queue.shift()();
	queue.shift()();
	assert.equal(calls.madvise.length, 2);
	assert.equal(queue.length, 1, "还有后续分块在排队");
	idle = false;
	tick(t, 1);
	drain(queue);
	assert.equal(calls.madvise.length, 2, "取消后排队分块不得再换页");
	tick(t, 10);
	drain(queue);
	assert.equal(calls.madvise.length, 2);
	stop();
});

test("后台回收 stop 后，已排队的换页分块不再执行", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	withEnv(t, "PIDECK_SOFTWARE_RENDERING", "1");
	const queue = [];
	const { load, calls } = fakeLibc({});
	const stop = startBackgroundTrim(
		() => true,
		() => [process.pid],
		(gate) =>
			localAllocatorTrim("linux", load, {
				readText: (path) => (path === "/proc/swaps" ? SWAPS_WITH_SPACE : sixBigSegments),
				defer: (run) => queue.push(run),
				shouldPageOut: gate,
			}),
	);
	tick(t, 5);
	assert.equal(queue.length, 1);
	stop();
	drain(queue);
	assert.deepEqual(calls.madvise, [], "stop 必须让已排队的分块失效");
});

test("后台回收在回到活动状态和 stop 时都调用回收实现的 cancel", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	let idle = true;
	const cancels = [];
	const stop = startBackgroundTrim(
		() => idle,
		() => [process.pid],
		() => {
			const trim = () => {};
			trim.cancel = () => cancels.push(1);
			return trim;
		},
	);
	tick(t, 5);
	assert.deepEqual(cancels, []);
	idle = false;
	tick(t, 1);
	assert.equal(cancels.length, 1, "回到活动状态必须取消在途分块");
	stop();
	assert.equal(cancels.length, 2, "stop 也要取消");
});

test("原生组件加载失败：告警一次并停用，不反复重试", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	const warn = t.mock.method(console, "warn", () => {});
	const attempts = { load: 0 };
	const stop = startBackgroundTrim(
		() => true,
		() => [process.pid],
		() => {
			attempts.load += 1;
			throw new Error("koffi unavailable");
		},
	);
	tick(t, 70);
	assert.equal(attempts.load, 1);
	assert.equal(warn.mock.callCount(), 1);
	stop();
});

test("回到活动状态会重置连续空闲计时", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	let idle = true;
	const trimLog = [];
	const stop = startBackgroundTrim(
		() => idle,
		() => [process.pid],
		() => (pid) => trimLog.push(pid),
	);
	tick(t, 4);
	assert.deepEqual(trimLog, []);
	// 第 4 个 tick 后进入活动状态：此前的空闲时长不计入连续空闲。
	idle = false;
	tick(t, 1);
	idle = true;
	tick(t, 5);
	assert.equal(trimLog.length, 1, "重新累计满 2 分钟才回收");
	tick(t, 30);
	assert.equal(trimLog.length, 2);
	stop();
});

test("空闲判定抛错不终止计时器，恢复后照常回收", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	const warn = t.mock.method(console, "warn", () => {});
	let broken = true;
	const trimLog = [];
	const stop = startBackgroundTrim(
		() => {
			if (broken) throw new Error("idle probe failed");
			return true;
		},
		() => [process.pid],
		() => (pid) => trimLog.push(pid),
	);
	tick(t, 5);
	assert.deepEqual(trimLog, []);
	assert.equal(warn.mock.callCount(), 1);
	broken = false;
	tick(t, 5);
	assert.deepEqual(trimLog, [process.pid]);
	tick(t, 30);
	assert.equal(trimLog.length, 2);
	stop();
});

test("进程枚举失败只跳过该轮，30 秒后重试而不消耗冷却", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	const warn = t.mock.method(console, "warn", () => {});
	let broken = true;
	const trimLog = [];
	const stop = startBackgroundTrim(
		() => true,
		() => {
			if (broken) throw new Error("app metrics unavailable");
			return [process.pid];
		},
		() => (pid) => trimLog.push(pid),
	);
	tick(t, 5);
	assert.deepEqual(trimLog, []);
	broken = false;
	tick(t, 1);
	assert.deepEqual(trimLog, [process.pid]);
	assert.equal(warn.mock.callCount(), 1);
	stop();
});

test("没有可回收进程时不算一次回收，不消耗 15 分钟冷却", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	let pids = [];
	const trimLog = [];
	const stop = startBackgroundTrim(
		() => true,
		() => pids,
		() => (pid) => trimLog.push(pid),
	);
	tick(t, 5);
	assert.deepEqual(trimLog, []);
	pids = [process.pid];
	tick(t, 1);
	assert.deepEqual(trimLog, [process.pid]);
	stop();
});

test("单个进程回收失败不影响其它进程和下一轮", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval"] });
	const warn = t.mock.method(console, "warn", () => {});
	const trimLog = [];
	const stop = startBackgroundTrim(
		() => true,
		() => [11, 12],
		() => (pid) => {
			if (pid === 11) throw new Error("EPERM");
			trimLog.push(pid);
		},
	);
	tick(t, 5);
	assert.deepEqual(trimLog, [12]);
	assert.equal(warn.mock.callCount(), 1);
	tick(t, 30);
	assert.deepEqual(trimLog, [12, 12]);
	stop();
});
