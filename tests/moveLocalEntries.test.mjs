import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { moveLocalEntries } = loadTsCommonJs("src/main/files/moveLocalEntries.ts");
const conflict = /PROJECT_FILE_MOVE_DESTINATION_EXISTS/;

async function fixture(t) {
	const root = await fs.mkdtemp(join(tmpdir(), "pideck-exclusive-move-"));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	return (name) => join(root, name);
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
	const { moveLocalEntries: run } = loadTsCommonJs("src/main/files/moveLocalEntries.worker.ts", {
		stubs: {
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

test("a dangling destination link keeps its entry and the source survives", { skip: process.platform === "win32" && "creating symlinks may require elevated privileges" }, async (t) => {
	const path = await fixture(t);
	await fs.writeFile(path("source"), "original");
	await fs.symlink("missing", path("destination"));
	await assert.rejects(moveLocalEntries([{ source: path("source"), destination: path("destination") }]), conflict);
	assert.equal(await fs.readlink(path("destination")), "missing");
	assert.equal(await fs.readFile(path("source"), "utf8"), "original");
});
