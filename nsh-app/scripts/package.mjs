#!/usr/bin/env node
/**
 * PiDeck NSH 安装包构建脚本。
 *
 * NSH 的桌面包必须在目标系统上打包（Windows 只能在 Windows、macOS 只能在 macOS、
 * Linux 只能在 Linux）；本脚本负责在对应主机上调用 `nsh package`，补齐各平台
 * 原生安装包（Windows Inno Setup / macOS DMG+ZIP / Linux AppImage+DEB+TAR.GZ），
 * 处理签名与公证（复用仓库已有 Apple secrets），并把统一命名的产物写入输出目录。
 *
 * 用法：
 *   node scripts/package.mjs [--platform windows|macos|linux] [--arch x64|arm64]
 *                            [--version <semver>] [--build <n>] [--out <dir>]
 *                            [--require-signing] [--skip-installer] [--skip-appimage]
 *
 * 环境变量（CI 注入；本地可不设）：
 *   MAC_CSC_LINK / MAC_CSC_KEY_PASSWORD / MAC_CSC_NAME   macOS Developer ID (.p12，base64 或文件路径)
 *   APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID（或 MAC_TEAM_ID） 公证凭据
 *   WINDOWS_CSC_LINK / WINDOWS_CSC_KEY_PASSWORD         Windows 代码签名 (.pfx，base64 或文件路径，可选)
 *   PIDECK_NSH_REQUIRE_SIGNING=1                         macOS 必须成功 Developer ID 签名并公证
 *   PIDECK_NSH_PANIC_ABORT=1                            显式启用 release runner 的 panic=abort（省展开表但 Rust panic 会直接退出进程）
 *   NSH_BIN / NSH_APPIMAGETOOL / ISCC_PATH / SIGNTOOL_PATH  工具路径覆盖
 *   INNO_CHINESE_LANGUAGE_FILE                           覆盖随包简体中文 .isl 的本地绝对路径（默认随包资源；不联网下载）
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireRestartCapability } from "./updater.mjs";
import { checkNsh } from "./nsh-version.mjs";
import { localizeInnoScript, resolveChineseLanguageFile } from "./installer-languages.mjs";

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = JSON.parse(readFileSync(join(APP_DIR, "nsh.json"), "utf8"));
const APP_NAME = String(CONFIG.name || "PiDeck").trim();
const NSH_BIN = process.env.NSH_BIN || "nsh";

const USAGE = `PiDeck NSH 打包器

用法：node scripts/package.mjs [选项]

选项：
  --platform <windows|macos|linux>  目标平台（默认当前系统；NSH 只支持在目标系统本机打包）
  --arch <x64|arm64>                目标架构（默认当前系统架构）
  --version <semver>                应用版本（默认 nsh.json 的 version；支持 nsh-v1.2.3 / v1.2.3）
  --build <n>                       构建号（默认 nsh.json 的 build）
  --out <dir>                       产物输出目录（默认 nsh-app/dist）
  --require-signing                 macOS 强制 Developer ID 签名 + 公证；缺凭据提前失败
  --skip-installer                  Windows 跳过 Inno Setup 安装包（只出 zip）
  --skip-appimage                   Linux 跳过 AppImage（只出 tar.gz + deb）
  --help                            显示本说明
`;

function hostPlatform() {
	if (process.platform === "win32") return "windows";
	if (process.platform === "darwin") return "macos";
	if (process.platform === "linux") return "linux";
	throw new Error(`Unsupported host platform: ${process.platform}`);
}

function hostArch() {
	if (process.arch === "x64") return "x64";
	if (process.arch === "arm64") return "arm64";
	throw new Error(`Unsupported host architecture: ${process.arch}`);
}

function parseArgs(argv) {
	const opts = {
		platform: process.env.PIDECK_NSH_PLATFORM || hostPlatform(),
		arch: process.env.PIDECK_NSH_ARCH || hostArch(),
		version: process.env.PIDECK_NSH_VERSION || CONFIG.version || "1.0.0",
		build: process.env.PIDECK_NSH_BUILD || String(CONFIG.build ?? 1),
		out: process.env.PIDECK_NSH_OUT || join(APP_DIR, "dist"),
		requireSigning: /^(1|true|yes)$/i.test(process.env.PIDECK_NSH_REQUIRE_SIGNING || ""),
		skipInstaller: false,
		skipAppImage: false,
		help: false,
	};
	const take = (i) => {
		if (i + 1 >= argv.length) throw new Error(`${argv[i]} 缺少参数值`);
		return argv[i + 1];
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		switch (arg) {
			case "--platform":
				opts.platform = take(i);
				i++;
				break;
			case "--arch":
				opts.arch = take(i);
				i++;
				break;
			case "--version":
				opts.version = take(i);
				i++;
				break;
			case "--build":
				opts.build = take(i);
				i++;
				break;
			case "--out":
				opts.out = take(i);
				i++;
				break;
			case "--require-signing":
				opts.requireSigning = true;
				break;
			case "--skip-installer":
				opts.skipInstaller = true;
				break;
			case "--skip-appimage":
				opts.skipAppImage = true;
				break;
			case "-h":
			case "--help":
				opts.help = true;
				break;
			default:
				throw new Error(`未知参数：${arg}（用 --help 查看用法）`);
		}
	}
	return opts;
}

function normalizeVersion(raw) {
	let version = String(raw).trim();
	if (version.startsWith("nsh-v")) version = version.slice(5);
	else if (version.startsWith("v")) version = version.slice(1);
	if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
		throw new Error(`版本号必须是 semver（如 1.2.3 或 1.2.3-nsh.1），实际为：${raw}`);
	}
	return version;
}

const SECRET_ENV_NAMES = ["MAC_CSC_KEY_PASSWORD", "APPLE_APP_SPECIFIC_PASSWORD", "WINDOWS_CSC_KEY_PASSWORD"];

function redactArgs(args) {
	const secrets = SECRET_ENV_NAMES.map((name) => process.env[name]).filter((v) => typeof v === "string" && v.length >= 3);
	return args.map((arg) => (secrets.some((secret) => String(arg).includes(secret)) ? "***" : arg));
}

function formatCommand(command, args) {
	const shown = redactArgs(args).map((arg) => (/[\s"]/u.test(arg) ? JSON.stringify(arg) : arg));
	return [command, ...shown].join(" ");
}

function run(command, args = [], options = {}) {
	const { cwd = APP_DIR, env = process.env, capture = false, allowFailure = false, quiet = false } = options;
	if (!quiet) console.log(`\n$ ${formatCommand(command, args)}`);
	const result = spawnSync(command, args, {
		cwd,
		env,
		encoding: "utf8",
		stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
		maxBuffer: 64 * 1024 * 1024,
	});
	const stdout = result.stdout ?? "";
	const stderr = result.stderr ?? "";
	if (result.error) {
		if (allowFailure) return { ...result, stdout, stderr };
		if (result.error.code === "ENOENT") {
			throw new Error(`找不到命令 ${command}。`);
		}
		throw result.error;
	}
	if (result.status !== 0 && !allowFailure) {
		const detail = capture && (stdout.trim() || stderr.trim()) ? `\n${stdout}\n${stderr}` : "";
		throw new Error(`命令失败（退出码 ${result.status}）：${formatCommand(command, args)}${detail}`);
	}
	return { ...result, stdout, stderr };
}

function releaseBuildEnv() {
	// NSH 0.12 的 runner 用自定义 `runner` profile（lto=fat / codegen-units=1 / strip 已由 nsh 固定），
	// 默认 opt-level=3 且 panic=unwind；成员 crate 的 [profile.*] 会被忽略，只能用 cargo 的 profile 环境变量覆盖。
	// opt-level=z 体积优先且不影响 panic 行为；panic=abort 虽能把 exe 从 57.6 MB 压到 29.5 MB，但会让
	// Rust panic 直接退出进程（失去 NSH/nsh-core 的 catch_unwind 兜底），默认不开，显式设 PIDECK_NSH_PANIC_ABORT=1 才启用。
	const env = {
		...process.env,
		CARGO_PROFILE_RUNNER_OPT_LEVEL: "z",
	};
	if (/^(1|true|yes)$/i.test(process.env.PIDECK_NSH_PANIC_ABORT || "")) {
		env.CARGO_PROFILE_RUNNER_PANIC = "abort";
	}
	return env;
}

function runNshPackage(target, out, extraArgs = []) {
	requireRestartCapability(CONFIG.capabilities);
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	const args = [
		"package",
		"--target",
		target,
		"--app-version",
		opts.version,
		"--build",
		String(opts.build),
		"--out",
		out,
		...extraArgs,
	];
	run(NSH_BIN, args, { cwd: APP_DIR, env: releaseBuildEnv() });
}

function walkFiles(dir) {
	if (!existsSync(dir)) return [];
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...walkFiles(full));
		else if (entry.isFile()) files.push(full);
	}
	return files;
}

function findOneBySuffix(dir, suffix, label) {
	const matches = walkFiles(dir).filter((file) => file.endsWith(suffix));
	if (matches.length !== 1) {
		throw new Error(`在 ${dir} 中应恰好找到 1 个 ${label || suffix}，实际找到 ${matches.length} 个${matches.length ? `：${matches.map((f) => basename(f)).join(", ")}` : ""}`);
	}
	return matches[0];
}

function addArtifact(artifacts, source, filename) {
	mkdirSync(outDir, { recursive: true });
	const dest = join(outDir, filename);
	copyFileSync(source, dest);
	if (filename.endsWith(".AppImage")) chmodSync(dest, 0o755);
	artifacts.push(dest);
	return dest;
}

function sha256File(file) {
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function writeChecksums(artifacts) {
	const lines = artifacts
		.map((file) => `${sha256File(file)}  ${basename(file)}`)
		.sort((a, b) => a.localeCompare(b));
	const checksumPath = join(outDir, `SHA256SUMS-${opts.platform}-${opts.arch}.txt`);
	writeFileSync(checksumPath, `${lines.join("\n")}\n`, "utf8");
	return checksumPath;
}

/* ------------------------------------------------------------------ */
/* Windows                                                             */
/* ------------------------------------------------------------------ */

