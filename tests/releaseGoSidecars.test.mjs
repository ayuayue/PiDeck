import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import afterPack from "../scripts/after-pack-cleanup.js";

test("release afterPack rejects a macOS bundle without its Go sidecars", async (t) => {
	const appOutDir = await mkdtemp(join(tmpdir(), "pideck-mac-sidecars-"));
	t.after(() => rm(appOutDir, { recursive: true, force: true }));
	const resourcesDir = join(appOutDir, "PiDeck Dev.app", "Contents", "Resources");
	const context = { appOutDir, electronPlatformName: "darwin", arch: 3, packager: { getResourcesDir: () => resourcesDir } };
	const previous = process.env.PIDECK_RELEASE_BUILD;
	try {
		process.env.PIDECK_RELEASE_BUILD = "1";
		await assert.rejects(afterPack.default(context), /Contents[/\\]Resources[/\\]session-index/);
	} finally {
		if (previous === undefined) delete process.env.PIDECK_RELEASE_BUILD;
		else process.env.PIDECK_RELEASE_BUILD = previous;
	}
});

test("Go is required for each release sidecar and optional for local development", () => {
	for (const name of ["session-index", "file-index", "session-store", "xue-index", "remote-sftp"]) {
		for (const release of ["0", "1"]) {
			const result = spawnSync(process.execPath, [join(import.meta.dirname, "..", "scripts", `build-${name}.mjs`)], {
				env: { ...process.env, PATH: "", PIDECK_RELEASE_BUILD: release },
				encoding: "utf8",
			});
			assert.match(result.stderr, /go version/);
			assert.equal(result.status, release === "1" ? 1 : 0, name);
		}
	}
});
