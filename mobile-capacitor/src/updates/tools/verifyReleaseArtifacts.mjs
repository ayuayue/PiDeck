#!/usr/bin/env node
/**
 * 校验 Android 发布工具链的输出（keytool / apksigner / aapt）。
 *
 * 为什么不用 grep：这三个解析器原先都靠正则猜格式，错的方向却不一样 ——
 * keytool 期望 `Certificate fingerprint (SHA-256):`，而 JDK 21 实际输出
 * `SHA256:`，会「永远失败」；apksigner 数 `^Signer #` 行，但每个签名者会打印
 * 证书、公钥、算法等 8 行，实际签名者只有 1 个时会「永远失败」；aapt badging
 * 用 `grep` 且 `.` 未转义、整行未锚定，包名/版本号不对时仍可能通过，
 * 会把错版本发出去。这里把输出当结构化文本解析，并给出可定位的失败原因。
 *
 * 单元测试直接喂真实捕获的 JDK 21 / build-tools 36 输出。
 *
 * 用法：
 *   node verifyReleaseArtifacts.mjs keytool --log <keytool -list -v 输出> --sha256 <期望指纹>
 *   node verifyReleaseArtifacts.mjs apk --apksigner-log <apksigner verify --verbose --print-certs 输出> \
 *     --badging <aapt dump badging 输出> --version-name 1.0.5 --version-code 6 \
 *     --app-id com.pideck.mobile --sha256 <期望指纹>
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

export const DEFAULT_APP_ID = "com.pideck.mobile";
export const MAX_VERSION_CODE = 2_100_000_000;
const VERSION_NAME_PATTERN = /^\d{1,4}(?:\.\d{1,4}){0,3}$/;
const SIGNER_DN_LINE = /^[ \t]*Signer #(\d+) certificate DN:/gm;
const SIGNER_DIGEST_LINE = /^[ \t]*Signer #1 certificate SHA-256 digest:[ \t]*([0-9A-Fa-f:]+)[ \t]*$/m;

/** 接受冒号/空格分隔的指纹；不是 64 位 SHA-256 时返回 null。 */
export function normalizeSha256(raw) {
	const value = String(raw ?? "").replace(/[^0-9a-fA-F]/g, "").toLowerCase();
	return /^[0-9a-f]{64}$/.test(value) ? value : null;
}

/**
 * JDK 21 的 `-list -v` 输出：
 *   Entry type: PrivateKeyEntry
 *   Certificate fingerprints:
 *   	 SHA256: 05:A7:...
 * 老版本 JDK 的标签是 `Certificate fingerprint (SHA-256):`，两种都接受。
 * 指纹可能有多个（证书链），第一个是签名叶子证书。
 */
export function parseKeytoolOutput(text) {
	const entryTypes = [];
	for (const match of text.matchAll(/^[ \t]*Entry type:[ \t]*([A-Za-z]+)[ \t]*$/gm)) {
		entryTypes.push(match[1]);
	}
	const fingerprints = [];
	const pattern = /^[ \t]*(?:Certificate fingerprint \(SHA-256\)|SHA-?256)[ \t]*:[ \t]*([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){31})[ \t]*$/gm;
	for (const match of text.matchAll(pattern)) {
		const digest = normalizeSha256(match[1]);
		if (digest) fingerprints.push(digest);
	}
	return { entryTypes, fingerprints };
}

export function verifyKeytoolOutput(text, expectedRaw) {
	const problems = [];
	const expected = normalizeSha256(expectedRaw);
	if (!expected) {
		problems.push("MOBILE_EXPECTED_CERT_SHA256 必须是 64 位十六进制 SHA-256（可带冒号分隔）");
	}
	const { entryTypes, fingerprints } = parseKeytoolOutput(text);
	if (entryTypes.length !== 1) {
		problems.push(`keytool 输出中应恰好有 1 个 Entry type，实际 ${entryTypes.length} 个——无法确认 keystore 只含目标别名`);
	} else if (entryTypes[0] !== "PrivateKeyEntry") {
		problems.push(`keystore 别名必须是 PrivateKeyEntry，实际是 ${entryTypes[0]}`);
	}
	if (fingerprints.length === 0) {
		problems.push("keytool 输出中找不到 SHA-256 证书指纹（JDK 21 的标签是 SHA256:）");
	} else if (expected && fingerprints[0] !== expected) {
		problems.push(`签名证书指纹不匹配：期望 ${expected}，实际 ${fingerprints[0]}`);
	}
	return problems;
}