function findIscc() {
	const candidates = [];
	if (process.env.ISCC_PATH) candidates.push(process.env.ISCC_PATH);
	if (process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, "Programs", "Inno Setup 6", "ISCC.exe"));
	candidates.push(
		"C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
		"C:\\Program Files\\Inno Setup 6\\ISCC.exe",
	);
	for (const candidate of candidates) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	const where = spawnSync("where.exe", ["ISCC.exe"], { encoding: "utf8" });
	if (where.status === 0) {
		const match = where.stdout
			.split(/\r?\n/)
			.map((line) => line.trim())
			.find((line) => line && existsSync(line));
		if (match) return match;
	}
	return null;
}

function compileInnoInstaller(stageDir, issPath) {
	const iscc = findIscc();
	if (!iscc) {
		throw new Error(
			"未找到 Inno Setup 6（ISCC.exe）。Windows 安装包需要先安装：winget install JRSoftware.InnoSetup，或 choco install innosetup -y；本地仅验证可加 --skip-installer。",
		);
	}
	const chineseMessagesFile = resolveChineseLanguageFile(iscc, {
		override: process.env.INNO_CHINESE_LANGUAGE_FILE?.trim(),
		exists: (file) => existsSync(file) && statSync(file).isFile(),
	});
	const script = localizeInnoScript(readFileSync(issPath, "utf8"), chineseMessagesFile);
	// Inno Setup 6 detects UTF-8 reliably with a BOM, including non-ASCII resource paths.
	writeFileSync(issPath, `\uFEFF${script.replace(/^\uFEFF/u, "")}`, "utf8");
	run(iscc, ["/O.", basename(issPath)], { cwd: stageDir });
}

