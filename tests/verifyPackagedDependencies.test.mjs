import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import asar from "@electron/asar";
import check from "../scripts/verify-packaged-dependencies.js";

async function fixture(t, files) {
	const root = await mkdtemp(path.join(os.tmpdir(), "pideck-deps-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const input = path.join(root, "input");
	const archive = path.join(root, "app.asar");
	for (const [name, data] of Object.entries(files)) {
		const file = path.join(input, name);
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, JSON.stringify(data));
	}
	await asar.createPackage(input, archive);
	return archive;
}

const files = {
	"package.json": { dependencies: { "proper-lockfile": "1" }, devDependencies: { absent: "1" } },
	"node_modules/proper-lockfile/package.json": { main: "./index", dependencies: { "graceful-fs": "1", optional: "1" }, optionalDependencies: { optional: "1" } },
	"node_modules/proper-lockfile/index.js": {},
};
test("a build host dependency cannot satisfy a missing ASAR dependency", async (t) => {
	const archive = await fixture(t, files);
	assert.throws(() => check(archive), /proper-lockfile.*graceful-fs/);
});
test("a manifest without its main file is insufficient", async (t) => {
	const archive = await fixture(t, { ...files, "node_modules/graceful-fs/package.json": { main: "graceful-fs.js" } });
	assert.throws(() => check(archive), /graceful-fs.js/);
});
for (const prefix of ["", "node_modules/proper-lockfile/"]) {
	test("resolve mandatory dependencies and cycles from " + (prefix || "root"), async (t) => {
		const archive = await fixture(t, {
			...files,
			[prefix + "node_modules/graceful-fs/package.json"]: { main: "lib", dependencies: { "proper-lockfile": "1" } },
			[prefix + "node_modules/graceful-fs/lib/index.js"]: {},
		});
		assert.equal(check(archive), 2);
	});
}
