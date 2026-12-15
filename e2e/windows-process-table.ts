/**
 * Windows 原生进程表 + 目标进程内存采样（Toolhelp32 + psapi），替代高频 PowerShell/CIM。
 *
 * 为什么要这个文件：memory-process-tree-benchmark 每次采样都跑一次
 * `Get-CimInstance Win32_Process`。CIM 每次启动都要拉 CLR，长测里既慢又不稳（72h soak
 * 曾因 CLR HRESULT 0x80004005 在 62.8 分钟整轮终止）。这里用 kernel32!Toolhelp32 的
 * 进程快照一次拿全表 pid/ppid/name，再只对本 Electron 子树 pid（以及调用方显式给出的
 * app.getAppMetrics pid）调用 psapi!GetProcessMemoryInfo。
 *
 * 口径与限制（必须写进报告，不能让读者误以为与 PowerShell 版本等价）：
 * - Toolhelp 快照没有命令行。所以 PowerShell 版本的 marker 兜底（父链断裂后按临时
 *   project / userData 路径附加孤儿）在原生路径上不存在：orphanCoverage 固定为
 *   "not-covered"，metadata 会明确写出来，调用方不得把它当作「没有孤儿」。
 * - 只读目标 pid 的内存：全表只取 pid/ppid/name，不碰无关进程的内存，也不读取任何
 *   命令行；Chromium 进程若因父链异常漏掉，由调用方用 app.getAppMetrics 的 pid 作
 *   extraPids 补充，并会被记录为 attached 依据 "app-metric"。
 * - 主进程不在快照中 → 抛 ROOT_NOT_FOUND；本树/补充 pid 打不开或读内存失败 → 抛
 *   TREE_MEMORY_INACCESSIBLE；主进程在快照后退出 → 抛 ROOT_EXITED_DURING_SAMPLE。
 *   都交给调用方决定是否有限重试，绝不以 0 计入。子进程在快照后正常退出（OpenProcess
 *   返回 ERROR_INVALID_PARAMETER）是真实退出：从样本里排除并单独计数，不按 0 计。
 * - 所有句柄（快照、OpenProcess）都在 finally 中 CloseHandle；关闭失败直接报错。
 * - 时间戳：snapshotAt 是 CreateToolhelp32Snapshot 返回的瞬间，此后才逐个读内存，
 *   readFinishedAt / durationMs 让报告能看出样本不是同一瞬间的原子快照。
 * - Linux/macOS 的 PSS/RSS 口径完全不经过这个文件。
 *
 * koffi 是原生模块：按项目铁律不在顶层静态 import，首次采样时才 createRequire。
 * 这里没有 PowerShell 回退——加载失败就明确失败，避免长测悄悄退回到高频 CIM。
 *
 * e2e/*.ts 不进 npm run typecheck；纯函数与注入式 reader 由
 * tests/windowsProcessTable.test.mjs 直接断言（loadTsCommonJs）。
 */

import { createRequire } from "node:module";

export const TH32CS_SNAPPROCESS = 0x00000002;
export const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

const ERROR_ACCESS_DENIED = 5;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_NO_MORE_FILES = 18;
/** 防御性上限：正常桌面 Windows 的进程数远小于此；超过说明枚举失控。 */
const MAX_PROCESS_ROWS = 1_000_000;

export type WindowsProcessRow = {
	pid: number;
	parentPid: number;
	name: string;
};

export type WindowsProcessSnapshot = {
	/** 全表：只有 pid / ppid / name，没有命令行，也没有内存值。 */
	rows: WindowsProcessRow[];
	/** CreateToolhelp32Snapshot 返回时的 epoch ms；内存读取发生在这个瞬间之后。 */
	capturedAtMs: number;
};

export type WindowsMemoryReadResult =
	| {
			pid: number;
			status: "ok";
			workingSetBytes: number;
			privateBytes: number;
			peakWorkingSetBytes: number;
	  }
	| {
			/** 快照之后进程已退出（OpenProcess 报 ERROR_INVALID_PARAMETER），不是 0 值。 */
			pid: number;
			status: "exited";
			win32Error: number;
	  }
	| {
			/** 进程仍可能存在但读不到（权限/保护/句柄错误）；调用方必须失败或重试。 */
			pid: number;
			status: "failed";
			win32Error: number;
	  };