function resolveWindowsCertificate() {
	const link = (process.env.WINDOWS_CSC_LINK || "").trim();
	const name = (process.env.WINDOWS_CSC_NAME || "").trim();
	if (!link && !name) return null;
	if (!link) return { name };
	let pfxPath = link;
	if (!existsSync(link)) {
		if (/^file:\/\//i.test(link)) {
			pfxPath = fileURLToPath(link);
		} else {
			const encoded = link.replace(/^data:[^,]+,/, "").replace(/\s+/g, "");
			const bytes = Buffer.from(encoded, "base64");
			if (bytes.length < 32) throw new Error("WINDOWS_CSC_LINK 既不是存在的文件，也不是有效的 base64 .pfx");
			const certDir = join(stageRoot, "certs");
			mkdirSync(certDir, { recursive: true });
			pfxPath = join(certDir, "windows.pfx");
			writeFileSync(pfxPath, bytes);
		}
	}
	if (!existsSync(pfxPath)) throw new Error(`Windows 证书文件不存在：${pfxPath}`);
	const password = process.env.WINDOWS_CSC_KEY_PASSWORD;
	if (password === undefined) throw new Error("已配置 WINDOWS_CSC_LINK，但缺少 WINDOWS_CSC_KEY_PASSWORD");
	return { pfxPath, password };
}

