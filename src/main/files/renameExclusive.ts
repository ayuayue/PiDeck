import { createRequire } from "node:module";
import { toNamespacedPath } from "node:path";
import { getSystemErrorName } from "node:util";

type RenameExclusive = (source: string, destination: string) => void;
let rename: RenameExclusive | undefined;

function loadRename(): RenameExclusive {
	// fs.rename permits replacement. Use the OS's no-replace operation, including for directories.
	const koffi = createRequire(import.meta.url)("koffi") as typeof import("koffi");
	if (process.platform === "win32") {
		const kernel = koffi.load("kernel32.dll");
		const move = kernel.func("int __stdcall MoveFileExW(str16 existing, str16 destination, uint32 flags)");
		const lastError = kernel.func("uint32 __stdcall GetLastError(void)");
		return (source, destination) => {
			if (move(toNamespacedPath(source), toNamespacedPath(destination), 0)) return;
			const status = lastError();
			// ERROR_FILE_EXISTS / ERROR_ALREADY_EXISTS / ERROR_NOT_SAME_DEVICE
			const codes: Record<number, string> = { 2: "ENOENT", 3: "ENOENT", 5: "EACCES", 17: "EXDEV", 32: "EBUSY", 80: "EEXIST", 183: "EEXIST" };
			throw Object.assign(new Error(`MoveFileExW failed (${status})`), { code: codes[status] ?? "PROJECT_FILE_MOVE_FAILED" });
		};
	}

	const libc = koffi.load(null);
	let move: (source: string, destination: string) => number;
	if (process.platform === "darwin") {
		const renamex = libc.func("int renamex_np(str source, str destination, unsigned int flags)");
		move = (source, destination) => renamex(source, destination, 4); // RENAME_EXCL
	} else if (process.platform === "linux") {
		const renameat2 = libc.func("int renameat2(int fromDir, str source, int toDir, str destination, unsigned int flags)");
		move = (source, destination) => renameat2(-100, source, -100, destination, 1); // AT_FDCWD, RENAME_NOREPLACE
	} else {
		throw new Error("PROJECT_FILE_EXCLUSIVE_RENAME_UNAVAILABLE");
	}
	return (source, destination) => {
		if (move(source, destination) === 0) return;
		const code = getSystemErrorName(-koffi.errno());
		throw Object.assign(new Error(code), { code });
	};
}

/** 加载失败只拒绝本次移动；不可降级到允许覆盖的 fs.rename。 */
export function renameExclusive(source: string, destination: string): void {
	if (source.includes("\0") || destination.includes("\0")) throw new Error("INVALID_PROJECT_FILE_TARGET");
	try {
		rename ??= loadRename();
	} catch (cause) {
		throw new Error("PROJECT_FILE_EXCLUSIVE_RENAME_UNAVAILABLE", { cause });
	}
	rename(source, destination);
}