export type WindowsNativeReader = {
	/** 供报告标注实际使用的原生实现。 */
	kind: string;
	readSnapshot: () => WindowsProcessSnapshot;
	/** 只应传入目标 pid；实现必须逐个开句柄、读值、关句柄。 */
	readMemory: (pids: readonly number[]) => WindowsMemoryReadResult[];
};

export type WindowsAttachBasis = "parent" | "app-metric";

export type WindowsNativeSamplingMetadata = {
	mode: string;
	/** Toolhelp 快照瞬间（ISO）；不是读内存完成的瞬间。 */
	snapshotAt: string;
	snapshotAtMs: number;
	readFinishedAt: string;
	/** 快照 + 目标内存读取的总耗时；样本跨越这段时间。 */
	durationMs: number;
	tableProcessCount: number;
	treePidCount: number;
	targetPidCount: number;
	/** 父树之外、由调用方（app.getAppMetrics）补充并成功读到的 pid。 */
	appMetricRequestedPids: number[];
	appMetricSupplementPids: number[];
	appMetricPidsMissingFromSnapshot: number[];
	memoryReadCount: number;
	/** 快照里在树上、读内存前已正常退出的 pid；它们不计入 0，也不计入合计。 */
	exitedDuringSample: number[];
	commandLineCoverage: "unavailable";
	orphanCoverage: "not-covered";
	/** 人读的覆盖限制说明，报告直接引用，避免孤儿覆盖静默消失。 */
	note: string;
};

export type WindowsProcessTreeSample = {
	snapshotAt: string;
	/** 全表 pid/ppid/name；内存只在 memory map 中，避免把未读的进程当成 0 字节。 */
	rows: WindowsProcessRow[];
	attached: Map<number, WindowsAttachBasis>;
	memory: Map<number, Extract<WindowsMemoryReadResult, { status: "ok" }>>;
	metadata: WindowsNativeSamplingMetadata;
};

export type WindowsProcessTableErrorCode = "UNSUPPORTED_PLATFORM" | "NATIVE_MODULE_UNAVAILABLE" | "SNAPSHOT_FAILED" | "SNAPSHOT_EMPTY" | "ENUMERATION_FAILED" | "HANDLE_CLOSE_FAILED" | "INVALID_ROOT_PID" | "ROOT_NOT_FOUND" | "ROOT_EXITED_DURING_SAMPLE" | "TREE_MEMORY_INACCESSIBLE" | "MEMORY_RESULT_INCOMPLETE";

export class WindowsProcessTableError extends Error {
	readonly code: WindowsProcessTableErrorCode;
	readonly win32Error: number | null;
	readonly pid: number | null;

	constructor(code: WindowsProcessTableErrorCode, message: string, details: { win32Error?: number; pid?: number } = {}) {
		const suffix = details.win32Error === undefined ? "" : `（Win32 ${details.win32Error}）`;
		super(`${message}${suffix}`);
		this.name = "WindowsProcessTableError";
		this.code = code;
		this.win32Error = details.win32Error ?? null;
		this.pid = details.pid ?? null;
	}
}

/** 快照失败 / 主进程不在表里 / 本树 pid 不可访问都属于「必须失败或重试」，不能当成 0。 */
export function isWindowsProcessTableRetryable(error: unknown): boolean {
	if (!(error instanceof WindowsProcessTableError)) return false;
	return error.code === "SNAPSHOT_FAILED" || error.code === "ENUMERATION_FAILED" || error.code === "ROOT_NOT_FOUND" || error.code === "ROOT_EXITED_DURING_SAMPLE" || error.code === "TREE_MEMORY_INACCESSIBLE";
}

export const WINDOWS_ORPHAN_COVERAGE_NOTE = "原生 Toolhelp 快照不携带命令行，无法按 project/userData marker 兜底父链断裂的孤儿进程；本样本只覆盖 Electron main 的父链子树，以及 app.getAppMetrics 补充并标注为 app-metric 的 pid。孤儿不计入，不能解读为「不存在孤儿」。";