function findSigntool() {
	if (process.env.SIGNTOOL_PATH && existsSync(process.env.SIGNTOOL_PATH)) return process.env.SIGNTOOL_PATH;
	const where = spawnSync("where.exe", ["signtool.exe"], { encoding: "utf8" });
	if (where.status === 0) {
		const match = where.stdout
			.split(/\r?\n/)
			.map((line) => line.trim())
			.find((line) => line && existsSync(line));
		if (match) return match;
	}
	const kitsRoot = "C:\\Program Files (x86)\\Windows Kits\\10\\bin";
	if (existsSync(kitsRoot)) {
		const versions = readdirSync(kitsRoot)
			.filter((entry) => existsSync(join(kitsRoot, entry, "x64", "signtool.exe")))
			.sort()
			.reverse();
		if (versions.length) return join(kitsRoot, versions[0], "x64", "signtool.exe");
	}
	return null;
}

function signWindowsFile(signtool, cert, file) {
	const args = ["sign", "/fd", "SHA256", "/tr", "http://timestamp.digicert.com", "/td", "SHA256"];
	if (cert.pfxPath) args.push("/f", cert.pfxPath, "/p", cert.password);
	else args.push("/n", cert.name || APP_NAME);
	args.push(file);
	run(signtool, args);
	run(signtool, ["verify", "/pa", file]);
}

function recompressWindowsApp(appDir, zipPath) {
	rmSync(zipPath, { force: true });
	const env = { ...process.env, PIDECK_ZIP_SRC: appDir, PIDECK_ZIP_DST: zipPath };
	run(
		"powershell.exe",
		["-NoProfile", "-NonInteractive", "-Command", "Compress-Archive -LiteralPath $env:PIDECK_ZIP_SRC -DestinationPath $env:PIDECK_ZIP_DST -Force"],
		{ env },
	);
}

function packageWindows() {
	const stage = join(stageRoot, "windows");
	runNshPackage("windows", stage);

	const appDir = join(stage, APP_NAME);
	const issPath = join(stage, `${APP_NAME}.iss`);
	const setupPath = join(stage, `${APP_NAME}-setup.exe`);
	const zipPath = join(stage, `${APP_NAME}.zip`);
	const exePath = join(appDir, `${APP_NAME}.exe`);
	if (!existsSync(appDir) || !existsSync(exePath)) throw new Error(`NSH 未生成预期的 Windows 应用目录：${appDir}`);
	if (!existsSync(zipPath)) throw new Error(`NSH 未生成预期的 zip：${zipPath}`);

	let signed = false;
	const cert = resolveWindowsCertificate();
	const signtool = cert ? findSigntool() : null;
	if (cert) {
		if (!signtool) throw new Error("已配置 Windows 签名证书，但找不到 signtool.exe（请安装 Windows SDK 或设置 SIGNTOOL_PATH）");
		console.log("Signing Windows executable and installer…");
		signWindowsFile(signtool, cert, exePath);
		recompressWindowsApp(appDir, zipPath);
		signed = true;
	} else {
		console.log("Windows 代码签名证书未配置（WINDOWS_CSC_LINK），生成未签名包（与旧 Electron 版一致）。");
	}

	if (!opts.skipInstaller) {
		if (!existsSync(issPath)) throw new Error(`NSH 未生成 Inno Setup 脚本：${issPath}`);
		// Never reuse NSH's initial setup: embed both languages before signing it.
		rmSync(setupPath, { force: true });
		compileInnoInstaller(stage, issPath);
		if (!existsSync(setupPath)) throw new Error(`未生成 Windows 安装包：${setupPath}`);
		if (cert) signWindowsFile(signtool, cert, setupPath);
	}

	const artifacts = [];
	addArtifact(artifacts, zipPath, `${APP_NAME}-${opts.version}-win-${opts.arch}.zip`);
	if (!opts.skipInstaller) {
		addArtifact(artifacts, setupPath, `${APP_NAME}-${opts.version}-win-${opts.arch}-setup.exe`);
	}
	return { artifacts, signed };
}

