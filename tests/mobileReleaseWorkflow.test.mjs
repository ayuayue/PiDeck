import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

/**
 * mobile-stable 发布通道的接线守卫。
 *
 * 这条 workflow 会发布真实 APK 和更新清单，但无法在单测里连 GitHub 跑一遍；
 * 这里只锁定「错了会静默放出错误更新」的结构契约：
 *   - 只能手动 dispatch，且只能从 main 跑；
 *   - 签名 secret 缺一即失败，绝不回退 debug/自签名；
 *   - APK 先发到不可变 mobile-v<version>，stable 清单最后才 upsert；
 *   - manifest 里的 APK URL 只能是固定的 GitHub Release 地址。
 */
const WORKFLOW = ".github/workflows/mobile-release.yml";
const source = readFileSync(WORKFLOW, "utf8");

/**
 * workflow 把 keytool/apksigner/aapt 的解析器写成 heredoc 落到 $RUNNER_TEMP，
 * 这里抽出同一段源码直接执行：断言的是「真的解析出什么」，不是「YAML 里写了什么」。
 */
const verifierSource = (() => {
	const blocks = [...source.matchAll(/cat > "\$RUNNER_TEMP\/mobile-release\/verifyArtifacts\.cjs" <<'NODE'\n([\s\S]*?)\n\s*NODE/g)];
	assert.equal(blocks.length, 1, `应只有一个 verifyArtifacts.cjs heredoc，实际 ${blocks.length} 个`);
	return blocks[0][1];
})();

const workspace = mkdtempSync(join(tmpdir(), "pideck-mobile-release-"));
after(() => rmSync(workspace, { recursive: true, force: true }));

const VERIFIER = join(workspace, "verifyArtifacts.cjs");
writeFileSync(VERIFIER, verifierSource);

function fixture(name, content) {
	const file = join(workspace, name);
	writeFileSync(file, content);
	return file;
}

function runVerifier(args) {
	return spawnSync(process.execPath, [VERIFIER, ...args], { encoding: "utf8" });
}

function assertPass(result) {
	assert.equal(result.status, 0, `校验器应通过，实际退出码 ${result.status}：${result.stderr}`);
}

function assertFail(result, pattern) {
	assert.equal(result.status, 1, `校验器应 fail-closed，实际退出码 ${result.status}`);
	assert.match(result.stderr, pattern);
}

// 真实样本：2026-12-15 本机 build-tools 36.0.0 对 .alma/mobile-delivery 里的 APK 执行
// `apksigner verify --verbose --print-certs` / `aapt dump badging`，签名方是 Android 标准
// debug keystore（公开材料，非发布密钥）。一个 Signer 会打 5 行 digest，只有
// `certificate SHA-256 digest` 是证书指纹，其余是 SHA-1/MD5 与公钥 digest。
const CERTSHA = "582fde9d25bf88b20244bdbe101b455b834b87c61de9bcf161095b64a05b4060";
const OTHER_SHA = "ab".repeat(32);
const APKSIGNER_LOG = [
	"Verifies",
	"Verified using v1 scheme (JAR signing): false",
	"Verified using v2 scheme (APK Signature Scheme v2): true",
	"Verified using v3 scheme (APK Signature Scheme v3): false",
	"Verified using v3.1 scheme (APK Signature Scheme v3.1): false",
	"Verified using v4 scheme (APK Signature Scheme v4): false",
	"Verified for SourceStamp: false",
	"Number of signers: 1",
	"Signer #1 certificate DN: C=US, O=Android, CN=Android Debug",
	`Signer #1 certificate SHA-256 digest: ${CERTSHA}`,
	"Signer #1 certificate SHA-1 digest: 579135c9f5a3d1b6b3eff3239de38bf5ba136732",
	"Signer #1 certificate MD5 digest: 8ddaa130643ef097dae6b5ffce0682be",
	"Signer #1 key algorithm: RSA",
	"Signer #1 key size (bits): 2048",
	"Signer #1 public key SHA-256 digest: 0173a0ee12fd620738cdf5536da7e42e60ffe9e22371b1d0af993bd903eabc66",
	"Signer #1 public key SHA-1 digest: 99bbf4fb99e6c2214e4cbd092b79200b52a51a09",
	"Signer #1 public key MD5 digest: 74c29e5ecadc0cc4276e351f38ffa08d",
	"",
].join("\n");
const BADGING_LINE = "package: name='com.pideck.mobile' versionCode='1' versionName='1.0' platformBuildVersionName='17' platformBuildVersionCode='37' compileSdkVersion='37' compileSdkVersionCodename='17'";

