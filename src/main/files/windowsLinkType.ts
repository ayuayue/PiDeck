import { createRequire } from "node:module";
import { toNamespacedPath } from "node:path";

type LinkType = "dir" | "file" | "junction";
let readType: ((source: string) => LinkType) | undefined;

const FILE_ATTRIBUTE_DIRECTORY = 0x10;
const FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
const IO_REPARSE_TAG_MOUNT_POINT = 0xa0000003;
const IO_REPARSE_TAG_SYMLINK = 0xa000000c;

function loadLinkTypeReader(): (source: string) => LinkType {
	const koffi = createRequire(import.meta.url)("koffi") as typeof import("koffi");
	const kernel = koffi.load("kernel32.dll");
	// WIN32_FIND_DATAW describes the directory entry itself, including dangling links.
	const findData = koffi.struct({
		dwFileAttributes: "uint32",
		fileTimes: "uint32[6]",
		fileSize: "uint32[2]",
		dwReserved0: "uint32",
		dwReserved1: "uint32",
		cFileName: "uint16[260]",
		cAlternateFileName: "uint16[14]",
	});
	const findFirst = kernel.func("__stdcall", "FindFirstFileW", "intptr_t", ["str16", koffi.out(koffi.pointer(findData))]);
	const findClose = kernel.func("int __stdcall FindClose(intptr_t handle)");
	return (source) => {
		const data = { dwFileAttributes: 0, dwReserved0: 0 };
		const handle = findFirst(toNamespacedPath(source), data);
		if (handle === -1 || handle === -1n) throw new Error(`Cannot read Windows link attributes: ${source}`);
		findClose(handle);
		if (data.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) {
			if (data.dwReserved0 === IO_REPARSE_TAG_MOUNT_POINT) return "junction";
			if (data.dwReserved0 === IO_REPARSE_TAG_SYMLINK) return data.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY ? "dir" : "file";
		}
		throw new Error(`Unknown Windows link type: ${source}`);
	};
}

export function windowsLinkType(source: string): LinkType {
	// A missing native binding must fail the staged copy before the source is removed.
	readType ??= loadLinkTypeReader();
	return readType(source);
}
