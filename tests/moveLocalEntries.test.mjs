import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { renameExclusive } from "../src/main/files/renameExclusive.ts";
import { windowsLinkType } from "../src/main/files/windowsLinkType.ts";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { moveLocalEntries } = loadTsCommonJs("src/main/files/moveLocalEntries.ts");
const conflict = /PROJECT_FILE_MOVE_DESTINATION_EXISTS/;

function loadMoveWorker(stubs) {
	return loadTsCommonJs("src/main/files/moveLocalEntries.worker.ts", { stubs: { "./windowsLinkType.ts": { windowsLinkType }, ...stubs } }).moveLocalEntries;
}

function moveAcrossDevices(source, destination, fsOverrides = {}) {
	const run = loadMoveWorker({
		"./renameExclusive.ts": {
			renameExclusive(from, to) {
				if (from === source) throw Object.assign(new Error("cross-device move"), { code: "EXDEV" });
				renameExclusive(from, to);
			},
		},
		"node:fs/promises": { ...fs, ...fsOverrides },
	});
	return run([{ source, destination }]);
}

async function fixture(t) {
	const root = await fs.mkdtemp(join(tmpdir(), "pideck-exclusive-move-"));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	return (name) => join(root, name);
}

async function createSymlink(t, target, link, type) {
	try {
		await fs.symlink(target, link, type);
		return true;
	} catch (error) {
		if (process.platform !== "win32" || error.code !== "EPERM") throw error;
		t.skip("Windows symlink creation requires privilege");
		return false;
	}
}

test("two concurrent moves to one file have a single winner and preserve the other source", async (t) => {
	const path = await fixture(t);
	for (const name of ["first", "second"]) await fs.writeFile(path(name), name);
	const results = await Promise.allSettled(["first", "second"].map((name) => moveLocalEntries([{ source: path(name), destination: path("out") }])));
	assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
	assert.match(results.find((r) => r.status === "rejected").reason.message, conflict);
	const winner = await fs.readFile(path("out"), "utf8");
	const other = winner === "first" ? "second" : "first";
	assert.deepEqual((await fs.readdir(path("."))).sort(), [other, "out"].sort());
	assert.equal(await fs.readFile(path(other), "utf8"), other);
});

test("empty and populated destination directories stay untouched", async (t) => {
	const path = await fixture(t);
	await fs.mkdir(path("from"));
	await fs.writeFile(path("from/note"), "source");
	await fs.mkdir(path("to"));
	const move = () => moveLocalEntries([{ source: path("from"), destination: path("to") }]);
	await assert.rejects(move, conflict);
	assert.deepEqual(await fs.readdir(path("to")), []);
	await fs.writeFile(path("to/note"), "target");
	await assert.rejects(move, conflict);
	assert.equal(await fs.readFile(path("to/note"), "utf8"), "target");
	assert.equal(await fs.readFile(path("from/note"), "utf8"), "source");
	await moveLocalEntries([{ source: path("from"), destination: path("new") }]);
	assert.equal(await fs.readFile(path("new/note"), "utf8"), "source");
});

test("batch names use the destination volume's case rules before the first move", async (t) => {
	const path = await fixture(t);
	for (const dir of ["a", "b", "to"]) await fs.mkdir(path(dir));
	await fs.writeFile(path("a/report"), "a");
	await fs.writeFile(path("b/REPORT"), "b");
	const aliases = await fs.access(path("a/REPORT")).then(
		() => true,
		() => false,
	);
	const entries = [
		{ source: path("a/report"), destination: path("to/report") },
		{ source: path("b/REPORT"), destination: path("to/REPORT") },
	];
	if (aliases) {
		await assert.rejects(moveLocalEntries(entries), conflict);
		assert.deepEqual(await fs.readdir(path("to")), []);
		assert.equal(await fs.readFile(path("a/report"), "utf8"), "a");
		assert.equal(await fs.readFile(path("b/REPORT"), "utf8"), "b");
	} else {
		await moveLocalEntries(entries);
		assert.equal(await fs.readFile(path("to/report"), "utf8"), "a");
		assert.equal(await fs.readFile(path("to/REPORT"), "utf8"), "b");
	}
});

test("an EXDEV copy cannot overwrite a target created while copying; other rename errors never start a copy", async (t) => {
	const path = await fixture(t);
	const source = path("file");
	const destination = path("out");
	await fs.writeFile(source, "original");
	let firstError = "EACCES";
	let copies = 0;
	const run = loadMoveWorker({
		"./renameExclusive.ts": {
			renameExclusive: (from) => {
				const code = from === source ? firstError : "EEXIST";
				throw Object.assign(new Error(code), { code });
			},
		},
		"node:fs/promises": {
			...fs,
			cp: async (...args) => {
				copies++;
				await fs.writeFile(destination, "concurrent", { flag: "wx" });
				await fs.cp(...args);
			},
		},
	});
	await assert.rejects(run([{ source, destination }]), /EACCES/);
	assert.equal(copies, 0);
	firstError = "EXDEV";
	await assert.rejects(run([{ source, destination }]), conflict);
	assert.equal(copies, 1);
	assert.equal(await fs.readFile(destination, "utf8"), "concurrent");
	assert.equal(await fs.readFile(source, "utf8"), "original");
	assert.deepEqual((await fs.readdir(dirname(source))).sort(), ["file", "out"]);
});