// 真实 JDK 21 `keytool -list -v` 英文输出：指纹标签是 `SHA256:`（不是
// `Certificate fingerprint (SHA-256):`），指纹是冒号分隔的大写十六进制；
// CI 里别的行（含 JAVA_TOOL_OPTIONS 噪声）不能干扰解析。
const DEBUG_CERT_SHA256 = "05:A7:99:E6:BB:29:1A:FC:94:60:86:64:5B:41:CC:7A:2D:B1:DB:B0:5D:9F:C7:76:2D:5C:B4:68:8C:DC:ED:FF";
const KEYTOOL_LOG = [
	"Picked up JAVA_TOOL_OPTIONS: -Dfile.encoding=UTF-8",
	"Keystore type: JKS",
	"Your keystore contains 1 entry",
	"Alias name: androiddebugkey",
	"Entry type: PrivateKeyEntry",
	"Certificate chain length: 1",
	"Certificate[1]:",
	"Owner: C=US, O=Android, CN=Android Debug",
	"Certificate fingerprints:",
	"\t SHA1: 2D:32:CF:6F:9A:8B:4E:6A:0C:4F:2F:8E:0C:6B:0A:1D:2E:5F:3C:4B",
	`\t SHA256: ${DEBUG_CERT_SHA256}`,
	"Signature algorithm name: SHA256withRSA",
	"Subject Public Key Algorithm: 2048-bit RSA key",
	"",
].join("\n");

function indexOf(stepName) {
	const index = source.indexOf(stepName);
	assert.ok(index >= 0, `workflow 缺少步骤: ${stepName}`);
	return index;
}

test("workflow 只能手动触发，且权限只在 workflow 级", () => {
	const triggerStart = source.indexOf("\non:") + 1;
	const triggerEnd = source.indexOf("\npermissions:", triggerStart);
	assert.ok(triggerStart > 0 && triggerEnd > triggerStart, "workflow 缺少 on/permissions 段");
	const trigger = source.slice(triggerStart, triggerEnd);
	const triggers = [...trigger.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]);
	assert.deepEqual(triggers, ["workflow_dispatch"]);
	assert.match(source, /^permissions:\n  contents: write$/m);
	assert.doesNotMatch(source, /^[ \t]+permissions:/m, "不能在 job 级另开 permissions，contents:write 只授 workflow 级");
	assert.match(source, /GITHUB_REF.*refs\/heads\/main/);
	assert.match(source, /GH_TOKEN: \$\{\{ github\.token \}\}/);
});

test("签名材料缺一即阻断，不回退 debug 或自签名", () => {
	const secrets = ["MOBILE_SIGNING_KEYSTORE_BASE64", "MOBILE_STORE_PASSWORD", "MOBILE_KEY_ALIAS", "MOBILE_KEY_PASSWORD", "MOBILE_EXPECTED_CERT_SHA256"];
	for (const name of secrets) {
		assert.match(source, new RegExp(`secrets\\.${name}`), `workflow 未读取 secret ${name}`);
		assert.match(source, new RegExp(`require_secret ${name} `), `workflow 未强制要求 secret ${name}`);
	}
	assert.match(source, /missing=1/);
	assert.match(source, /exit 1/);
	assert.match(source, /不会回退 debug 或自签名构建/);
	assert.doesNotMatch(source, /assembleDebug/);
	assert.doesNotMatch(source, /signingConfigs\.debug/);
});

