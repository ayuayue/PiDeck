import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import asar from "@electron/asar";

// A hoisted dependency in the checkout must not rescue a missing file inside app.asar.
for (const missing of [null, "graceful-fs/graceful-fs.js", "proper-lockfile/lib/lockfile.js", "retry/package.json"]) {
	test("packaged startup dependencies: " + (missing ? "reject missing " + missing : "accept complete archive"), async (t) => {
		const root = await mkdtemp(join(tmpdir(), "pideck-runtime-deps-"));
		t.after(() => rm(root, { recursive: true, force: true }));
		const stage = join(root, "stage");
		const archive = join(root, "app.asar");
		const dependencies = { "graceful-fs": "^4.2.4", retry: "^0.12.0", "signal-exit": "^3.0.2" };
		for (const entry of ["proper-lockfile/index.js", "proper-lockfile/lib/lockfile.js", "proper-lockfile/package.json", "graceful-fs/graceful-fs.js", ...Object.keys(dependencies).map((name) => name + "/package.json")]) {
			if (entry === missing) continue;
			const file = join(stage, "node_modules", entry);
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, entry === "proper-lockfile/package.json" ? JSON.stringify({ dependencies }) : "{}");
		}
		await asar.createPackage(stage, archive);
		const result = spawnSync(process.execPath, ["scripts/verify-packaged-runtime-deps.cjs", archive], { encoding: "utf8" });
		assert.equal(result.status, missing ? 1 : 0, result.stderr);
		if (missing) assert.ok(result.stderr.includes(missing.split("/")[0]), result.stderr);
		else assert.match(result.stdout, /Packaged runtime dependencies verified/);
	});
}
