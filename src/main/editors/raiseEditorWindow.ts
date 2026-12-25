import { basename, dirname, extname, join } from "node:path";
import { setTimeout } from "node:timers";
import { requireKoffi } from "../cua/koffiRuntime";

const EDITOR_RAISE_ATTEMPTS = 8;
const EDITOR_RAISE_INTERVAL_MS = 150;
const SW_RESTORE = 9;
const SW_SHOW = 5;

type EditorRaiseApi = {
	allowSetForegroundWindow(pid: number): number;
	attachThreadInput(attachTo: number, attachFrom: number, attach: number): number;
	bringWindowToTop(hwnd: unknown): number;
	closeHandle(handle: unknown): number;
	currentThreadId(): number;
	enumWindows(callback: (hwnd: unknown, lParam: bigint) => boolean, lParam: bigint): number;
	getForegroundWindow(): unknown;
	getWindowThreadProcessId(hwnd: unknown, pid: number[]): number;
	isIconic(hwnd: unknown): number;
	openProcess(pid: number): unknown;
	queryFullProcessImageName(handle: unknown, flags: number, buffer: Buffer, size: number[]): number;
	setForegroundWindow(hwnd: unknown): number;
	showWindow(hwnd: unknown, command: number): number;
	sameWindow(left: unknown, right: unknown): boolean;
};

let editorRaiseApi: EditorRaiseApi | null | undefined;

function editorExecutablePath(command: string) {
	return /\.(cmd|bat)$/i.test(command) ? join(dirname(command), "..", `${basename(command, extname(command))}.exe`) : command;
}

export function loadEditorRaiseApi(): EditorRaiseApi | null {
	if (editorRaiseApi !== undefined) return editorRaiseApi;
	if (process.platform !== "win32") return (editorRaiseApi = null);
	try {
		const koffi = requireKoffi();
		const hwnd = koffi.pointer("void");
		const user32 = koffi.load("user32.dll");
		const kernel32 = koffi.load("kernel32.dll");
		const callback = koffi.proto("bool EditorRaiseEnumProc(void *hwnd, intptr_t lParam)");
		const allowSetForegroundWindow = user32.func("__stdcall", "AllowSetForegroundWindow", "int", ["uint32"]);
		const attachThreadInput = user32.func("__stdcall", "AttachThreadInput", "int", ["uint32", "uint32", "int"]);
		const bringWindowToTop = user32.func("__stdcall", "BringWindowToTop", "int", [hwnd]);
		const closeHandle = kernel32.func("__stdcall", "CloseHandle", "int", [hwnd]);
		const currentThreadId = kernel32.func("__stdcall", "GetCurrentThreadId", "uint32", []);
		const enumWindows = user32.func("__stdcall", "EnumWindows", "int", [koffi.pointer(callback), "intptr_t"]);
		const getForegroundWindow = user32.func("__stdcall", "GetForegroundWindow", hwnd, []);
		const getWindowThreadProcessId = user32.func("__stdcall", "GetWindowThreadProcessId", "uint32", [hwnd, koffi.out(koffi.pointer("uint32"))]);
		const isIconic = user32.func("__stdcall", "IsIconic", "int", [hwnd]);
		const openProcess = kernel32.func("__stdcall", "OpenProcess", hwnd, ["uint32", "int", "uint32"]);
		const queryFullProcessImageName = kernel32.func("__stdcall", "QueryFullProcessImageNameW", "int", [hwnd, "uint32", koffi.out(koffi.pointer("wchar_t")), koffi.inout(koffi.pointer("uint32"))]);
		const setForegroundWindow = user32.func("__stdcall", "SetForegroundWindow", "int", [hwnd]);
		const showWindow = user32.func("__stdcall", "ShowWindow", "int", [hwnd, "int"]);
		editorRaiseApi = {
			allowSetForegroundWindow: (pid) => allowSetForegroundWindow(pid) as number,
			attachThreadInput: (attachTo, attachFrom, attach) => attachThreadInput(attachTo, attachFrom, attach) as number,
			bringWindowToTop: (window) => bringWindowToTop(window) as number,
			closeHandle: (handle) => closeHandle(handle) as number,
			currentThreadId: () => currentThreadId() as number,
			enumWindows: (visitor, lParam) => enumWindows(visitor, lParam) as number,
			getForegroundWindow: () => getForegroundWindow() as unknown,
			getWindowThreadProcessId: (window, pid) => getWindowThreadProcessId(window, pid) as number,
			isIconic: (window) => isIconic(window) as number,
			openProcess: (pid) => openProcess(0x1000, 0, pid) as unknown,
			queryFullProcessImageName: (handle, flags, buffer, size) => queryFullProcessImageName(handle, flags, buffer, size) as number,
			setForegroundWindow: (window) => setForegroundWindow(window) as number,
			showWindow: (window, command) => showWindow(window, command) as number,
			sameWindow: (left, right) => Boolean(left) && Boolean(right) && Number(koffi.address(left)) === Number(koffi.address(right)),
		};
		return editorRaiseApi;
	} catch (error) {
		console.warn("[EditorDetector] editor raise API unavailable", error);
		return (editorRaiseApi = null);
	}
}

