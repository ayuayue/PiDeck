import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// Linux MADV_PAGEOUT（内核 5.4+）：提示内核把私有匿名页换出到 swap，页内容保留、访问时缺页载回。
//
// 这是**显式可选**的低内存模式：只有 PIDECK_SOFTWARE_RENDERING=1 且 /proc/swaps 里存在可用 swap
// 才会换页。默认路径不受影响——Windows 只回收本应用进程工作集，macOS 只归还本进程分配器空闲页，
// 两者都不读 /proc、不调用 madvise，也不看这个开关。
const MADV_PAGEOUT = 21;
const PAGE_OUT_BUDGET = 192 * 1024 * 1024;
// 小于 64 KiB 的段不值一次 syscall；超过 32 MiB 的段通常是 V8/分配器的大保留区，
// 整段提示会把仍活跃的区域一起推到 swap，收益低而恢复成本高。
const MIN_PAGE_OUT_SEGMENT = 64 * 1024;
const MAX_PAGE_OUT_SEGMENT = 32 * 1024 * 1024;
// 单次 madvise 上限：内核回收与写回是同步的，切成 8 MiB 逐块让出事件循环，
// 避免一次 192 MiB 的提示把主进程卡住。
const PAGE_OUT_CHUNK = 8 * 1024 * 1024;

export type PageOutRange = { start: bigint; length: number };

/**
 * 换页提示回调：返回 0 表示内核接受了本次建议，返回非 0 表示建议被拒绝
 * （EAGAIN/ENOMEM/EBUSY，或旧内核不认识该 advice）。实现方不需要暴露 errno。
 *
 * 返回 0 只是 madvise 调用成功，不代表这些页已经被真正换出：内核可能因页面刚被访问、
 * swap 空间不足或自身策略而暂时不回收，也不会回报实际换出了多少字节。
 */
export type PageOutAdvisor = (start: bigint, length: number, advice: number) => number;

/** 依赖注入点：供单测替换 /proc 读取与事件循环让出，生产默认即真实实现。 */
export type LocalTrimIo = {
	readText?: (path: string) => string;
	defer?: (run: () => void) => void;
	/**
	 * 每个换页分块执行前重新询问是否仍需要换页：用户恢复交互后返回 false，
	 * 本轮剩余分块立即放弃，不再继续 madvise。缺省视为一直需要，抛错按 false 处理。
	 */
	shouldPageOut?: () => boolean;
};

/** 进程级回收函数；cancel 只对含异步分块的实现存在（Linux 换页）。 */
export type ProcessTrim = {
	(pid: number): void;
	/** 取消尚未执行的分块换页：已排队的回调返回后不会再发出 madvise。 */
	cancel?(): void;
};

/**
 * 解析 /proc/swaps：跳过表头，只把还有空闲空间的条目（Size(KiB) > Used(KiB)）当作可用 swap。
 * Size/Used 从行尾往前数，这样 swap 文件名里带空格也不会错位；表头里这两列解析成 NaN，
 * 因此无 swap、size 为 0 的残留条目和已经写满的 swap 都返回 false。
 * /proc/swaps、/proc/self/maps 都是本进程可读的只读文件，判断 swap 不需要额外权限。
 */
export function hasActiveSwap(swaps: string): boolean {
	for (const line of swaps.split("\n")) {
		const columns = line.trim().split(/\s+/);
		if (columns.length < 5) continue;
		const size = Number(columns[columns.length - 3]);
		const used = Number(columns[columns.length - 2]);
		if (size > used) return true;
	}
	return false;
}

/**
 * 从 /proc/self/maps 里挑选可安全提示换出的段：私有匿名可写（`rw-p`，offset 0，dev/inode 为空），
 * 允许内核给 brk 堆打的 `[heap]` 名字。`[stack]`、`[vvar]` 等命名映射、共享（`rw-s`）、
 * 文件映射、只读/可执行映射和带偏移的映射一律不碰。
 *
 * 预算按“计划提示的字节数”计，不含因失败被跳过的段尾。
 */
export function pageOutRanges(maps: string, budget = PAGE_OUT_BUDGET): PageOutRange[] {
	const ranges: PageOutRange[] = [];
	let remaining = budget;
	for (const line of maps.split("\n")) {
		if (remaining < MIN_PAGE_OUT_SEGMENT) break;
		// /proc/<pid>/maps 的路径列会被 pad 到固定列宽：匿名段行尾带一个空格，
		// [heap] 行是若干空格 + 名字。只认私有匿名可写段。
		const match = /^([\da-f]+)-([\da-f]+) rw-p 0+ 00:00 0(?: +\[heap\])?\s*$/.exec(line);
		if (!match) continue;
		const start = BigInt("0x" + match[1]);
		const size = Number(BigInt("0x" + match[2]) - start);
		if (size < MIN_PAGE_OUT_SEGMENT || size > MAX_PAGE_OUT_SEGMENT) continue;
		const length = Math.min(size, remaining);
		remaining -= length;
		ranges.push({ start, length });
	}
	return ranges;
}

