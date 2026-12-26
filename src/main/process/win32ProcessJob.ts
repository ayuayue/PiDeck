/**
 * Windows Job Object 进程树绑定（KILL_ON_JOB_CLOSE）。
 *
 * 为什么需要它：Windows 没有进程组级联回收。ACP CLI 在 Windows 常经
 * cmd.exe / npx 垫片启动（cmd → mise shim → cmd → node npx-cli → cmd → node CLI），
 * 只杀根进程会留下孙进程；而 Electron 主进程退出（含被强杀、退出清理超预算）时
 * 来不及执行任何 JS 收尾，fire-and-forget 的 taskkill 也可能尚未跑完。
 *
 * 绑定方式：spawn 后立刻把根进程放进一个 Job，并设置
 * JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE。之后：
 * - 显式停止：terminateProcessJob() 调 TerminateJobObject 一次性清掉整棵已知树；
 * - 根进程自己退出：exit 监听里 releaseProcessJob() 关句柄，KILL_ON_JOB_CLOSE
 *   顺带清掉它遗留的子孙（例如 npx 型 MCP server）；
 * - 主进程直接消失：Windows 关闭本进程持有的全部 Job 句柄，内核同样清掉整棵树。
 *
 * 降级：非 Windows、非 64 位、koffi 原生模块缺失、OpenProcess/Assign 失败
 * （例如进程已先退出）一律返回 false，调用方继续走 taskkill /T /F 兜底。
 * 注意 Assign 发生在 spawn 之后，理论上存在「根进程在绑定前已派生孙进程」的窗口；
 * 这种极端情况下根进程退出后的子孙不在 Job 内，仍由显式 taskkill /T 兜底。
 */
import type { ChildProcess } from "node:child_process";
import { requireKoffi } from "../cua/koffiRuntime";

const KILL_ON_JOB_CLOSE = 0x2000;
/** JOBOBJECT_EXTENDED_LIMIT_INFORMATION（x64/arm64 均为 144 字节，LimitFlags 在偏移 16）。 */
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS = 9;
const EXTENDED_LIMIT_INFORMATION_BYTES = 144;
const LIMIT_FLAGS_OFFSET = 16;
const PROCESS_TERMINATE = 0x0001;
const PROCESS_SET_QUOTA = 0x0100;

type Koffi = ReturnType<typeof requireKoffi>;
type KoffiType = string | ReturnType<Koffi["pointer"]>;

type Win32JobApi = {
	closeHandle(handle: unknown): number;
	createJobObjectW(attributes: unknown, name: string | null): unknown;
	setInformationJobObject(job: unknown, infoClass: number, info: Buffer, length: number): number;
	openProcess(access: number, inheritHandle: number, pid: number): unknown;
	assignProcessToJobObject(job: unknown, processHandle: unknown): number;
	terminateJobObject(job: unknown, exitCode: number): number;
};

let cachedApi: Win32JobApi | null | undefined;
const jobs = new WeakMap<ChildProcess, unknown>();

function isNullPointer(value: unknown): boolean {
	return value === null || value === undefined || value === 0 || value === 0n;
}

