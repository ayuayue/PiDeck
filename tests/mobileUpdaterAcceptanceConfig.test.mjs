import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PathSnapshot, deliveryApkFor, deliveryMismatch, deriveTestVersions, parseArgs, readGradleVersions, resolveDelivery, sha256File } from "../mobile-capacitor/e2e-native/updater-acceptance-lib.mjs";

const GRADLE = `android {
    defaultConfig {
        applicationId "com.pideck.mobile"
        versionCode 9
        versionName "1.0.8"
    }
}
`;

test("acceptance CLI parses defaults and every value option", () => {
	assert.deepEqual(parseArgs([]), {
		keepInstalled: false,
		noBuild: false,
		allowPhysical: false,
		keepTunnel: false,
		localHttps: true,
		quickTunnel: false,
		serial: null,
		workspace: null,
		adb: null,
		targetApk: null,
		baselineApk: null,
		deliveryApk: null,
		tunnelUrl: null,
		feedUrl: null,
	});
	const parsed = parseArgs([
		"--serial",
		"emulator-5590",
		"--workspace",
		"C:/tmp/run",
		"--adb",
		"C:/sdk/adb.exe",
		"--target-apk",
		"C:/tmp/target.apk",
		"--baseline-apk",
		"C:/tmp/baseline.apk",
		"--delivery-apk",
		"C:/tmp/delivery.apk",
		"--tunnel-url",
		"https://example.trycloudflare.com/",
		"--feed-url",
		"https://example.trycloudflare.com/pideck-mobile-update.json",
		"--keep-installed",
		"--no-build",
		"--allow-physical",
		"--keep-tunnel",
	]);
	assert.equal(parsed.serial, "emulator-5590");
	assert.equal(parsed.targetApk, "C:\\tmp\\target.apk");
	assert.equal(parsed.baselineApk, "C:\\tmp\\baseline.apk");
	assert.equal(parsed.deliveryApk, "C:\\tmp\\delivery.apk");
	assert.equal(parsed.tunnelUrl, "https://example.trycloudflare.com");
	assert.equal(parsed.keepInstalled, true);
	assert.equal(parsed.noBuild, true);
	assert.equal(parsed.allowPhysical, true);
	assert.equal(parsed.keepTunnel, true);
});

test("the update source defaults to local HTTPS, never a public quick tunnel", () => {
	assert.equal(parseArgs([]).localHttps, true);
	assert.equal(parseArgs([]).quickTunnel, false);
	assert.deepEqual({ localHttps: parseArgs(["--local-https"]).localHttps, quickTunnel: parseArgs(["--local-https"]).quickTunnel }, { localHttps: true, quickTunnel: false });
	// Opting into Cloudflare is explicit and mutually exclusive with the local listener.
	assert.deepEqual({ localHttps: parseArgs(["--quick-tunnel"]).localHttps, quickTunnel: parseArgs(["--quick-tunnel"]).quickTunnel }, { localHttps: false, quickTunnel: true });
	assert.equal(parseArgs(["--quick-tunnel", "--local-https"]).localHttps, true);
});

test("acceptance CLI refuses unknown options and missing values", () => {
	assert.throws(() => parseArgs(["--nope"]), /Unknown option --nope/);
	assert.throws(() => parseArgs(["--serial"]), /--serial needs a value/);
	assert.throws(() => parseArgs(["--serial", "--no-build"]), /--serial needs a value/);
});

test("Gradle versions are read from the shipped fields, not comments", () => {
	assert.deepEqual(readGradleVersions(GRADLE), { versionCode: 9, versionName: "1.0.8" });
	assert.throws(() => readGradleVersions("versionCode 9\n"), /no plain versionCode/);
});