/* ------------------------------------------------------------------ */
/* macOS                                                               */
/* ------------------------------------------------------------------ */

function appleTeamId() {
	const fixed = (process.env.MAC_TEAM_ID || "").trim();
	const apple = (process.env.APPLE_TEAM_ID || "").trim();
	if (fixed && apple && fixed !== apple) throw new Error(`MAC_TEAM_ID（${fixed}）与 APPLE_TEAM_ID（${apple}）不一致，请只保留同一个 Team`);
	return fixed || apple;
}

function macNotaryAuthArgs() {
	const teamId = appleTeamId();
	const appleId = (process.env.APPLE_ID || "").trim();
	const password = process.env.APPLE_APP_SPECIFIC_PASSWORD || "";
	if (appleId && password && teamId) return ["--apple-id", appleId, "--password", password, "--team-id", teamId];
	const apiKey = (process.env.APPLE_API_KEY || "").trim();
	const apiKeyId = (process.env.APPLE_API_KEY_ID || "").trim();
	const apiIssuer = (process.env.APPLE_API_ISSUER || "").trim();
	if (apiKey && apiKeyId && apiIssuer) return ["--key", apiKey, "--key-id", apiKeyId, "--issuer", apiIssuer];
	const profile = (process.env.APPLE_KEYCHAIN_PROFILE || "").trim();
	if (profile) return ["--keychain-profile", profile];
	return null;
}