/**
 * koffi 对 `_Inout_`/`_Out_` 结构指针的做法：传入只带 dwSize/cb 的 JS 对象，koffi 按结构定义
 * 编码后解码回填同名字段。类型上把这些回填字段标为必有，工厂处用断言说明「初始只给大小」。
 */
type WindowsProcessEntryFields = {
	dwSize: number;
	cntUsage: number;
	th32ProcessID: number;
	th32DefaultHeapID: number;
	th32ModuleID: number;
	cntThreads: number;
	th32ParentProcessID: number;
	pcPriClassBase: number;
	dwFlags: number;
	szExeFile: number[];
};

type WindowsMemoryCountersFields = {
	cb: number;
	PageFaultCount: number;
	PeakWorkingSetSize: number;
	WorkingSetSize: number;
	QuotaPeakPagedPoolUsage: number;
	QuotaPagedPoolUsage: number;
	QuotaPeakNonPagedPoolUsage: number;
	QuotaNonPagedPoolUsage: number;
	PagefileUsage: number;
	PeakPagefileUsage: number;
	PrivateUsage: number;
};

type NativeBindings = {
	koffi: any;
	entrySize: number;
	countersSize: number;
	createSnapshot: (flags: number, processId: number) => number;
	process32FirstW: (handle: number, entry: WindowsProcessEntryFields) => boolean;
	process32NextW: (handle: number, entry: WindowsProcessEntryFields) => boolean;
	closeHandle: (handle: number) => boolean;
	getLastError: () => number;
	openProcess: (access: number, inherit: boolean, pid: number) => number;
	getProcessMemoryInfo: (handle: number, counters: WindowsMemoryCountersFields, size: number) => boolean;
	newEntry: () => WindowsProcessEntryFields;
	newCounters: () => WindowsMemoryCountersFields;
};

let cachedReader: WindowsNativeReader | null = null;

function requireKoffi(): any {
	try {
		// createRequire(__filename)：与 src/main/cua/koffiRuntime.ts 同一做法。e2e 由
		// Playwright 以 CJS 转译；loadTsCommonJs 的 vm 里 __filename 也可用。
		return createRequire(__filename)("koffi");
	} catch (error) {
		throw new WindowsProcessTableError("NATIVE_MODULE_UNAVAILABLE", `koffi 原生模块加载失败，Windows 原生进程采样不可用（不做 PowerShell 回退）：${error instanceof Error ? error.message : String(error)}`);
	}
}

function loadBindings(): NativeBindings {
	const koffi = requireKoffi();
	let kernel32: any;
	let psapi: any;
	try {
		kernel32 = koffi.load("kernel32.dll");
		psapi = koffi.load("psapi.dll");
	} catch (error) {
		throw new WindowsProcessTableError("NATIVE_MODULE_UNAVAILABLE", `kernel32/psapi 加载失败：${error instanceof Error ? error.message : String(error)}`);
	}

	const processEntry32w = koffi.struct("PIDECK_MEMORY_PROCESSENTRY32W", {
		dwSize: "uint32",
		cntUsage: "uint32",
		th32ProcessID: "uint32",
		th32DefaultHeapID: "uintptr_t",
		th32ModuleID: "uint32",
		cntThreads: "uint32",
		th32ParentProcessID: "uint32",
		pcPriClassBase: "int32",
		dwFlags: "uint32",
		szExeFile: koffi.array("uint16", 260),
	});
	// PROCESS_MEMORY_COUNTERS_EX：cb 必须是 koffi.sizeof 得到的真实结构大小
	// （x64 = 80 字节），PrivateUsage 才是提交量；不能用 legacy COUNTERS 的 PagefileUsage 冒充。
	const processMemoryCountersEx = koffi.struct("PIDECK_MEMORY_PROCESS_MEMORY_COUNTERS_EX", {
		cb: "uint32",
		PageFaultCount: "uint32",
		PeakWorkingSetSize: "size_t",
		WorkingSetSize: "size_t",
		QuotaPeakPagedPoolUsage: "size_t",
		QuotaPagedPoolUsage: "size_t",
		QuotaPeakNonPagedPoolUsage: "size_t",
		QuotaNonPagedPoolUsage: "size_t",
		PagefileUsage: "size_t",
		PeakPagefileUsage: "size_t",
		PrivateUsage: "size_t",
	});
	const entrySize = koffi.sizeof(processEntry32w);
	const countersSize = koffi.sizeof(processMemoryCountersEx);

	return {
		koffi,
		entrySize,
		countersSize,
		// 句柄用 intptr_t 往返：koffi 返回 number，INVALID_HANDLE_VALUE 是 -1，比较可靠。
		createSnapshot: kernel32.func("intptr_t CreateToolhelp32Snapshot(uint32, uint32)"),
		process32FirstW: kernel32.func("bool Process32FirstW(intptr_t, _Inout_ PIDECK_MEMORY_PROCESSENTRY32W *)"),
		process32NextW: kernel32.func("bool Process32NextW(intptr_t, _Inout_ PIDECK_MEMORY_PROCESSENTRY32W *)"),
		closeHandle: kernel32.func("bool CloseHandle(intptr_t)"),
		getLastError: kernel32.func("uint32 GetLastError()"),
		openProcess: kernel32.func("intptr_t OpenProcess(uint32, bool, uint32)"),
		getProcessMemoryInfo: psapi.func("bool GetProcessMemoryInfo(intptr_t, _Out_ PIDECK_MEMORY_PROCESS_MEMORY_COUNTERS_EX *, uint32)"),
		newEntry: () => ({ dwSize: entrySize }) as WindowsProcessEntryFields,
		newCounters: () => ({ cb: countersSize }) as WindowsMemoryCountersFields,
	};
}