/**
 * apksigner `--verbose --print-certs` 的权威信息：
 *   Verifies
 *   Verified using v2 scheme (APK Signature Scheme v2): true
 *   Number of signers: 1
 *   Signer #1 certificate SHA-256 digest: ...
 * 不能用 `Signer #1` 行数当签名者数量：每个签名者会打印 8 行。
 */
export function parseApksignerOutput(text) {
	const v2 = text.match(/^[ \t]*Verified using v2 scheme \(APK Signature Scheme v2\):[ \t]*(true|false)[ \t]*$/m);
	const declared = text.match(/^[ \t]*Number of signers:[ \t]*(\d+)[ \t]*$/m);
	const signerIds = new Set();
	for (const match of text.matchAll(SIGNER_DN_LINE)) signerIds.add(match[1]);
	const digest = text.match(SIGNER_DIGEST_LINE);
	return {
		verifies: /^[ \t]*Verifies[ \t]*$/m.test(text),
		v2: v2 ? v2[1] === "true" : null,
		// 旧版 apksigner 没有 Number of signers 时才退回按签名者 DN 去重计数。
		signerCount: declared ? Number(declared[1]) : signerIds.size > 0 ? signerIds.size : null,
		signerSha256: digest ? normalizeSha256(digest[1]) : null,
	};
}

/**
 * aapt/aapt2 `dump badging` 的首行：
 *   package: name='com.pideck.mobile' versionCode='5' versionName='1.0.4' ...
 * 只认行首 `package: `，属性按单引号精确取值，避免 `.` 被当通配符。
 */
export function parseBadgingOutput(text) {
	const packages = [];
	for (const line of text.split(/\r?\n/)) {
		if (!line.startsWith("package: ")) continue;
		const attributes = {};
		for (const match of line.matchAll(/([A-Za-z][\w-]*)='([^']*)'/g)) {
			attributes[match[1]] = match[2];
		}
		packages.push({
			name: attributes.name ?? null,
			versionCode: attributes.versionCode ?? null,
			versionName: attributes.versionName ?? null,
		});
	}
	return { packages };
}

/** 返回全部问题（为空表示通过），便于 CI 一次列出所有错因。 */
export function verifyApkArtifacts({ apksigner, badging, expectedSha256, versionName, versionCode, appId = DEFAULT_APP_ID }) {
	const problems = [];
	if (!VERSION_NAME_PATTERN.test(String(versionName ?? ""))) {
		problems.push(`versionName 不符合 x.y.z 形式: ${versionName}`);
	}
	if (!/^\d+$/.test(String(versionCode ?? "")) || Number(versionCode) < 1 || Number(versionCode) > MAX_VERSION_CODE) {
		problems.push(`versionCode 必须是 1..${MAX_VERSION_CODE} 的整数: ${versionCode}`);
	}

	const signature = parseApksignerOutput(apksigner);
	if (!signature.verifies) problems.push("apksigner 未报告 Verifies：APK 验签失败");
	if (signature.v2 !== true) problems.push("APK 没有 v2 签名（Verified using v2 scheme ...: false 或缺失），Android 8+ 会拒绝安装");
	if (signature.signerCount === null) {
		problems.push("apksigner 输出缺少 Number of signers，无法确认签名者数量");
	} else if (signature.signerCount !== 1) {
		problems.push(`APK 必须只有一个签名者，实际 ${signature.signerCount} 个`);
	}
	const expected = normalizeSha256(expectedSha256);
	if (!expected) {
		problems.push("MOBILE_EXPECTED_CERT_SHA256 必须是 64 位十六进制 SHA-256（可带冒号分隔）");
	} else if (!signature.signerSha256) {
		problems.push("apksigner 输出缺少 Signer #1 certificate SHA-256 digest");
	} else if (signature.signerSha256 !== expected) {
		problems.push(`APK 签名证书指纹不匹配：期望 ${expected}，实际 ${signature.signerSha256}`);
	}

	const { packages } = parseBadgingOutput(badging);
	if (packages.length !== 1) {
		problems.push(`aapt badging 应恰好输出 1 行 package:，实际 ${packages.length} 行`);
	} else {
		const pkg = packages[0];
		if (pkg.name !== appId) problems.push(`APK 包名不符：期望 ${appId}，实际 ${pkg.name ?? "(缺失)"}`);
		if (pkg.versionCode !== String(versionCode)) problems.push(`APK versionCode 不符：期望 ${versionCode}，实际 ${pkg.versionCode ?? "(缺失)"}`);
		if (pkg.versionName !== String(versionName)) problems.push(`APK versionName 不符：期望 ${versionName}，实际 ${pkg.versionName ?? "(缺失)"}`);
	}
	return problems;
}