test("same-path moves succeed and a separate hard-link destination remains intact", async (t) => {
	const path = await fixture(t);
	await fs.writeFile(path("source"), "original");
	await moveLocalEntries([{ source: path("source"), destination: path("source") }]);
	await fs.link(path("source"), path("another"));
	await assert.rejects(moveLocalEntries([{ source: path("source"), destination: path("another") }]), conflict);
	assert.equal(await fs.readFile(path("source"), "utf8"), "original");
	assert.equal(await fs.readFile(path("another"), "utf8"), "original");
});

test("an EXDEV move preserves a relative directory link whose target is absent during staging", async (t) => {
	const path = await fixture(t);
	for (const name of ["from/pkg", "from/shared", "to/shared"]) await fs.mkdir(path(name), { recursive: true });
	await fs.writeFile(path("from/shared/note"), "source-side");
	await fs.writeFile(path("to/shared/note"), "destination-side");
	const target = join("..", "shared");
	if (!(await createSymlink(t, target, path("from/pkg/link"), "dir"))) return;
	await moveAcrossDevices(path("from/pkg"), path("to/pkg"));
	const link = path("to/pkg/link");
	assert.equal(await fs.readlink(link), target);
	assert.deepEqual(await fs.readdir(link), ["note"]);
	assert.equal(await fs.readFile(join(link, "note"), "utf8"), "destination-side");
	// RemoveDirectoryW only accepts a directory link, even when both link kinds resolve to the same target.
	if (process.platform === "win32") await fs.rmdir(link);
	assert.equal(await fs.readFile(path("from/shared/note"), "utf8"), "source-side");
	await assert.rejects(fs.lstat(path("from/pkg")), { code: "ENOENT" });
	assert.deepEqual((await fs.readdir(path("to"))).sort(), ["pkg", "shared"]);
});

test("a Windows EXDEV move preserves a top-level junction, including when its target is missing", { skip: process.platform !== "win32" }, async (t) => {
	const path = await fixture(t);
	await fs.mkdir(path("target"));
	await fs.symlink(path("target"), path("source"), "junction");
	await fs.rmdir(path("target"));
	await moveAcrossDevices(path("source"), path("out"));
	assert.equal(await fs.readlink(path("out")), path("target"));
	assert.equal(windowsLinkType(path("out")), "junction");
	await assert.rejects(fs.lstat(path("source")), { code: "ENOENT" });
});

test("a Windows EXDEV move preserves the types of dangling directory and file symlinks", { skip: process.platform !== "win32" }, async (t) => {
	const path = await fixture(t);
	await fs.mkdir(path("source"));
	if (!(await createSymlink(t, "future-dir", path("source/dir-link"), "dir"))) return;
	await fs.symlink("future-file", path("source/file-link"), "file");
	await moveAcrossDevices(path("source"), path("out"));
	assert.equal(await fs.readlink(path("out/dir-link")), "future-dir");
	assert.equal(await fs.readlink(path("out/file-link")), "future-file");
	await fs.mkdir(path("out/future-dir"));
	await fs.writeFile(path("out/future-file"), "contents");
	assert.deepEqual(await fs.readdir(path("out/dir-link")), []);
	await fs.rmdir(path("out/dir-link"));
	await assert.rejects(fs.rmdir(path("out/file-link")));
	assert.equal(await fs.readFile(path("out/file-link"), "utf8"), "contents");
});

test("a Windows EXDEV move that cannot create the staged link preserves the source and cleans up", { skip: process.platform !== "win32" }, async (t) => {
	const path = await fixture(t);
	for (const name of ["from", "to", "target"]) await fs.mkdir(path(name));
	await fs.writeFile(path("from/note"), "original");
	await fs.symlink(path("target"), path("from/link"), "junction");
	const denied = Object.assign(new Error("staged link denied"), { code: "EPERM" });
	await assert.rejects(
		moveAcrossDevices(path("from"), path("to/out"), {
			symlink: async () => {
				throw denied;
			},
		}),
		(error) => error === denied,
	);
	assert.equal(await fs.readFile(path("from/note"), "utf8"), "original");
	assert.equal(await fs.readlink(path("from/link")), path("target"));
	assert.deepEqual(await fs.readdir(path("to")), []);
});

test("a dangling destination link keeps its entry and the source survives", async (t) => {
	const path = await fixture(t);
	await fs.writeFile(path("source"), "original");
	if (!(await createSymlink(t, "missing", path("destination"), "file"))) return;
	await assert.rejects(moveLocalEntries([{ source: path("source"), destination: path("destination") }]), conflict);
	assert.equal(await fs.readlink(path("destination")), "missing");
	assert.equal(await fs.readFile(path("source"), "utf8"), "original");
});