/** WCHAR[260]（koffi 返回类数组对象）→ JS 字符串；遇 NUL 截断。 */
function decodeWideName(codes: ArrayLike<number>): string {
	const units: number[] = [];
	const length = codes.length;
	for (let index = 0; index < length; index += 1) {
		const code = codes[index];
		if (!code) break;
		units.push(code);
	}
	return String.fromCharCode(...units);
}

function createNativeReader(): WindowsNativeReader {
	if (process.platform !== "win32") {
		throw new WindowsProcessTableError("UNSUPPORTED_PLATFORM", `Windows 原生进程采样只在 win32 可用，当前平台 ${process.platform}`);
	}
	const ffi = loadBindings();
	const { koffi } = ffi;

	function closeHandleOrThrow(handle: number, context: string): void {
		if (!ffi.closeHandle(handle)) {
			const win32Error = ffi.getLastError();
			throw new WindowsProcessTableError("HANDLE_CLOSE_FAILED", `${context} 的句柄关闭失败`, { win32Error });
		}
	}

	function readSnapshot(): WindowsProcessSnapshot {
		const capturedAtMs = Date.now();
		const handle = ffi.createSnapshot(TH32CS_SNAPPROCESS, 0);
		if (handle === -1 || handle === 0) {
			throw new WindowsProcessTableError("SNAPSHOT_FAILED", "CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS) 失败", { win32Error: ffi.getLastError() });
		}

		const rows: WindowsProcessRow[] = [];
		let failure: unknown = null;
		try {
			const entry = ffi.newEntry();
			let ok = ffi.process32FirstW(handle, entry);
			if (!ok) {
				const win32Error = ffi.getLastError();
				if (win32Error !== ERROR_NO_MORE_FILES) throw new WindowsProcessTableError("ENUMERATION_FAILED", "Process32FirstW 失败", { win32Error });
			}
			while (ok) {
				rows.push({
					pid: Number(entry.th32ProcessID),
					parentPid: Number(entry.th32ParentProcessID),
					name: decodeWideName(entry.szExeFile),
				});
				if (rows.length > MAX_PROCESS_ROWS) throw new WindowsProcessTableError("ENUMERATION_FAILED", `进程数超过防御上限 ${MAX_PROCESS_ROWS}`);
				ok = ffi.process32NextW(handle, entry);
				if (!ok) {
					const win32Error = ffi.getLastError();
					// 枚举正常结束就是 ERROR_NO_MORE_FILES（18）；别的错误不能被当成「表读完了」。
					if (win32Error !== ERROR_NO_MORE_FILES) throw new WindowsProcessTableError("ENUMERATION_FAILED", "Process32NextW 异常结束", { win32Error });
				}
			}
		} catch (error) {
			failure = error;
		}
		try {
			closeHandleOrThrow(handle, "Toolhelp 快照");
		} catch (error) {
			failure ??= error;
		}
		if (failure) throw failure;
		if (rows.length === 0) throw new WindowsProcessTableError("SNAPSHOT_EMPTY", "Toolhelp 快照为空，拒绝当作 0 进程样本");
		return { rows, capturedAtMs };
	}

	function readOneMemory(pid: number): WindowsMemoryReadResult {
		let handle = 0;
		let outcome: WindowsMemoryReadResult;
		try {
			handle = ffi.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
			if (handle === 0 || handle === -1) {
				const win32Error = ffi.getLastError();
				outcome = win32Error === ERROR_INVALID_PARAMETER ? { pid, status: "exited", win32Error } : { pid, status: "failed", win32Error };
			} else {
				const counters = ffi.newCounters();
				if (!ffi.getProcessMemoryInfo(handle, counters, ffi.countersSize)) {
					outcome = { pid, status: "failed", win32Error: ffi.getLastError() };
				} else {
					outcome = {
						pid,
						status: "ok",
						workingSetBytes: Number(counters.WorkingSetSize),
						privateBytes: Number(counters.PrivateUsage),
						peakWorkingSetBytes: Number(counters.PeakWorkingSetSize),
					};
				}
			}
		} finally {
			if (handle !== 0 && handle !== -1) closeHandleOrThrow(handle, `pid ${pid} 进程`);
		}
		return outcome;
	}

	return {
		kind: "koffi:kernel32!Toolhelp32Snapshot+psapi!GetProcessMemoryInfo",
		readSnapshot,
		readMemory(pids) {
			return pids.map((pid) => readOneMemory(pid));
		},
	};
}