function fail(message) {
	process.stderr.write(`::error::${message}\n`);
	process.exit(1);
}

function readTextFile(file, label) {
	try {
		return readFileSync(file, "utf8");
	} catch (error) {
		fail(`无法读取 ${label}: ${file} (${error.message})`);
	}
}

function runKeytool(args) {
	const { values } = parseArgs({
		args,
		options: { log: { type: "string" }, sha256: { type: "string" } },
		strict: true,
	});
	if (!values.log || !values.sha256) fail("用法: verifyReleaseArtifacts.mjs keytool --log <输出文件> --sha256 <期望指纹>");
	const problems = verifyKeytoolOutput(readTextFile(values.log, "keytool 输出"), values.sha256);
	if (problems.length > 0) {
		for (const problem of problems) process.stderr.write(`::error::${problem}\n`);
		process.exit(1);
	}
	console.log(`keytool 校验通过: ${normalizeSha256(values.sha256)}`);
}

function runApk(args) {
	const { values } = parseArgs({
		args,
		options: {
			"apksigner-log": { type: "string" },
			badging: { type: "string" },
			"version-name": { type: "string" },
			"version-code": { type: "string" },
			"app-id": { type: "string" },
			sha256: { type: "string" },
		},
		strict: true,
	});
	if (!values["apksigner-log"] || !values.badging || !values["version-name"] || !values["version-code"] || !values.sha256) {
		fail("用法: verifyReleaseArtifacts.mjs apk --apksigner-log <文件> --badging <文件> --version-name <x.y.z> --version-code <n> --sha256 <期望指纹>");
	}
	const problems = verifyApkArtifacts({
		apksigner: readTextFile(values["apksigner-log"], "apksigner 输出"),
		badging: readTextFile(values.badging, "aapt badging 输出"),
		expectedSha256: values.sha256,
		versionName: values["version-name"],
		versionCode: values["version-code"],
		appId: values["app-id"] ?? DEFAULT_APP_ID,
	});
	if (problems.length > 0) {
		for (const problem of problems) process.stderr.write(`::error::${problem}\n`);
		process.exit(1);
	}
	console.log(`APK 校验通过: ${values["app-id"] ?? DEFAULT_APP_ID} ${values["version-name"]} (${values["version-code"]}), signers=1, sha256=${normalizeSha256(values.sha256)}`);
}

function main(argv) {
	const [command, ...rest] = argv;
	if (command === "keytool") return runKeytool(rest);
	if (command === "apk") return runApk(rest);
	fail(`未知子命令: ${command ?? "(空)"}；可用 keytool | apk`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		main(process.argv.slice(2));
	} catch (error) {
		fail(error.message);
	}
}
