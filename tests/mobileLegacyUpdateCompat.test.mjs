// tests/mobileLegacyUpdateCompat.test.mjs
// 旧客户端兼容桥：默认清单地址、mobile-release 发布后同步桌面 latest、
// 桌面 release 在资产上传后镜像 mobile-stable 清单，以及两处共用的严格校验器。
// 这里只验证接线与契约，不触发任何真实发布。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const MOBILE_WORKFLOW = ".github/workflows/mobile-release.yml";
const DESKTOP_WORKFLOW = ".github/workflows/release.yml";
const CONFIG = "mobile-capacitor/src/updates/config.ts";
const CHECKER = "mobile-capacitor/src/updates/tools/checkMobileStableManifest.mjs";
const MAKE_MANIFEST = "mobile-capacitor/src/updates/tools/makeUpdateManifest.mjs";
const UPDATES = "mobile-capacitor/UPDATES.md";
const ACCEPTANCE = "mobile-capacitor/ACCEPTANCE.md";

const STABLE_URL = "https://github.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json";
const LEGACY_URL = "https://github.com/ayuayue/PiDeck/releases/latest/download/pideck-mobile-update.json";
const APK_URL = "https://github.com/ayuayue/PiDeck/releases/download/mobile-v1.0.5/PiDeck-Mobile-1.0.5.apk";

const mobileSource = readFileSync(MOBILE_WORKFLOW, "utf8");
const desktopSource = readFileSync(DESKTOP_WORKFLOW, "utf8");

function nodeBlocks(source) {
	return [...source.matchAll(/node <<'NODE'\n([\s\S]*?)\n\s*NODE/g)].map((match) => match[1]);
}