/** 默认原生 reader（懒加载并缓存 koffi 绑定）；非 win32 / koffi 缺失时明确抛错。 */
export function getWindowsNativeReader(): WindowsNativeReader {
	if (!cachedReader) cachedReader = createNativeReader();
	return cachedReader;
}

/**
 * 纯计算：从全表沿 ParentProcessId 向下收集 root 的父链子树（含 root）。
 * root 不在表里 → ROOT_NOT_FOUND；visited 去重，恶意/异常表成环也不会死循环。
 */
export function collectWindowsTreePids(rows: readonly WindowsProcessRow[], rootPid: number): Set<number> {
	if (!Number.isSafeInteger(rootPid) || rootPid <= 0) {
		throw new WindowsProcessTableError("INVALID_ROOT_PID", `Electron main pid 非法：${String(rootPid)}`);
	}
	const known = new Set<number>();
	const children = new Map<number, number[]>();
	for (const row of rows) {
		known.add(row.pid);
		const siblings = children.get(row.parentPid);
		if (siblings) siblings.push(row.pid);
		else children.set(row.parentPid, [row.pid]);
	}
	if (!known.has(rootPid)) {
		throw new WindowsProcessTableError("ROOT_NOT_FOUND", `Electron main pid ${rootPid} 不在 Toolhelp 全表快照中`, { pid: rootPid });
	}
	const tree = new Set<number>();
	const stack = [rootPid];
	while (stack.length > 0) {
		const pid = stack.pop();
		if (pid === undefined || tree.has(pid)) continue;
		tree.add(pid);
		for (const child of children.get(pid) ?? []) {
			if (!tree.has(child)) stack.push(child);
		}
	}
	return tree;
}

export type CollectWindowsProcessTreeOptions = {
	rootPid: number;
	/** app.getAppMetrics 的 pid：只用于补充父树漏掉的 Chromium 进程，必须可解释。 */
	extraPids?: Iterable<number>;
	/** 测试注入；默认 getWindowsNativeReader()。 */
	reader?: WindowsNativeReader;
	/** 测试注入的时钟，用于 durationMs 断言；默认 Date.now。 */
	now?: () => number;
};

/**
 * 采样一个 Electron 子树：先整表 pid/ppid/name，再只给目标 pid 读内存。
 * 任何本树 pid 读不到都抛错（可重试），不会返回 0 字节冒充样本。
 */