function sameWindowsPath(left: string, right: string) {
	return left.replaceAll("/", "\\").toLowerCase() === right.replaceAll("/", "\\").toLowerCase();
}

/** 只认同路径编辑器进程的可见顶层窗口，避免同名便携副本被误置前。 */
export function findEditorWindow(api: EditorRaiseApi, executablePath: string): unknown | null {
	const wanted = editorExecutablePath(executablePath);
	let found: unknown = null;
	api.enumWindows((hwnd) => {
		const pid = [0];
		const threadId = api.getWindowThreadProcessId(hwnd, pid);
		if (!threadId || !pid[0]) return true;
		const image = queryProcessImagePath(api, pid[0]);
		if (!image || !sameWindowsPath(image, wanted)) return true;
		found = hwnd;
		return false;
	}, 0n);
	return found;
}

function queryProcessImagePath(api: EditorRaiseApi, pid: number) {
	const handle = api.openProcess(pid);
	if (!handle) return null;
	try {
		const size = [1024];
		const buffer = Buffer.alloc(size[0] * 2);
		if (!api.queryFullProcessImageName(handle, 0, buffer, size)) return null;
		return buffer.toString("utf16le").replace(/\0.*$/s, "");
	} finally {
		api.closeHandle(handle);
	}
}

function raiseFoundEditorWindow(api: EditorRaiseApi, hwnd: unknown) {
	const foreground = api.getForegroundWindow();
	const foregroundThread = foreground ? api.getWindowThreadProcessId(foreground, [0]) : 0;
	const targetThread = api.getWindowThreadProcessId(hwnd, [0]);
	const currentThread = api.currentThreadId();
	const attachedForeground = Boolean(foregroundThread && currentThread && foregroundThread !== currentThread && api.attachThreadInput(currentThread, foregroundThread, 1));
	const attachedTarget = Boolean(targetThread && currentThread && targetThread !== currentThread && targetThread !== foregroundThread && api.attachThreadInput(currentThread, targetThread, 1));
	try {
		if (api.isIconic(hwnd)) api.showWindow(hwnd, SW_RESTORE);
		else api.showWindow(hwnd, SW_SHOW);
		api.bringWindowToTop(hwnd);
		api.setForegroundWindow(hwnd);
		return api.sameWindow(api.getForegroundWindow(), hwnd);
	} finally {
		if (attachedTarget) api.attachThreadInput(currentThread, targetThread, 0);
		if (attachedForeground) api.attachThreadInput(currentThread, foregroundThread, 0);
	}
}

export async function raiseEditorWindow(executablePath: string, api = loadEditorRaiseApi()) {
	if (!api) return false;
	api.allowSetForegroundWindow(0xffffffff);
	for (let attempt = 0; attempt < EDITOR_RAISE_ATTEMPTS; attempt += 1) {
		const hwnd = findEditorWindow(api, executablePath);
		if (hwnd && raiseFoundEditorWindow(api, hwnd)) return true;
		await new Promise((resolve) => setTimeout(resolve, EDITOR_RAISE_INTERVAL_MS));
	}
	return false;
}