function resolveMacSigning(requireSigning) {
	const link = (process.env.MAC_CSC_LINK || "").trim();
	const nameHint = (process.env.MAC_CSC_NAME || "").trim();
	if (!link && !nameHint) {
		if (requireSigning) {
			throw new Error(
				"macOS 正式发布需要 Developer ID 证书与公证凭据：请配置 MAC_CSC_LINK + MAC_CSC_KEY_PASSWORD（以及 APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID）。",
			);
		}
		console.warn("未配置 MAC_CSC_LINK / MAC_CSC_NAME，macOS 包将使用 ad-hoc 签名（仅用于本机测试，不可对外分发）。");
		return { identity: null, cleanup: () => {} };
	}

	const state = { keychain: null, previousKeychains: null, tempDir: null };
	const cleanup = () => {
		if (state.previousKeychains) {
			try {
				run("security", ["list-keychains", "-d", "user", "-s", ...state.previousKeychains], { quiet: true, allowFailure: true });
			} catch {
				/* 忽略清理失败 */
			}
		}
		if (state.keychain) {
			try {
				run("security", ["delete-keychain", state.keychain], { quiet: true, allowFailure: true });
			} catch {
				/* 忽略清理失败 */
			}
		}
		if (state.tempDir) rmSync(state.tempDir, { recursive: true, force: true });
	};

	try {
		if (link) {
			state.tempDir = mkdtempSync(join(tmpdir(), "pideck-nsh-mac-"));
			let p12Path = link;
			if (!existsSync(link)) {
				if (/^file:\/\//i.test(link)) {
					p12Path = fileURLToPath(link);
				} else {
					const encoded = link.replace(/^data:[^,]+,/, "").replace(/\s+/g, "");
					const bytes = Buffer.from(encoded, "base64");
					if (bytes.length < 32) throw new Error("MAC_CSC_LINK 既不是存在的文件，也不是有效的 base64 .p12");
					p12Path = join(state.tempDir, "cert.p12");
					writeFileSync(p12Path, bytes);
				}
			}
			if (!existsSync(p12Path)) throw new Error(`macOS 证书文件不存在：${p12Path}`);

			const keychain = join(state.tempDir, "pideck-signing.keychain-db");
			const keychainPassword = randomBytes(24).toString("base64url");
			const previous = run("security", ["list-keychains", "-d", "user"], { capture: true, quiet: true });
			state.previousKeychains = previous.stdout
				.split(/\r?\n/)
				.map((line) => line.trim().replace(/^"|"$/g, ""))
				.filter(Boolean);
			state.keychain = keychain;

			console.log("Importing macOS signing certificate into a temporary keychain…");
			run("security", ["create-keychain", "-p", keychainPassword, keychain], { quiet: true });
			run("security", ["set-keychain-settings", "-lut", "21600", keychain], { quiet: true });
			run("security", ["unlock-keychain", "-p", keychainPassword, keychain], { quiet: true });
			run(
				"security",
				[
					"import",
					p12Path,
					"-k",
					keychain,
					"-P",
					process.env.MAC_CSC_KEY_PASSWORD ?? "",
					"-A",
					"-T",
					"/usr/bin/codesign",
					"-T",
					"/usr/bin/security",
				],
				{ quiet: true },
			);
			run(
				"security",
				["set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", keychainPassword, keychain],
				{ quiet: true },
			);
			run("security", ["list-keychains", "-d", "user", "-s", keychain, ...state.previousKeychains], { quiet: true });
		}

		const found = run("security", ["find-identity", "-v", "-p", "codesigning"], { capture: true, quiet: true });
		const identities = [];
		for (const line of found.stdout.split(/\r?\n/)) {
			const match = /^\s*\d+\)\s+[0-9A-Fa-f]+\s+"([^"]+)"/.exec(line);
			if (match) identities.push(match[1]);
		}
		const isDeveloperId = (value) => value.startsWith("Developer ID Application:");
		let identity = null;
		if (nameHint) {
			identity = identities.find((value) => value === nameHint || value.includes(nameHint)) || null;
		}
		if (!identity) identity = identities.find(isDeveloperId) || null;

		if (!identity) {
			throw new Error(
				`钥匙串中没有可用的 macOS 签名身份${nameHint ? `（MAC_CSC_NAME=${nameHint}）` : ""}；找到：${identities.join("; ") || "无"}`,
			);
		}
		if (requireSigning && !isDeveloperId(identity)) {
			throw new Error(`macOS 正式发布必须使用 Developer ID Application 证书，当前身份：${identity}`);
		}
		const teamId = appleTeamId();
		if (requireSigning && teamId && !identity.includes(`(${teamId})`)) {
			throw new Error(`签名身份 ${identity} 与固定 Team ID ${teamId} 不一致`);
		}
		return { identity, cleanup };
	} catch (error) {
		cleanup();
		throw error;
	}
}

function notarizeAndStaple(targetPath, kind, authArgs) {
	let submitPath = targetPath;
	let tempZip = null;
	if (kind === "app") {
		tempZip = join(tmpdir(), `pideck-notarize-${process.pid}-${Date.now()}.zip`);
		rmSync(tempZip, { force: true });
		run("ditto", ["-c", "-k", "--keepParent", targetPath, tempZip]);
		submitPath = tempZip;
	}
	try {
		console.log(`Submitting ${basename(targetPath)} to Apple notarization…`);
		const result = run("xcrun", ["notarytool", "submit", submitPath, ...authArgs, "--wait", "--output-format", "json"], {
			capture: true,
			quiet: true,
		});
		const combined = `${result.stdout}\n${result.stderr}`;
		if (!/"status"\s*:\s*"Accepted"/i.test(combined) && !/status:\s*Accepted/i.test(combined)) {
			const idMatch = /"id"\s*:\s*"([^"]+)"/.exec(combined);
			if (idMatch) {
				const log = run("xcrun", ["notarytool", "log", idMatch[1], ...authArgs], { capture: true, allowFailure: true });
				if (log.stdout.trim() || log.stderr.trim()) console.error(`${log.stdout}\n${log.stderr}`.trim());
			}
			throw new Error(`Apple 公证未通过：${combined.trim() || "无输出"}`);
		}
	} finally {
		if (tempZip) rmSync(tempZip, { force: true });
	}
	run("xcrun", ["stapler", "staple", targetPath]);
	run("xcrun", ["stapler", "validate", targetPath]);
}