test("版本名与 versionCode 必须和 build.gradle 完全一致", () => {
	assert.match(source, /mobile-capacitor\/android\/app\/build\.gradle/);
	assert.ok(source.includes('versionName\\s+"([^"]+)"'));
	assert.ok(source.includes("versionCode\\s+(\\d+)"));
	assert.match(source, /names\[0\] !== versionName/);
	assert.match(source, /codes\[0\] !== numericCode/);
	assert.match(source, /com\.pideck\.mobile/);
});

test("发布顺序：签名并复核 APK 后，先发不可变版本，stable 清单最后", () => {
	assert.ok(indexOf("Reject existing immutable tag or release") < indexOf("Build release APK"));
	assert.ok(indexOf("Sign and verify release APK") < indexOf("Re-verify APK and manifest"));
	assert.ok(indexOf("Re-verify APK and manifest") < indexOf("Create immutable versioned tag"));
	assert.ok(indexOf("Create immutable versioned tag") < indexOf("Publish immutable versioned APK release"));
	assert.ok(indexOf("Publish immutable versioned APK release") < indexOf("Verify versioned release asset"));
	assert.ok(indexOf("Verify versioned release asset") < indexOf("Publish stable manifest last"));
	assert.ok(indexOf("Publish stable manifest last") < indexOf("Verify stable manifest URL"));
});

test("不可变版本只发 APK，stable 只 upsert 清单", () => {
	const versioned = source.slice(indexOf("Publish immutable versioned APK release"), indexOf("Verify versioned release asset"));
	assert.match(versioned, /gh release create "\$TAG" "\$APK"/);
	assert.match(versioned, /--verify-tag/);
	assert.match(versioned, /--latest=false/);
	assert.doesNotMatch(versioned, /--clobber/, "不可变版本 Release 不允许覆盖资产");
	assert.match(source.slice(indexOf("Verify versioned release asset")), /release\.assets\.length !== 1/);

	const stable = source.slice(indexOf("Publish stable manifest last"), indexOf("Verify stable manifest URL"));
	assert.match(stable, /gh release create "\$STABLE_TAG" "\$MANIFEST"/);
	assert.match(stable, /--target "\$GITHUB_SHA"/);
	assert.match(stable, /gh release upload "\$STABLE_TAG" "\$MANIFEST" --clobber/);
	assert.match(stable, /gh release edit "\$STABLE_TAG" --latest=false/);
	assert.match(stable, /assets\.length !== 1/);
	assert.match(stable, /names\[0\] !== "pideck-mobile-update\.json"/);
	assert.match(source.slice(indexOf("Verify stable manifest URL")), /assets\.length !== 1/);
	assert.match(source, /STABLE_TAG: mobile-stable/);
	assert.match(source, /STABLE_ASSET: pideck-mobile-update\.json/);
});

test("tag/release 已存在时拒绝覆盖", () => {
	assert.match(source, /TAG="mobile-v\$\{VERSION_NAME\}"/);
	assert.match(source, /git ls-remote --exit-code --tags/);
	assert.match(source, /releases\/tags\/\$\{TAG\}/);
	assert.match(source, /不可变版本 Release 不允许覆盖/);
});

test("APK URL 固定指向 mobile-v<version> Release，禁止任意 URI", () => {
	assert.match(source, /releases\/download\/mobile-v\$\{VERSION_NAME\}\/PiDeck-Mobile-\$\{VERSION_NAME\}\.apk/);
	assert.match(source, /url\.protocol !== "https:" \|\| url\.hostname !== "github\.com" \|\| url\.port !== ""/);
	assert.match(source, /url\.pathname !== `\/ayuayue\/PiDeck\/releases\/download\/mobile-v\$\{versionName\}\/PiDeck-Mobile-\$\{versionName\}\.apk`/);
	assert.match(source, /APK URL 不允许 userinfo、query 或 fragment/);
});

