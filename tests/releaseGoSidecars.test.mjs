import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import afterPack from "../scripts/after-pack-cleanup.js";

const sidecars = ["session-index", "file-index", "session-store", "xue-index", "remote-sftp"];

test("release afterPack checks the five binaries copied into a macOS bundle", async (t) => {
	const appOutDir = await mkdtemp(join(tmpdir(), "pideck-mac-sidecars-"));
	t.after(() => rm(appOutDir, { recursive: true, force: true }));
	const resourcesDir = join(appOutDir, "PiDeck Dev.app", "Contents", "Resources");
	const context = { appOutDir, electronPlatformName: "darwin", arch: 3, packager: { getResourcesDir: () => resourcesDir } };
	// Compile offline fixtures so the hook reads real Go metadata on any CI host.
	await writeFile(join(appOutDir, "go.mod"), "module pideck/native\n\ngo 1.26.0\n");
	function buildSidecar(name, goos, goarch) {
		execFileSync("go", ["build", "-o", join(resourcesDir, name, name), `./${name}`], {
			cwd: appOutDir,
			env: { ...process.env, GOWORK: "off", CGO_ENABLED: "0", GOOS: goos, GOARCH: goarch },
		});
	}
	const previous = process.env.PIDECK_RELEASE_BUILD;
	try {
		process.env.PIDECK_RELEASE_BUILD = "1";
		for (const name of sidecars) {
			await mkdir(join(appOutDir, name));
			await writeFile(join(appOutDir, name, "main.go"), "package main\nfunc main() {}\n");
			await mkdir(join(resourcesDir, name), { recursive: true });
			buildSidecar(name, "darwin", "arm64");
		}
		await t.test("all five darwin/arm64 sidecars pass", async () => {
			await afterPack.default(context);
		});
		await t.test("each of the five sidecars is required", async () => {
			for (const name of sidecars) {
				const binary = join(resourcesDir, name, name);
				await rename(binary, `${binary}.absent`);
				await assert.rejects(afterPack.default(context), { code: "ENOENT", path: binary });
				await rename(`${binary}.absent`, binary);
			}
		});
		await t.test("one darwin/amd64 sidecar blocks an arm64 bundle", async () => {
			buildSidecar("remote-sftp", "darwin", "amd64");
			await assert.rejects(afterPack.default(context), /Expected remote-sftp for darwin\/arm64 .*found pideck\/native\/remote-sftp for darwin\/amd64/);
		});
		await t.test("one linux/arm64 sidecar blocks a macOS bundle", async () => {
			buildSidecar("remote-sftp", "linux", "arm64");
			await assert.rejects(afterPack.default(context), /Expected remote-sftp for darwin\/arm64 .*found pideck\/native\/remote-sftp for linux\/arm64/);
		});
	} finally {
		if (previous === undefined) delete process.env.PIDECK_RELEASE_BUILD;
		else process.env.PIDECK_RELEASE_BUILD = previous;
	}
});

test("Go is required for each release sidecar and optional for local development", () => {
	for (const name of sidecars) {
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
