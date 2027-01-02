import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export const REAL_HISTORY_REPLAY_FIXTURES = ["bug", "world", "creator", "math"] as const;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_SOURCE_BYTES = 96 * 1024 ** 2;
const CHUNK_BYTES = 1024 ** 2;

function pathKey(path: string): string {
	return process.platform === "win32" ? path.toLowerCase() : path;
}

function requirePlainPath(path: string): void {
	if (pathKey(realpathSync.native(path)) !== pathKey(path)) throw new Error("Replay path must not resolve through a link or alias");
}

/** Only stages a fixture for an isolated launch. Caller must supply its disposable project. */
export function stageRealHistoryReplay(source: string, destination: string, cwd: string, title: string) {
	if (![source, destination, cwd].every(isAbsolute) || !title.trim()) throw new Error("Replay requires explicit absolute paths and a title");
	source = resolve(source);
	destination = resolve(destination);
	cwd = resolve(cwd);
	const target = relative(cwd, destination);
	if (!target || isAbsolute(target) || target.split(sep)[0] === "..") throw new Error("Replay destination must stay inside its disposable project");
	requirePlainPath(source);
	requirePlainPath(cwd);
	requirePlainPath(dirname(destination));
	const initial = lstatSync(source, { bigint: true });
	if (!initial.isFile() || initial.nlink !== 1n || initial.size < 2n || initial.size > BigInt(MAX_SOURCE_BYTES)) throw new Error("Replay source must be a bounded regular single-link file");
	const key = (s: typeof initial) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
	const input = openSync(source, "r");
	let output: number | undefined;
	let owned: string | undefined;
	let complete = false;
	try {
		if (key(fstatSync(input, { bigint: true })) !== key(initial)) throw new Error("Replay source changed before reading");
		const headerBuffer = Buffer.allocUnsafe(MAX_HEADER_BYTES);
		let headerBytes = 0;
		let end = -1;
		while (headerBytes < headerBuffer.length && end === -1) {
			const n = readSync(input, headerBuffer, headerBytes, headerBuffer.length - headerBytes, headerBytes);
			if (!n) break;
			const lf = headerBuffer.subarray(headerBytes, headerBytes + n).indexOf(10);
			if (lf >= 0) end = headerBytes + lf;
			headerBytes += n;
		}
		if (end < 0 || end + 1 >= Number(initial.size)) throw new Error("Replay source needs a bounded header and a body");
		const header: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(headerBuffer.subarray(0, end)));
		if (typeof header !== "object" || header === null || !("type" in header) || header.type !== "session" || !("version" in header) || header.version !== 3 || ("parentSession" in header && header.parentSession != null)) {
			throw new Error("Replay source needs a standalone v3 session header");
		}
		if (readSync(input, headerBuffer, 0, 1, Number(initial.size) - 1) !== 1 || headerBuffer[0] !== 10) throw new Error("Replay source must end at a JSONL record boundary");
		output = openSync(destination, "wx");
		const created = fstatSync(output, { bigint: true });
		owned = [created.dev, created.ino].join(":");
		const hash = createHash("sha256");
		const rewritten = JSON.stringify({ ...header, cwd, name: title }) + "\n";
		writeFileSync(output, rewritten, "utf8");
		const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
		let offset = end + 1;
		while (offset < Number(initial.size)) {
			const count = readSync(input, chunk, 0, Math.min(chunk.length, Number(initial.size) - offset), offset);
			if (count <= 0) throw new Error("Replay source shortened while staging");
			const part = chunk.subarray(0, count);
			hash.update(part);
			writeFileSync(output, part);
			offset += count;
		}
		if (key(fstatSync(input, { bigint: true })) !== key(initial) || key(lstatSync(source, { bigint: true })) !== key(initial)) throw new Error("Replay source changed during staging");
		const bodyBytes = offset - end - 1;
		const outputBytes = Buffer.byteLength(rewritten) + bodyBytes;
		if (fstatSync(output).size !== outputBytes) throw new Error("Incomplete staged replay");
		complete = true;
		return { sourceBytes: offset, outputBytes, bodyBytes, bodySha256: hash.digest("hex") };
	} finally {
		closeSync(input);
		if (output !== undefined) closeSync(output);
		if (!complete && owned) {
			const current = lstatSync(destination, { bigint: true, throwIfNoEntry: false });
			if (current?.isFile() && [current.dev, current.ino].join(":") === owned) unlinkSync(destination);
		}
	}
}