export function collectWindowsProcessTree(options: CollectWindowsProcessTreeOptions): WindowsProcessTreeSample {
	const reader = options.reader ?? getWindowsNativeReader();
	const now = options.now ?? (() => Date.now());
	const snapshot = reader.readSnapshot();
	const tree = collectWindowsTreePids(snapshot.rows, options.rootPid);

	const known = new Set(snapshot.rows.map((row) => row.pid));
	const requestedExtras = new Set<number>();
	for (const pid of options.extraPids ?? []) {
		if (Number.isSafeInteger(pid) && pid > 0 && !tree.has(pid)) requestedExtras.add(pid);
	}
	const missingExtras = [...requestedExtras].filter((pid) => !known.has(pid)).sort((a, b) => a - b);
	const presentExtras = [...requestedExtras].filter((pid) => known.has(pid)).sort((a, b) => a - b);

	const targets = [...tree, ...presentExtras].sort((a, b) => a - b);
	const results = reader.readMemory(targets);
	if (results.length !== targets.length) {
		throw new WindowsProcessTableError("MEMORY_RESULT_INCOMPLETE", `内存读取返回 ${results.length} 条，目标 pid 有 ${targets.length} 个`);
	}
	const targetSet = new Set(targets);
	const seen = new Set<number>();
	for (const result of results) {
		if (!targetSet.has(result.pid) || seen.has(result.pid)) {
			throw new WindowsProcessTableError("MEMORY_RESULT_INCOMPLETE", `内存读取返回了非目标或重复 pid ${result.pid}`, { pid: result.pid });
		}
		seen.add(result.pid);
	}
	if (seen.size !== targets.length) {
		throw new WindowsProcessTableError("MEMORY_RESULT_INCOMPLETE", `内存读取缺少 pid：${targets.filter((pid) => !seen.has(pid)).join(", ")}`);
	}

	const memory = new Map<number, Extract<WindowsMemoryReadResult, { status: "ok" }>>();
	const attached = new Map<number, WindowsAttachBasis>();
	const exited: number[] = [];
	for (const result of results) {
		if (result.status === "ok") {
			memory.set(result.pid, result);
			attached.set(result.pid, tree.has(result.pid) ? "parent" : "app-metric");
			continue;
		}
		if (result.status === "exited") {
			if (result.pid === options.rootPid) {
				throw new WindowsProcessTableError("ROOT_EXITED_DURING_SAMPLE", `Electron main pid ${options.rootPid} 在快照后退出，样本无效`, { pid: result.pid, win32Error: result.win32Error });
			}
			exited.push(result.pid);
			continue;
		}
		throw new WindowsProcessTableError("TREE_MEMORY_INACCESSIBLE", `目标 pid ${result.pid} 内存不可访问，拒绝按 0 计`, { pid: result.pid, win32Error: result.win32Error });
	}
	exited.sort((a, b) => a - b);

	const readFinishedAtMs = now();
	const snapshotAtMs = snapshot.capturedAtMs;
	return {
		snapshotAt: new Date(snapshotAtMs).toISOString(),
		rows: snapshot.rows,
		attached,
		memory,
		metadata: {
			mode: reader.kind,
			snapshotAt: new Date(snapshotAtMs).toISOString(),
			snapshotAtMs,
			readFinishedAt: new Date(readFinishedAtMs).toISOString(),
			durationMs: Math.max(0, Math.round(readFinishedAtMs - snapshotAtMs)),
			tableProcessCount: snapshot.rows.length,
			treePidCount: tree.size,
			targetPidCount: targets.length,
			appMetricRequestedPids: [...requestedExtras].sort((a, b) => a - b),
			appMetricSupplementPids: presentExtras.filter((pid) => memory.has(pid)),
			appMetricPidsMissingFromSnapshot: missingExtras,
			memoryReadCount: memory.size,
			exitedDuringSample: exited,
			commandLineCoverage: "unavailable",
			orphanCoverage: "not-covered",
			note: WINDOWS_ORPHAN_COVERAGE_NOTE,
		},
	};
}

/** 供验证脚本 / 调用方使用：只读取本机全表快照，不读任何内存。 */
export function readWindowsProcessSnapshot(): WindowsProcessSnapshot {
	return getWindowsNativeReader().readSnapshot();
}