function runNodeBlock(block, env) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-compat-block-"));
	try {
		const file = join(dir, "block.cjs");
		writeFileSync(file, block);
		return spawnSync(process.execPath, [file], {
			encoding: "utf8",
			env: { ...process.env, ...env },
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function withJsonFile(value, fn) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-compat-manifest-"));
	try {
		const file = join(dir, "pideck-mobile-update.json");
		writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
		return fn(file);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function runChecker(value, extraArgs = []) {
	return withJsonFile(value, (file) => spawnSync(process.execPath, [CHECKER, file, ...extraArgs], { encoding: "utf8" }));
}

function stableManifest(android = {}, root = {}) {
	return {
		schema: 1,
		appId: "com.pideck.mobile",
		channel: "stable",
		android: {
			versionName: "1.0.5",
			versionCode: 6,
			url: APK_URL,
			sha256: "a".repeat(64),
			size: 1024,
			...android,
		},
		...root,
	};
}

function stepSlice(source, name, endMarker) {
	const start = source.indexOf(`- name: ${name}`);
	assert.ok(start >= 0, `缺少步骤 ${name}`);
	const end = endMarker === undefined ? source.length : source.indexOf(endMarker, start);
	assert.ok(end > start, `步骤 ${name} 的结束标记不存在`);
	return source.slice(start, end);
}

function escapeRegExp(raw) {
	return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("客户端默认更新源固定到 mobile-stable，不再依赖桌面 latest", () => {
	const config = loadTsCommonJs(CONFIG);
	assert.equal(config.DEFAULT_UPDATE_MANIFEST, STABLE_URL);
	assert.equal(config.buildUpdateFeed().manifestUrl, STABLE_URL);
	assert.equal(config.buildUpdateFeed({ manifestUrl: STABLE_URL }).manifestUrl, STABLE_URL);
	const source = readFileSync(CONFIG, "utf8");
	const defaultAt = source.indexOf("export const DEFAULT_UPDATE_MANIFEST =");
	const defaultBlock = source.slice(defaultAt, source.indexOf(";", defaultAt));
	assert.match(defaultBlock, /mobile-stable\/pideck-mobile-update\.json/, "默认常量必须指向 mobile-stable");
	assert.doesNotMatch(defaultBlock, /releases\/latest\//, "默认常量不能回到桌面 latest");
});

test("兼容清单校验器接受 canonical stable 清单并支持版本断言", () => {
	const result = runChecker(stableManifest(), ["--version-name", "1.0.5", "--version-code", "6"]);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /ok: .* android 1\.0\.5 \(6\)/);

	const mismatch = runChecker(stableManifest(), ["--version-name", "1.0.6", "--version-code", "7"]);
	assert.equal(mismatch.status, 1);
	assert.match(mismatch.stderr, /expected 1\.0\.6/);
	assert.match(mismatch.stderr, /expected 7/);
});

test("兼容清单校验器接受发布工具生成的真实清单", () => {
	const dir = mkdtempSync(join(tmpdir(), "pideck-compat-generated-"));
	try {
		const apk = join(dir, "PiDeck-Mobile-1.0.5.apk");
		writeFileSync(apk, "apk-bytes");
		const out = join(dir, "pideck-mobile-update.json");
		const generated = spawnSync(process.execPath, [MAKE_MANIFEST, "--apk", apk, "--version-name", "1.0.5", "--version-code", "6", "--apk-url", APK_URL, "--out", out], { encoding: "utf8" });
		assert.equal(generated.status, 0, generated.stderr);
		const result = runChecker(readFileSync(out, "utf8"), ["--version-name", "1.0.5", "--version-code", "6"]);
		assert.equal(result.status, 0, result.stderr);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("兼容清单校验器拒绝错误 appId/channel/schema 与缺失 android", () => {
	const rootCases = [
		[{ appId: "com.example.mobile" }, /appId must be com\.pideck\.mobile/],
		[{ channel: "beta" }, /channel must be stable/],
		[{ schema: 2 }, /schema must be 1/],
	];
	for (const [root, pattern] of rootCases) {
		const result = runChecker(stableManifest({}, root));
		assert.equal(result.status, 1, JSON.stringify(root));
		assert.match(result.stderr, pattern);
	}

	const noAndroid = runChecker({ schema: 1, appId: "com.pideck.mobile", channel: "stable" });
	assert.equal(noAndroid.status, 1);
	assert.match(noAndroid.stderr, /android must be an object/);
});

test("兼容清单校验器拒绝旧 latest URL、其他 tag/仓库、坏哈希和大小", () => {
	const androidCases = [
		["旧 latest 地址", { url: LEGACY_URL }, /android\.url must be .*mobile-v1\.0\.5/],
		["其他版本 tag", { url: "https://github.com/ayuayue/PiDeck/releases/download/mobile-v1.0.6/PiDeck-Mobile-1.0.6.apk" }, /android\.url must be/],
		["其他仓库", { url: "https://github.com/evil/PiDeck/releases/download/mobile-v1.0.5/PiDeck-Mobile-1.0.5.apk" }, /android\.url must be/],
		["不可信主机", { url: "https://example.com/PiDeck-Mobile-1.0.5.apk" }, /android\.url must be/],
		["短哈希", { sha256: "abc" }, /sha256 must be 64 lowercase hex/],
		["大写哈希", { sha256: "A".repeat(64) }, /sha256 must be 64 lowercase hex/],
		["零大小", { size: 0 }, /size must be an integer/],
		["负大小", { size: -1 }, /size must be an integer/],
		["坏版本号", { versionName: "1.0.5-beta" }, /versionName must look like/],
		["坏 versionCode", { versionCode: 0 }, /versionCode must be an integer/],
	];
	for (const [label, android, pattern] of androidCases) {
		const result = runChecker(stableManifest(android));
		assert.equal(result.status, 1, label);
		assert.match(result.stderr, pattern, label);
	}

	const invalidJson = runChecker("{");
	assert.equal(invalidJson.status, 1);
	assert.match(invalidJson.stderr, /cannot read/);
});

test("mobile release 在 stable 清单发布后同步到当前桌面 latest", () => {
	const publish = mobileSource.indexOf("Publish stable manifest last");
	const verify = mobileSource.indexOf("Verify stable manifest URL");
	const mirror = mobileSource.indexOf("- name: Mirror stable manifest to latest desktop release (legacy clients)");
	const cleanup = mobileSource.indexOf("- name: Remove signing material");
	assert.ok(publish >= 0 && publish < verify, "stable 清单必须先发布再验证");
	assert.ok(verify < mirror, "兼容同步必须排在 stable URL 验证之后");
	assert.ok(cleanup > mirror, "兼容同步必须在清理签名材料之前");

	const block = stepSlice(mobileSource, "Mirror stable manifest to latest desktop release (legacy clients)", "- name: Remove signing material");
	assert.match(block, /gh api "repos\/\$\{GH_REPO\}\/releases\/latest"/);
	assert.doesNotMatch(block, /^\s*gh release view latest/m, "latest 是别名，不能当 tag 名查询");
	assert.match(block, /tag === "mobile-stable"/);
	assert.match(block, /tag\.startsWith\("mobile-v"\)/);
	assert.ok(block.includes("/^v\\d+\\.\\d+\\.\\d+$/.test(tag)"), "必须限定桌面 vX.Y.Z tag");
	assert.match(block, /draft !== false \|\| release\.prerelease !== false/);
	assert.match(block, /缺少桌面 Release 或状态不确定/);
	assert.doesNotMatch(block, /没有已发布的桌面 Release[^\n]*跳过/, "latest 缺失必须失败而不是跳过");
	assert.match(block, /checkMobileStableManifest\.mjs "\$MANIFEST"/);
	assert.match(block, /--version-name "\$VERSION_NAME" --version-code "\$VERSION_CODE"/);

	// 只改已有 Release 的资产，不创建/替换 Release。
	assert.match(block, /gh release upload "\$LATEST_TAG" "\$MANIFEST" --clobber --repo "\$GH_REPO"/);
	assert.doesNotMatch(block, /gh release (?:create|edit)/);
	assert.match(block, /cmp -s "\$MANIFEST" "\$RUNNER_TEMP\/legacy-alias\/\$\{STABLE_ASSET\}"/);
	assert.match(block, /RECHECK_TAG/);
	assert.match(block, /mv "\$RUNNER_TEMP\/latest-recheck\.json" "\$RUNNER_TEMP\/latest-release\.json"/);
	assert.match(block, /for round in 1 2 3/);
});

test("latest tag 校验器：桌面正式版通过，mobile/草稿/预发布失败", () => {
	const block = nodeBlocks(mobileSource).find((item) => item.includes("LATEST_JSON"));
	assert.ok(block, "找不到 latest release 校验 heredoc");

	const cases = [
		[{ tag_name: "v1.2.3", draft: false, prerelease: false }, 0, "v1.2.3", null],
		[{ tag_name: "mobile-stable", draft: false, prerelease: false }, 1, null, /移动通道/],
		[{ tag_name: "mobile-v1.0.5", draft: false, prerelease: false }, 1, null, /移动通道/],
		[{ tag_name: "v1.2.3-beta.1", draft: false, prerelease: false }, 1, null, /不是桌面正式版本/],
		[{ tag_name: "release-1.2.3", draft: false, prerelease: false }, 1, null, /不是桌面正式版本/],
		[{ tag_name: "v1.2.3", draft: true, prerelease: false }, 1, null, /状态不确定/],
		[{ tag_name: "v1.2.3", draft: false, prerelease: true }, 1, null, /状态不确定/],
		[{ tag_name: "v1.2.3" }, 1, null, /状态不确定/],
		[{}, 1, null, /不是桌面正式版本/],
	];
	for (const [release, status, stdout, stderr] of cases) {
		const result = withJsonFile(release, (file) => runNodeBlock(block, { LATEST_JSON: file }));
		assert.equal(result.status, status, JSON.stringify(release));
		if (stdout !== null) assert.equal(result.stdout, stdout);
		if (stderr !== null) assert.match(result.stderr, stderr);
	}

	const invalidJson = withJsonFile("{", (file) => runNodeBlock(block, { LATEST_JSON: file }));
	assert.equal(invalidJson.status, 1);
	assert.match(invalidJson.stderr, /不是合法 JSON/);
});

test("desktop release 在 stable 资产上传后镜像 mobile-stable 清单", () => {
	const jobStart = desktopSource.indexOf("  build-release:");
	const jobEnd = desktopSource.indexOf("  merge-mac-update-manifest:");
	assert.ok(jobStart >= 0 && jobEnd > jobStart, "找不到 build-release job");
	const buildJob = desktopSource.slice(jobStart, jobEnd);
	const mirrorName = "Mirror mobile-stable manifest for legacy clients";
	assert.equal(buildJob.split(`- name: ${mirrorName}`).length - 1, 1, "兼容步骤只允许出现一次（windows matrix job）");
	const assets = buildJob.indexOf("- name: Upload release assets");
	const prompt = buildJob.indexOf("- name: Upload prompt-library assets");
	const mirror = buildJob.indexOf(`- name: ${mirrorName}`);
	assert.ok(assets >= 0 && assets < mirror, "兼容步骤必须在上传 release 资产之后");
	assert.ok(prompt >= 0 && prompt < mirror, "兼容步骤必须在上传提示词库资产之后");

	const block = stepSlice(buildJob, mirrorName);
	assert.match(block, /if: matrix\.platform == 'windows' && needs\.resolve-version\.outputs\.prerelease != 'true'/);
	assert.match(block, /STABLE_MANIFEST_URL: https:\/\/github\.com\/ayuayue\/PiDeck\/releases\/download\/mobile-stable\/pideck-mobile-update\.json/);
	assert.match(block, /GH_TOKEN: \$\{\{ secrets\.RELEASE_PAT \}\}/);
	assert.match(block, /curl [^\n]*-w '%\{http_code\}'/);
	assert.match(block, /if \[ "\$status" = "404" \]; then[\s\S]*?exit 0/);
	assert.match(block, /::notice::mobile-stable 尚无 update manifest（HTTP 404）[^\n]*跳过/);
	assert.match(block, /if \[ "\$status" != "200" \]; then[\s\S]*?exit 1/);
	assert.match(block, /checkMobileStableManifest\.mjs "\$MANIFEST"/);
	assert.match(block, /gh release upload "\$TAG" "\$MANIFEST" --clobber --repo "\$REPO"/);
	assert.match(block, /gh release download "\$TAG" --pattern "pideck-mobile-update\.json"/);
	assert.match(block, /cmp -s "\$MANIFEST" "\$MANIFEST_DIR\/verify\/pideck-mobile-update\.json"/);
	assert.match(block, /cp "\$MANIFEST_DIR\/recheck\.json" "\$MANIFEST"/);
	assert.match(block, /for round in 1 2 3/);
	assert.doesNotMatch(block, /gh release (?:create|edit)/);
	assert.doesNotMatch(block, /gh release upload[^\n]*mobile-stable/, "不能改写移动 stable Release");
});

test("desktop finalize 在 latest 提升后复核 mobile-stable 清单", () => {
	const jobStart = desktopSource.indexOf("  finalize-release:");
	assert.ok(jobStart > 0, "找不到 finalize-release job");
	const job = desktopSource.slice(jobStart);

	const promote = job.indexOf("- name: Set latest pointer and verify");
	const syncName = "Re-sync mobile-stable manifest onto promoted latest";
	const sync = job.indexOf(`- name: ${syncName}`);
	assert.ok(promote > 0, "缺少 latest 指针步骤");
	assert.equal(job.split(`- name: ${syncName}`).length - 1, 1, "收尾同步只允许出现一次");
	assert.ok(sync > promote, "收尾同步必须排在 Set latest pointer and verify 之后");

	const block = stepSlice(job, syncName);
	// 只有 stable 通道会抢 latest；dev/预发布绝不能碰兼容清单，移动 tag 也不进这条流水线。
	assert.match(block, /if: needs\.resolve-version\.outputs\.prerelease != 'true'/);
	assert.match(block, /STABLE_MANIFEST_URL: https:\/\/github\.com\/ayuayue\/PiDeck\/releases\/download\/mobile-stable\/pideck-mobile-update\.json/);
	assert.match(block, /GH_TOKEN: \$\{\{ secrets\.RELEASE_PAT \}\}/);

	// 404 = 移动稳定通道尚未发布，明确跳过；其他非 200 一律失败。
	assert.match(block, /curl [^\n]*-w '%\{http_code\}'/);
	assert.match(block, /if \[ "\$status" = "404" \]; then[\s\S]*?exit 0/);
	assert.match(block, /::notice::mobile-stable 尚无 update manifest（HTTP 404）[^\n]*跳过/);
	assert.match(block, /if \[ "\$status" != "200" \]; then[\s\S]*?exit 1/);

	// 200 时必须走仓库里的严格校验器，不能把未校验的字节传进 latest。
	assert.match(block, /node "\$CHECKER" "\$MANIFEST"/);
	assert.match(block, /CHECKER="mobile-capacitor\/src\/updates\/tools\/checkMobileStableManifest\.mjs"/);
	assert.match(block, /if \[ ! -f "\$CHECKER" \]; then[\s\S]*?exit 1/);
	const checkout = job.slice(0, promote);
	assert.match(checkout, /- name: Checkout repository\n\s+uses: actions\/checkout@v4/);
	assert.match(checkout, /ref: \$\{\{ needs\.resolve-version\.outputs\.ref \|\| '' \}\}/);

	// 只覆盖本 Release 的资产，并按下载字节复核。
	assert.match(block, /gh release upload "\$TAG" "\$MANIFEST" --clobber --repo "\$REPO"/);
	assert.match(block, /gh release download "\$TAG" --pattern "pideck-mobile-update\.json"/);
	assert.match(block, /cmp -s "\$MANIFEST" "\$VERIFY_DIR\/pideck-mobile-update\.json"/);
	assert.match(block, /for round in 1 2 3/);
	assert.match(block, /cp "\$MANIFEST_DIR\/recheck\.json" "\$MANIFEST"/);
	assert.doesNotMatch(block, /gh release (?:create|edit)/);
	assert.doesNotMatch(block, /--latest/);
	assert.doesNotMatch(block, /gh release [a-z]+[^\n]*mobile-stable/, "不能改写移动 stable Release");

	// 同步期间 latest 若被别的 Release 抢走，兼容清单不再被旧客户端读取，必须失败。
	const latestCheck = block.indexOf('gh api "repos/${REPO}/releases/latest"');
	assert.ok(latestCheck > block.indexOf("gh release upload"), "必须在上传之后复查 latest 指针");
	assert.ok(latestCheck > block.indexOf("gh release download"), "必须按下载字节复核后再确认 latest");
	assert.match(block, /if \[ "\$actual" != "\$TAG" \]; then[\s\S]*?exit 1/);
});

test("文档说明新默认地址、兼容桥和仍为 404 的生产状态", () => {
	const updates = readFileSync(UPDATES, "utf8");
	const acceptance = readFileSync(ACCEPTANCE, "utf8");
	const stableUrl = new RegExp(escapeRegExp(STABLE_URL));

	for (const [name, doc] of [
		["UPDATES.md", updates],
		["ACCEPTANCE.md", acceptance],
	]) {
		assert.match(doc, stableUrl, `${name} 必须写明新的默认清单地址`);
		assert.match(doc, /旧客户端/, `${name} 必须说明旧客户端兼容`);
		assert.match(doc, /404/, `${name} 必须说明当前生产状态仍是 404`);
	}
	assert.match(updates, /兼容/);
	assert.match(updates, /1\.0\.4/);
	assert.match(updates, /secrets?/i);
	assert.match(updates, /手动|人工/);
	assert.match(acceptance, /未在 GitHub Actions 实际运行/);
	assert.match(acceptance, /兼容桥|兼容/);
});