function loadApi(): Win32JobApi | null {
	if (cachedApi !== undefined) return cachedApi;
	if (process.platform !== "win32" || (process.arch !== "x64" && process.arch !== "arm64")) {
		cachedApi = null;
		return null;
	}
	try {
		const koffi = requireKoffi();
		const PVOID = koffi.pointer("void");
		const kernel32 = koffi.load("kernel32.dll");
		const bind = (name: string, result: KoffiType, args: KoffiType[]) => kernel32.func("__stdcall", name, result as never, args as never);
		const closeHandle = bind("CloseHandle", "int", [PVOID]);
		const createJobObjectW = bind("CreateJobObjectW", PVOID, [PVOID, "str16"]);
		const setInformationJobObject = bind("SetInformationJobObject", "int", [PVOID, "int", PVOID, "uint32"]);
		const openProcess = bind("OpenProcess", PVOID, ["uint32", "int", "uint32"]);
		const assignProcessToJobObject = bind("AssignProcessToJobObject", "int", [PVOID, PVOID]);
		const terminateJobObject = bind("TerminateJobObject", "int", [PVOID, "uint32"]);
		cachedApi = {
			closeHandle: (handle) => closeHandle(handle) as number,
			createJobObjectW: (attributes, name) => createJobObjectW(attributes, name) as unknown,
			setInformationJobObject: (job, infoClass, info, length) => setInformationJobObject(job, infoClass, info, length) as number,
			openProcess: (access, inheritHandle, pid) => openProcess(access, inheritHandle, pid) as unknown,
			assignProcessToJobObject: (job, processHandle) => assignProcessToJobObject(job, processHandle) as number,
			terminateJobObject: (job, exitCode) => terminateJobObject(job, exitCode) as number,
		};
		return cachedApi;
	} catch {
		cachedApi = null;
		return null;
	}
}

/**
 * 把刚 spawn 的子进程绑定到 kill-on-close Job；成功返回 true。
 * 绑定成功后注册 exit 监听：根退出即关句柄，遗留子孙由内核清理。
 */
export function attachProcessToKillOnCloseJob(proc: ChildProcess): boolean {
	if (jobs.has(proc)) return true;
	if (process.platform !== "win32" || typeof proc.pid !== "number") return false;
	const api = loadApi();
	if (!api) return false;
	let job: unknown;
	let processHandle: unknown;
	let closed = false;
	const closeOnce = (handle: unknown): void => {
		if (closed || isNullPointer(handle)) return;
		closed = true;
		try {
			api.closeHandle(handle);
		} catch {
			/* 进程退出竞态：句柄已失效则无需处理 */
		}
	};
	try {
		job = api.createJobObjectW(null, null);
		if (isNullPointer(job)) return false;
		const info = Buffer.alloc(EXTENDED_LIMIT_INFORMATION_BYTES);
		info.writeUInt32LE(KILL_ON_JOB_CLOSE, LIMIT_FLAGS_OFFSET);
		if (!api.setInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS, info, info.length)) {
			closeOnce(job);
			return false;
		}
		processHandle = api.openProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, proc.pid);
		if (isNullPointer(processHandle)) {
			closeOnce(job);
			return false;
		}
		const assigned = api.assignProcessToJobObject(job, processHandle) !== 0;
		// 进程句柄用完即关；Job 句柄保留到该子进程生命周期结束。
		try {
			api.closeHandle(processHandle);
		} catch {
			/* 忽略关闭错误，继续按绑定结果处理 */
		}
		if (!assigned) {
			closeOnce(job);
			return false;
		}
		jobs.set(proc, job);
		proc.once("exit", () => {
			releaseProcessJob(proc);
		});
		return true;
	} catch {
		closeOnce(job);
		return false;
	}
}

/** 显式终止 Job 内全部进程并关句柄；未绑定返回 false（调用方走 taskkill 兜底）。 */
export function terminateProcessJob(proc: ChildProcess): boolean {
	const job = jobs.get(proc);
	if (job === undefined) return false;
	jobs.delete(proc);
	const api = loadApi();
	if (!api) return false;
	try {
		api.terminateJobObject(job, 1);
	} catch {
		/* Terminate 失败仍关句柄：KILL_ON_JOB_CLOSE 同样会清树 */
	}
	try {
		api.closeHandle(job);
	} catch {
		/* 句柄已关则忽略 */
	}
	return true;
}

/** 关闭 Job 句柄（KILL_ON_JOB_CLOSE：清掉仍挂在 Job 里的子孙）；未绑定返回 false。 */
export function releaseProcessJob(proc: ChildProcess): boolean {
	const job = jobs.get(proc);
	if (job === undefined) return false;
	jobs.delete(proc);
	const api = loadApi();
	if (!api) return false;
	try {
		return api.closeHandle(job) !== 0;
	} catch {
		return false;
	}
}