function verifyMacApp(appPath, requireSigning) {
	run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath]);
	const info = run("codesign", ["-d", "--verbose=4", appPath], { capture: true, quiet: true });
	const combined = `${info.stdout}\n${info.stderr}`;
	if (requireSigning && !/Authority=Developer ID Application:/.test(combined)) {
		throw new Error(`macOS 包不是 Developer ID 签名：\n${combined.trim()}`);
	}
	if (requireSigning && !/\(runtime\)/.test(combined)) {
		throw new Error(`macOS 包未启用 Hardened Runtime（codesign flags 缺少 runtime）：\n${combined.trim()}`);
	}
	const teamId = appleTeamId();
	const actualTeam = /TeamIdentifier=([A-Z0-9]+)/.exec(combined)?.[1];
	if (requireSigning && teamId && actualTeam !== teamId) {
		throw new Error(`macOS 包 TeamIdentifier=${actualTeam || "（缺失）"} 与预期 ${teamId} 不一致`);
	}
}

function packageMacos() {
	const authArgs = macNotaryAuthArgs();
	if (opts.requireSigning && !authArgs) {
		throw new Error("macOS 正式发布需要公证凭据：APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID（或 APPLE_API_KEY 三元组 / APPLE_KEYCHAIN_PROFILE）。");
	}
	const signing = resolveMacSigning(opts.requireSigning);
	try {
		const stage = join(stageRoot, "macos");
		runNshPackage("macos", stage, ["--arch", opts.arch === "x64" ? "x86_64" : opts.arch, ...(signing.identity ? ["--sign", signing.identity] : ["--sign", "-"])]);

		const appPath = join(stage, `${APP_NAME}.app`);
		if (!existsSync(appPath)) throw new Error(`NSH 未生成预期的 macOS 应用：${appPath}`);
		const willNotarize = Boolean(signing.identity && authArgs);
		if (signing.identity) {
			verifyMacApp(appPath, opts.requireSigning);
		}
		if (willNotarize) {
			notarizeAndStaple(appPath, "app", authArgs);
			run("spctl", ["--assess", "--type", "execute", "--verbose=4", appPath]);
		} else if (signing.identity) {
			console.warn("未提供完整 Apple 公证凭据，跳过公证（产物仅签名）。");
		}

		const artifacts = [];
		const zipPath = join(outDir, `${APP_NAME}-${opts.version}-macos-${opts.arch}.zip`);
		rmSync(zipPath, { force: true });
		run("ditto", ["-c", "-k", "--keepParent", appPath, zipPath]);

		const dmgRoot = join(stage, "dmg-root");
		rmSync(dmgRoot, { recursive: true, force: true });
		mkdirSync(dmgRoot, { recursive: true });
		run("ditto", [appPath, join(dmgRoot, `${APP_NAME}.app`)]);
		symlinkSync("/Applications", join(dmgRoot, "Applications"));

		const dmgPath = join(outDir, `${APP_NAME}-${opts.version}-macos-${opts.arch}.dmg`);
		rmSync(dmgPath, { force: true });
		run("hdiutil", ["create", "-volname", APP_NAME, "-srcfolder", dmgRoot, "-ov", "-format", "UDZO", dmgPath]);
		if (signing.identity) {
			run("codesign", ["--force", "--sign", signing.identity, "--timestamp", dmgPath]);
			run("codesign", ["--verify", "--verbose=2", dmgPath]);
			if (willNotarize) notarizeAndStaple(dmgPath, "dmg", authArgs);
		}

		artifacts.push(zipPath, dmgPath);
		return { artifacts, signed: Boolean(signing.identity), notarized: willNotarize };
	} finally {
		signing.cleanup();
	}
}

/* ------------------------------------------------------------------ */
/* Linux                                                               */
/* ------------------------------------------------------------------ */

