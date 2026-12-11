import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { measureArtifactTree, reportArtifact } from "../scripts/performance-artifact-report.mjs";

test("artifact byte accounting partitions resources without double counting", async () => {
	const root = await mkdtemp(join(tmpdir(), "pideck-artifact-report-"));
	try {
		await mkdir(join(root, "resources", "app.asar.unpacked"), { recursive: true });
		await writeFile(join(root, "app.exe"), Buffer.alloc(11));
		await writeFile(join(root, "resources", "app.asar"), Buffer.alloc(17));
		await writeFile(join(root, "resources", "app.asar.unpacked", "addon.node"), Buffer.alloc(23));
		assert.deepEqual(await measureArtifactTree(root), { bytes: 51, files: 3 });
		const report = await reportArtifact(root);
		assert.equal(report.bytes, 51);
		assert.equal(
			report.components.reduce((sum, item) => sum + item.bytes, 0),
			51,
		);
		assert.equal(
			report.resourceComponents.reduce((sum, item) => sum + item.bytes, 0),
			40,
		);
		assert.equal(report.resourceComponents[0].name, "app.asar.unpacked");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("artifact report works without a resources directory and rejects a missing target", async () => {
	const root = await mkdtemp(join(tmpdir(), "pideck-artifact-report-"));
	try {
		assert.equal((await reportArtifact(root)).bytes, 0);
		assert.deepEqual((await reportArtifact(root)).resourceComponents, []);
		await assert.rejects(measureArtifactTree(join(root, "missing")), { code: "ENOENT" });
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