export type PageOutPass = {
	/** 处理一个 chunk；返回 true 表示还有后续工作（调用方应先让出事件循环）。 */
	step(): boolean;
	/**
	 * 已获得内核接受的提示字节数：只统计 madvise 返回 0 的分块，不证明这些页真的被换出。
	 * 整轮为 0 只说明每个分块的 madvise 都返回了非 0（通常是旧内核不支持该 advice），
	 * 不能据此推断内核没有回收任何页。
	 */
	advisedBytes(): number;
};

/**
 * 分块执行一轮换页提示。每步最多一次成功的 madvise，失败段直接跳过——
 * 旧内核（没有 MADV_PAGEOUT）或个别段被锁住时不会中断整轮，也不会影响其他段和预算。
 */
export function pageOutPass(ranges: PageOutRange[], advise: PageOutAdvisor, chunk = PAGE_OUT_CHUNK): PageOutPass {
	let index = 0;
	let offset = 0;
	let advised = 0;
	return {
		step() {
			while (index < ranges.length) {
				const range = ranges[index];
				const length = Math.min(chunk, range.length - offset);
				if (advise(range.start + BigInt(offset), length, MADV_PAGEOUT) !== 0) {
					// 该段当前收不回来：换下一段，仍在同一个 tick 里（失败很快）。
					index += 1;
					offset = 0;
					continue;
				}
				advised += length;
				offset += length;
				if (offset >= range.length) {
					index += 1;
					offset = 0;
				}
				// 成功一次就交还事件循环，把内核回收的同步开销切碎。
				return index < ranges.length;
			}
			return false;
		},
		advisedBytes() {
			return advised;
		},
	};
}

function readProc(path: string, readText: (path: string) => string): string | undefined {
	try {
		return readText(path);
	} catch {
		// 受限环境（无 /proc、seccomp、容器）里退回系统原有回收策略，不抛给定时器。
		return undefined;
	}
}

/**
 * Unix 分配器只能归还调用进程中已空闲的页，不对其他进程发送信号或操作地址空间。
 * Linux 在显式软件渲染模式下还会把本进程私有匿名页提示换出；其余情况只做 malloc_trim。
 * “提示换出”只是建议，madvise 返回 0 不保证页面真的离开内存，也不代表实际换出了多少字节。
 */
export function localAllocatorTrim(platform: NodeJS.Platform, load: typeof import("koffi").load, io: LocalTrimIo = {}) {
	const readText = io.readText ?? ((path: string) => readFileSync(path, "utf8"));
	if (platform === "linux") {
		const libc = load("libc.so.6");
		const trim = libc.func("int malloc_trim(size_t pad)");
		const defer = io.defer ?? ((run: () => void) => void setImmediate(run));
		// 换页闸门：分块之间重新确认空闲，用户一恢复交互就停止本轮，避免把待会儿要用的页换出去。
		const shouldPageOut = io.shouldPageOut;
		const wanted = () => {
			if (!shouldPageOut) return true;
			try {
				return shouldPageOut();
			} catch {
				// 判定失败按“用户已回来”处理：宁可少回收，也不要把马上要用的页换出去。
				return false;
			}
		};
		let advise: PageOutAdvisor | undefined;
		let pass: PageOutPass | undefined;
		// 整轮没有任何分块被内核接受后不再尝试换页（通常是旧内核不认识该 advice），
		// malloc_trim 保持可用；这里只能依据返回值判断“建议被拒绝”，不能推断实际回收量。
		let pageOutDisabled = false;

		const startPageOut = () => {
			if (!wanted()) return;
			const swaps = readProc("/proc/swaps", readText);
			if (!swaps || !hasActiveSwap(swaps)) return;
			const maps = readProc("/proc/self/maps", readText);
			if (!maps) return;
			const ranges = pageOutRanges(maps);
			if (!ranges.length) return;
			if (!advise) {
				const madvise = libc.func("int madvise(uintptr_t addr, size_t len, int advice)");
				advise = (start, length, adviceCode) => madvise(start, length, adviceCode);
			}
			const current = pageOutPass(ranges, advise);
			pass = current;
			const run = () => {
				if (pass !== current) return;
				// 让出事件循环后重新确认：用户一恢复交互，本轮剩余分块立即停手，
				// 下一次空闲再从头计划；已排队但未执行的回调也会在这里直接返回。
				if (!wanted()) {
					pass = undefined;
					return;
				}
				let more: boolean;
				try {
					more = current.step();
				} catch (error) {
					// run 跑在 setImmediate 里，再往上没人接：原生调用失败必须在这里收口，
					// 否则一次异常就能崩掉主进程。停用换页，malloc_trim 保持可用。
					pass = undefined;
					pageOutDisabled = true;
					console.warn("[memory] madvise(MADV_PAGEOUT) 调用失败，停止换页", error);
					return;
				}
				if (more) {
					defer(run);
					return;
				}
				pass = undefined;
				if (current.advisedBytes() === 0) {
					pageOutDisabled = true;
					console.warn("[memory] 本轮 madvise(MADV_PAGEOUT) 全部被拒绝（可能不支持该 advice），停止换页，保留系统原有回收策略");
					return;
				}
			};
			defer(run);
		};

		const trimProcess: ProcessTrim = (pid: number) => {
			if (pid !== process.pid) return;
			trim(0);
			if (pageOutDisabled || pass || process.env.PIDECK_SOFTWARE_RENDERING !== "1") return;
			startPageOut();
		};
		trimProcess.cancel = () => {
			// 丢弃本轮：已排队的回调看到 pass !== current 会在调用 madvise 前返回。
			// setImmediate 的回调没有标准的撤销方式，因此用代际判断而不是清队列。
			pass = undefined;
		};
		return trimProcess;
	}
	if (platform === "darwin") {
		const relief = load("/usr/lib/libSystem.dylib").func("size_t malloc_zone_pressure_relief(void *zone, size_t goal)");
		return (pid: number) => {
			if (pid === process.pid) relief(null, 0);
		};
	}
	throw new Error("Unsupported allocator");
}

