import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";

const SEARCH_CONCURRENCY = 8;

async function isExecutable(path: string, windows: boolean): Promise<boolean> {
	try {
		if (!(await stat(path)).isFile()) return false;
		if (!windows) await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export async function findLocalAcpCommands(directories: readonly string[], commands: readonly string[], platform = process.platform): Promise<Map<string, string>> {
	const windows = platform === "win32";
	const paths = windows ? win32 : posix;
	const localDirs = new Set(directories.filter((dir) => (windows ? /^[a-z]:[\\/]/i.test(dir) : posix.isAbsolute(dir) && !dir.startsWith("//"))));
	const suffixes = windows ? [".exe", ".cmd"] : [""];
	const names = new Set(commands.filter((name) => /^[\w-][\w.-]*$/.test(name)));
	const pending = names.values();
	const found = new Map<string, string>();
	async function findCommand(name: string) {
		for (const directory of localDirs) {
			for (const suffix of suffixes) {
				const candidate = paths.join(directory, name + suffix);
				if (await isExecutable(candidate, windows)) return candidate;
			}
		}
	}
	async function search() {
		for (const name of pending) {
			const match = await findCommand(name);
			if (match) found.set(name, match);
		}
	}
	await Promise.all(Array.from({ length: Math.min(names.size, SEARCH_CONCURRENCY) }, search));
	return found;
}