test("构建走 Capacitor release 链路并复核包名、签名和清单", () => {
	assert.match(source, /npm --prefix mobile-capacitor ci/);
	assert.match(source, /npm --prefix mobile-capacitor run build/);
	assert.match(source, /cap sync android/);
	assert.match(source, /:app:assembleRelease/);
	assert.match(source, /zipalign/);
	assert.match(source, /apksigner" sign/);
	assert.match(source, /apksigner" verify --verbose --print-certs/);
	assert.match(source, /aapt" dump badging/);
	assert.match(source, /makeUpdateManifest\.mjs/);
	assert.match(source, /--verify "\$MANIFEST" --apk "\$APK"/);
	assert.match(source, /v2 scheme/);
	// 三处校验都必须跑 workflow 自己写下的解析器，不能委派给仓库里的另一个文件。
	const verifierCalls = source.match(/verifyArtifacts\.cjs" (?:keytool|apk) \\/g) ?? [];
	assert.equal(verifierCalls.length, 3, `keytool/apk 校验应各走内嵌解析器，实际 ${verifierCalls.length} 处`);
	assert.doesNotMatch(source, /verifyReleaseArtifacts\.mjs/);
});

test("workflow 内嵌的 Node 脚本语法有效", () => {
	const blocks = [...source.matchAll(/node <<'NODE'\n([\s\S]*?)\n\s*NODE/g)].map((match) => match[1]);
	assert.equal(blocks.length, 12, `应识别 12 个 Node heredoc，实际 ${blocks.length}`);
	for (const [index, block] of blocks.entries()) {
		assert.doesNotThrow(() => new Function(block), `第 ${index + 1} 个 Node heredoc 语法错误`);
	}
});

test("keytool 输出按 JDK 21 的 SHA256 标签解析，异常 fail-closed", () => {
	const log = fixture("keytool.txt", KEYTOOL_LOG);
	assertPass(runVerifier(["keytool", "--log", log, "--sha256", DEBUG_CERT_SHA256]));
	// secret 里的指纹可能不带冒号或小写，归一化后再比对。
	assertPass(runVerifier(["keytool", "--log", log, "--sha256", DEBUG_CERT_SHA256.replaceAll(":", "").toLowerCase()]));

	// 老 JDK 的标签也要认，否则本地复现和 CI 判定会不一致。
	const legacy = fixture("keytool-legacy.txt", KEYTOOL_LOG.replace(`\t SHA256: ${DEBUG_CERT_SHA256}`, `Certificate fingerprint (SHA-256): ${DEBUG_CERT_SHA256}`));
	assertPass(runVerifier(["keytool", "--log", legacy, "--sha256", DEBUG_CERT_SHA256]));

	const wrong = fixture("keytool-wrong.txt", KEYTOOL_LOG.replace(DEBUG_CERT_SHA256, OTHER_SHA));
	assertFail(runVerifier(["keytool", "--log", wrong, "--sha256", DEBUG_CERT_SHA256]), /证书指纹不匹配/);

	const trusted = fixture("keytool-trusted.txt", KEYTOOL_LOG.replace("Entry type: PrivateKeyEntry", "Entry type: trustedCertEntry"));
	assertFail(runVerifier(["keytool", "--log", trusted, "--sha256", DEBUG_CERT_SHA256]), /必须是 PrivateKeyEntry/);

	// 缺 Entry type 就无法确认 keystore 里只有目标私钥别名，不能默认放过。
	const noEntryType = fixture("keytool-no-entry-type.txt", KEYTOOL_LOG.replace("Entry type: PrivateKeyEntry\n", ""));
	assertFail(runVerifier(["keytool", "--log", noEntryType, "--sha256", DEBUG_CERT_SHA256]), /Entry type/);

	// 只有 SHA1、没有 SHA256 指纹：不能拿 SHA1 充数。
	const sha1Only = fixture("keytool-sha1-only.txt", KEYTOOL_LOG.replace(`\t SHA256: ${DEBUG_CERT_SHA256}\n`, ""));
	assertFail(runVerifier(["keytool", "--log", sha1Only, "--sha256", DEBUG_CERT_SHA256]), /找不到 SHA256 指纹行/);
});

test("apksigner 输出按 Signer 归并证书指纹，异常 fail-closed", () => {
	const log = fixture("apksigner.txt", APKSIGNER_LOG);
	const badging = fixture("badging.txt", `${BADGING_LINE}\n`);
	const apkArgs = ({ apksigner = log, badgingLog = badging, versionName = "1.0", versionCode = "1", sha256 = CERTSHA } = {}) => ["apk", "--apksigner-log", apksigner, "--badging", badgingLog, "--version-name", versionName, "--version-code", versionCode, "--app-id", "com.pideck.mobile", "--sha256", sha256];

	// 真实日志里一个 Signer 打了 5 行 digest，只能算 1 个签名者。
	assertPass(runVerifier(apkArgs()));
	// Windows 下抓的日志是 CRLF，行尾 `\r` 不能把字段吃掉。
	assertPass(runVerifier(apkArgs({ apksigner: fixture("apksigner-crlf.txt", APKSIGNER_LOG.replaceAll("\n", "\r\n")) })));
	// secret 里的指纹可能是冒号分隔的大写十六进制。
	assertPass(runVerifier(apkArgs({ sha256: CERTSHA.match(/../g).join(":").toUpperCase() })));

	const wrongFingerprint = fixture("apksigner-wrong.txt", APKSIGNER_LOG.replace(CERTSHA, OTHER_SHA));
	assertFail(runVerifier(apkArgs({ apksigner: wrongFingerprint })), /签名证书指纹不匹配/);

	const twoSigners = fixture("apksigner-two-signers.txt", APKSIGNER_LOG.replace("Number of signers: 1", "Number of signers: 2"));
	assertFail(runVerifier(apkArgs({ apksigner: twoSigners })), /只有一个签名者，实际 2 个/);

	// 声称 1 个签名者却出现 Signer #2 的证书指纹：按 2 个签名者拒绝。
	const twoDigests = fixture("apksigner-two-digests.txt", APKSIGNER_LOG.replace("Signer #1 key algorithm:", `Signer #2 certificate SHA-256 digest: ${OTHER_SHA}\nSigner #1 key algorithm:`));
	assertFail(runVerifier(apkArgs({ apksigner: twoDigests })), /应只有 1 个 Signer 的 certificate SHA-256 digest，实际 2 个/);

	// 只剩公钥 digest 时没有证书指纹可比，不能拿公钥 digest 冒充。
	const publicKeyOnly = fixture("apksigner-public-key-only.txt", APKSIGNER_LOG.replace(`Signer #1 certificate SHA-256 digest: ${CERTSHA}\n`, ""));
	assertFail(runVerifier(apkArgs({ apksigner: publicKeyOnly })), /应只有 1 个 Signer 的 certificate SHA-256 digest，实际 0 个/);

	const noV2 = fixture("apksigner-no-v2.txt", APKSIGNER_LOG.replace("(APK Signature Scheme v2): true", "(APK Signature Scheme v2): false"));
	assertFail(runVerifier(apkArgs({ apksigner: noV2 })), /没有 v2 签名/);

	const noSignerCount = fixture("apksigner-no-signer-count.txt", APKSIGNER_LOG.replace("Number of signers: 1\n", ""));
	assertFail(runVerifier(apkArgs({ apksigner: noSignerCount })), /缺少合法的 Number of signers/);

	const notVerifies = fixture("apksigner-not-verifies.txt", APKSIGNER_LOG.replace("Verifies\n", ""));
	assertFail(runVerifier(apkArgs({ apksigner: notVerifies })), /未报告 Verifies/);
});

test("aapt badging 精确比对包名与版本，不把点当通配符", () => {
	const apksigner = fixture("apksigner-for-badging.txt", APKSIGNER_LOG);
	const badgingArgs = (text, { versionName = "1.0", versionCode = "1" } = {}) => ["apk", "--apksigner-log", apksigner, "--badging", fixture("badging-case.txt", text), "--version-name", versionName, "--version-code", versionCode, "--app-id", "com.pideck.mobile", "--sha256", CERTSHA];

	assertPass(runVerifier(badgingArgs(`${BADGING_LINE}\n`)));

	// `com.pideck.mobileX` / `comXpideckXmobile` 在正则里都能被 `com.pideck.mobile` 匹配，必须字符串精确比较。
	assertFail(runVerifier(badgingArgs(`${BADGING_LINE.replace("name='com.pideck.mobile'", "name='com.pideck.mobileX'")}\n`)), /包名不符/);
	assertFail(runVerifier(badgingArgs(`${BADGING_LINE.replace("name='com.pideck.mobile'", "name='comXpideckXmobile'")}\n`)), /包名不符/);

	// 1.0.5 不能被 1.0.50 的正则放过。
	assertFail(runVerifier(badgingArgs(`${BADGING_LINE.replace("versionName='1.0'", "versionName='1.0.5'")}\n`, { versionName: "1.0.50" })), /versionName 不符/);

	// versionCode 11 不能被 1 的正则前缀匹配。
	assertFail(runVerifier(badgingArgs(`${BADGING_LINE.replace("versionCode='1'", "versionCode='11'")}\n`)), /versionCode 不符/);

	// 多个 package 行说不清校验的是哪个包。
	assertFail(runVerifier(badgingArgs(`${BADGING_LINE}\n${BADGING_LINE}\n`)), /恰好输出 1 行/);
});

test("桌面 finalize 只在 stable 通道、latest 确认后同步 mobile-stable 清单", () => {
	const desktop = readFileSync(".github/workflows/release.yml", "utf8");
	const jobStart = desktop.indexOf("  finalize-release:");
	assert.ok(jobStart > 0, "找不到桌面 finalize-release job");
	const job = desktop.slice(jobStart);

	const promote = job.indexOf("- name: Set latest pointer and verify");
	const sync = job.indexOf("- name: Re-sync mobile-stable manifest onto promoted latest");
	assert.ok(promote > 0, "缺少 latest 指针步骤");
	assert.ok(sync > promote, "兼容同步必须排在 latest 指针确认之后，否则仍会留旧清单窗口");

	const block = job.slice(sync);
	assert.match(block, /if: needs\.resolve-version\.outputs\.prerelease != 'true'/, "同步必须限定 stable 通道");
	assert.match(block, /STABLE_MANIFEST_URL: https:\/\/github\.com\/ayuayue\/PiDeck\/releases\/download\/mobile-stable\/pideck-mobile-update\.json/);
	assert.match(block, /gh api "repos\/\$\{REPO\}\/releases\/latest"/);
	// 桌面流水线只碰桌面 $TAG：不允许向 mobile-stable / mobile-v* 写任何东西。
	assert.doesNotMatch(block, /gh release [a-z]+[^\n]*mobile-stable/);
	for (const line of block.split("\n").filter((item) => /gh release/.test(item))) {
		assert.match(line, /\$TAG/, `桌面 finalizer 不应操作移动 tag: ${line.trim()}`);
	}
});

test("文档写明新地址、迁移限制和未发布状态", () => {
	const updates = readFileSync("mobile-capacitor/UPDATES.md", "utf8");
	assert.match(updates, /releases\/download\/mobile-stable\/pideck-mobile-update\.json/);
	assert.match(updates, /mobile-v<version>/);
	assert.match(updates, /MOBILE_EXPECTED_CERT_SHA256/);

	const acceptance = readFileSync("mobile-capacitor/ACCEPTANCE.md", "utf8");
	assert.match(acceptance, /mobile-stable/);
	assert.match(acceptance, /未在 GitHub Actions 实际运行/);
	assert.match(acceptance, /404/);
});