function packageLinux() {
	const artifacts = [];

	const baseStage = join(stageRoot, "linux-base");
	runNshPackage("linux", baseStage);
	const tarPath = findOneBySuffix(baseStage, ".tar.gz", "Linux tar.gz");
	addArtifact(artifacts, tarPath, `${APP_NAME}-${opts.version}-linux-${opts.arch}.tar.gz`);

	if (!opts.skipAppImage) {
		const appImageStage = join(stageRoot, "linux-appimage");
		runNshPackage("linux", appImageStage, ["--format", "appimage"]);
		const appImagePath = findOneBySuffix(appImageStage, ".AppImage", "AppImage");
		addArtifact(artifacts, appImagePath, `${APP_NAME}-${opts.version}-linux-${opts.arch}.AppImage`);
	}

	const debStage = join(stageRoot, "linux-deb");
	runNshPackage("linux", debStage, ["--format", "deb"]);
	const debPath = findOneBySuffix(debStage, ".deb", "deb 包");
	const debArch = opts.arch === "x64" ? "amd64" : "arm64";
	addArtifact(artifacts, debPath, `${APP_NAME}_${opts.version}_${debArch}.deb`);

	return { artifacts, signed: false, notarized: false };
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */

let opts;
let outDir;
let stageRoot;

async function main() {
	const parsed = parseArgs(process.argv.slice(2));
	if (parsed.help) {
		console.log(USAGE);
		return;
	}
	opts = parsed;
	opts.version = normalizeVersion(opts.version);
	opts.build = Number(opts.build);
	if (!Number.isInteger(opts.build) || opts.build < 1) throw new Error(`--build 必须是正整数，实际为：${opts.build}`);
	if (!["windows", "macos", "linux"].includes(opts.platform)) throw new Error(`不支持的平台：${opts.platform}（可选 windows / macos / linux）`);
	if (!["x64", "arm64"].includes(opts.arch)) throw new Error(`不支持的架构：${opts.arch}（可选 x64 / arm64）`);
	if (opts.platform !== hostPlatform()) {
		throw new Error(
			`NSH 只支持在目标系统本机打包：当前主机是 ${hostPlatform()}-${hostArch()}，不能打包 ${opts.platform}-${opts.arch}。请在 GitHub Actions 的对应 runner 上构建（见 .github/workflows/release-nsh.yml）。`,
		);
	}
	if (opts.arch !== hostArch()) {
		throw new Error(`当前主机架构是 ${hostArch()}，不能在本机打包 ${opts.arch}（macOS 双架构 / Linux 双架构由工作流矩阵分别构建）。`);
	}

	checkNsh(NSH_BIN);
	outDir = isAbsolute(opts.out) ? opts.out : resolve(process.cwd(), opts.out);
	stageRoot = join(APP_DIR, ".nsh", "package", `${opts.platform}-${opts.arch}`);
	rmSync(stageRoot, { recursive: true, force: true });
	mkdirSync(outDir, { recursive: true });
	mkdirSync(stageRoot, { recursive: true });

	console.log(`PiDeck NSH packager: ${APP_NAME} ${opts.version} (build ${opts.build}) for ${opts.platform}-${opts.arch}`);
	console.log(`app: ${APP_DIR}\nstage: ${stageRoot}\nout: ${outDir}`);

	let result;
	if (opts.platform === "windows") result = packageWindows();
	else if (opts.platform === "macos") result = packageMacos();
	else result = packageLinux();

	const checksumPath = writeChecksums(result.artifacts);
	console.log(`\n完成：PiDeck ${opts.version} ${opts.platform}-${opts.arch}`);
	console.log(`  signed: ${result.signed ? "yes" : "no"}${opts.platform === "macos" ? `, notarized: ${result.notarized ? "yes" : "no"}` : ""}`);
	for (const file of result.artifacts) {
		const sizeMb = (statSync(file).size / (1024 * 1024)).toFixed(2);
		console.log(`  - ${basename(file)} (${sizeMb} MB)`);
	}
	console.log(`  - ${basename(checksumPath)}`);
}

main().catch((error) => {
	console.error(`\n✖ ${error?.message || error}`);
	process.exitCode = 1;
});