/** Windows 只归还可分页的驻留页，不减少提交量；恢复时有缺页成本。不对其它平台生效。 */
export function windowsWorkingSetTrim(load: typeof import("koffi").load) {
	const kernel = load("kernel32.dll");
	const open = kernel.func("void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)");
	const trim = kernel.func("int __stdcall K32EmptyWorkingSet(void *process)");
	const close = kernel.func("int __stdcall CloseHandle(void *handle)");
	return (pid: number) => {
		// PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA
		const handle = open(0x1100, 0, pid);
		if (!handle) return;
		try {
			trim(handle);
		} finally {
			close(handle);
		}
	};
}

function loadTrim(shouldPageOut?: () => boolean) {
	const koffi = createRequire(__filename)("koffi") as typeof import("koffi");
	if (process.platform !== "win32") return localAllocatorTrim(process.platform, koffi.load, { shouldPageOut });
	return windowsWorkingSetTrim(koffi.load);
}

/**
 * 空闲后台回收：连续空闲 2 分钟起，每 15 分钟最多跑一次；一旦回到活动状态就重新计空闲时长。
 *
 * 失败处理：原生组件加载失败只告警一次并停用（避免每轮重试）；单轮内的空闲判定、
 * 进程枚举或单个进程失败都只跳过该轮/该进程，计时器继续活着，下次空闲仍会回收。
 * 一旦回到活动状态或调用返回的 stop，除了重置空闲计时，还会取消已排队的换页分块。
 */
export function startBackgroundTrim(isIdle: () => boolean, getPids: () => number[], load = loadTrim) {
	let trim: ProcessTrim | undefined;
	let since: number | undefined;
	let lastTrim = -Infinity;
	let warned = false;
	const warnOnce = (error: unknown) => {
		if (warned) return;
		warned = true;
		console.warn("[memory] Background trim skipped", error);
	};
	const timer = setInterval(() => {
		try {
			let idle: boolean;
			try {
				idle = isIdle();
			} catch (error) {
				// 空闲判定失败按“非空闲”处理：下一轮重新判断，同时停掉在途换页。
				since = undefined;
				trim?.cancel?.();
				warnOnce(error);
				return;
			}
			if (!idle) {
				since = undefined;
				// 用户回到前台：已排队的换页分块不再执行，下一次空闲重新计划。
				trim?.cancel?.();
				return;
			}
			const now = Date.now();
			since ??= now;
			if (now - since < 120_000 || now - lastTrim < 900_000) return;
			// 先拿进程列表再消耗冷却：枚举失败时下一轮重试，而不是白白错过 15 分钟。
			const pids = [...new Set(getPids())].filter((pid) => Number.isInteger(pid) && pid > 0);
			if (!pids.length) return;
			if (!trim) {
				try {
					// 把同一个 isIdle 交给回收实现当作换页闸门，分块之间重新确认。
					trim = load(isIdle);
				} catch (error) {
					clearInterval(timer);
					console.warn("[memory] Background trim unavailable", error);
					return;
				}
			}
			lastTrim = now;
			for (const pid of pids) {
				try {
					trim(pid);
				} catch (error) {
					// 单个进程失败（已退出、权限不足）不影响其他进程和后续轮次。
					warnOnce(error);
				}
			}
		} catch (error) {
			warnOnce(error);
		}
	}, 30_000);
	timer.unref?.();
	return () => {
		clearInterval(timer);
		// 退出/卸载时丢弃已排队的换页分块，避免进程退出过程中继续 madvise。
		trim?.cancel?.();
		trim = undefined;
	};
}