test("temporary test versions are strictly increasing and non-production", () => {
	const derived = deriveTestVersions({ versionCode: 9, versionName: "1.0.8" });
	assert.deepEqual(derived, {
		project: { versionCode: 9, versionName: "1.0.8" },
		baseline: { versionCode: 10, versionName: "1.0.9" },
		target: { versionCode: 11, versionName: "1.0.10" },
		production: false,
	});
	assert.throws(() => deriveTestVersions({ versionCode: 9, versionName: "1.0" }), /major\.minor\.patch/);
	assert.throws(() => deriveTestVersions({ versionCode: 9, versionName: "1.0.8-rc" }), /major\.minor\.patch/);
	assert.throws(() => deriveTestVersions({ versionCode: 0, versionName: "1.0.8" }), /positive integer/);
});

test("delivery defaults to the project version and an override stays explicit", () => {
	const repo = "C:\\repo";
	const auto = deliveryApkFor({ repo, versionName: "1.0.8" });
	assert.equal(auto, join(repo, ".alma", "mobile-delivery", "PiDeck-Mobile-1.0.8-debug.apk"));
	assert.deepEqual(resolveDelivery({ repo, versionName: "1.0.8" }), {
		path: auto,
		auto,
		overridden: false,
	});
	const override = resolveDelivery({ repo, versionName: "1.0.8", override: "D:\\apks\\custom.apk" });
	assert.equal(override.overridden, true);
	assert.equal(override.auto, auto);
});

test("an APK must carry the project package, version and a hash", () => {
	const project = { versionCode: 9, versionName: "1.0.8" };
	const good = { packageName: "com.pideck.mobile", versionCode: 9, versionName: "1.0.8", sha256: "a".repeat(64) };
	assert.deepEqual(deliveryMismatch({ apk: good, project, packageName: "com.pideck.mobile" }), []);
	assert.match(
		deliveryMismatch({
			apk: { ...good, versionCode: 8, versionName: "1.0.7" },
			project,
			packageName: "com.pideck.mobile",
		}).join("; "),
		/versionCode 8 != project 9; versionName 1\.0\.7 != project 1\.0\.8/,
	);
});

test("snapshot restores generated directories and existing files byte for byte", () => {
	const root = mkdtempSync(join(tmpdir(), "updater-snapshot-"));
	try {
		const gradle = join(root, "build.gradle");
		const dist = join(root, "dist");
		const apk = join(root, "app-debug.apk");
		writeFileSync(gradle, GRADLE);
		mkdirSync(join(dist, "assets"), { recursive: true });
		writeFileSync(join(dist, "index.html"), "<html>original</html>");
		writeFileSync(join(dist, "assets", "app.js"), "original-bundle");
		const apkBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x10]);
		writeFileSync(apk, apkBytes);
		const gradleSha = sha256File(gradle);
		const apkSha = sha256File(apk);

		const snapshot = new PathSnapshot(join(root, "backup")).add("gradle", gradle).add("dist", dist).add("apk", apk).capture();

		// A run rewrites every target and leaves a stale extra file behind.
		writeFileSync(gradle, GRADLE.replace("1.0.8", "1.0.9"));
		rmSync(join(dist, "assets"), { recursive: true, force: true });
		writeFileSync(join(dist, "index.html"), "<html>testfeed</html>");
		writeFileSync(join(dist, "stale.js"), "leaked");
		writeFileSync(apk, "rebuilt in a different session");

		snapshot.restore();

		assert.equal(sha256File(gradle), gradleSha);
		assert.equal(readFileSync(join(dist, "index.html"), "utf8"), "<html>original</html>");
		assert.equal(readFileSync(join(dist, "assets", "app.js"), "utf8"), "original-bundle");
		assert.equal(existsSync(join(dist, "stale.js")), false);
		assert.equal(sha256File(apk), apkSha);
		assert.deepEqual(readFileSync(apk), apkBytes);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("snapshot removes a path the run created where nothing existed before", () => {
	const root = mkdtempSync(join(tmpdir(), "updater-snapshot-missing-"));
	try {
		const target = join(root, "dist");
		const snapshot = new PathSnapshot(join(root, "backup")).add("dist", target).capture();
		mkdirSync(target, { recursive: true });
		writeFileSync(join(target, "index.html"), "created by run");
		snapshot.restore();
		assert.equal(existsSync(target), false, "path should be gone");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
