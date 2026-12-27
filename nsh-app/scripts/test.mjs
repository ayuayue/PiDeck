#!/usr/bin/env node
/**
 * PiDeck NSH 统一测试入口（测试基建）。
 *
 * 依次执行三层测试，避免 `nsh test` 与 `cargo test` 同时争抢 `.nsh/rust/.describe.lock`：
 *   1. check  `nsh check`（TSX 类型检查 + Rust cargo check）
 *   2. rust   `cargo test --manifest-path ext/pideck-core/Cargo.toml`（Rust 核心单测/操作测试）
 *   3. ui     `nsh test` 全部 `*.test.ts(x)`（无头操作 / E2E 测试，输出 JUnit）
 *
 * 用法：
 *   node scripts/test.mjs [选项]
 *
 * 选项：
 *   --only <stages>    只跑指定阶段，逗号分隔：check,rust,ui（默认全部）
 *   --filter <pattern> 传给 Rust 与 UI 测试的名称过滤（可重复）
 *   --junit <file>     UI 测试 JUnit 输出路径（默认 .nsh/test/junit.xml）
 *   --verbose          显示完整命令输出
 *   --keep-going       某阶段失败后继续跑后续阶段（默认遇错即停）
 *   --list             只列出将执行的阶段与测试文件
 *   --help             显示本说明
 *
 * 环境变量：
 *   NSH_BIN            nsh 可执行文件（默认 `nsh`，会自动补常见安装目录到 PATH）
 *   CARGO_BIN          cargo 可执行文件（默认 `cargo`）
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_JUNIT = join(APP_DIR, ".nsh", "test", "junit.xml");
const SKIP_DIRS = new Set([".nsh", "node_modules", "target", "dist", "ext", ".git"]);

function usage() {
	return `PiDeck NSH 测试入口

用法：
  node scripts/test.mjs [选项]

选项：
  --only <stages>    只跑指定阶段，逗号分隔：check,rust,ui（默认全部）
  --filter <pattern> 传给 Rust 与 UI 测试的名称过滤（可重复）
  --junit <file>     UI 测试 JUnit 输出路径（默认 .nsh/test/junit.xml）
  --verbose          显示完整命令输出
  --keep-going       某阶段失败后继续跑后续阶段
  --list             只列出将执行的阶段与测试文件
  --help             显示本说明
`;
}

function parseArgs(argv) {
	const opts = {
		only: ["check", "rust", "ui"],
		filters: [],
		junit: DEFAULT_JUNIT,
		verbose: false,
		keepGoing: false,
		list: false,
		help: false,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			opts.help = true;
		} else if (arg === "--verbose" || arg === "-v") {
			opts.verbose = true;
		} else if (arg === "--keep-going") {
			opts.keepGoing = true;
		} else if (arg === "--list") {
			opts.list = true;
		} else if (arg === "--only") {
			const value = argv[++i];
			if (!value) throw new Error("--only 缺少阶段名");
			opts.only = value.split(",").map((item) => item.trim()).filter(Boolean);
		} else if (arg.startsWith("--only=")) {
			opts.only = arg.slice("--only=".length).split(",").map((item) => item.trim()).filter(Boolean);
		} else if (arg === "--filter") {
			const value = argv[++i];
			if (!value) throw new Error("--filter 缺少匹配文本");
			opts.filters.push(value);
		} else if (arg.startsWith("--filter=")) {
			opts.filters.push(arg.slice("--filter=".length));
		} else if (arg === "--junit") {
			const value = argv[++i];
			if (!value) throw new Error("--junit 缺少输出路径");
			opts.junit = resolve(APP_DIR, value);
		} else if (arg.startsWith("--junit=")) {
			opts.junit = resolve(APP_DIR, arg.slice("--junit=".length));
		} else {
			throw new Error(`未知参数：${arg}`);
		}
	}
	const allowed = new Set(["check", "rust", "ui"]);
	for (const stage of opts.only) {
		if (!allowed.has(stage)) throw new Error(`未知阶段：${stage}（可选 check,rust,ui）`);
	}
	return opts;
}

function collectTestFiles(dir = APP_DIR, out = []) {
	for (const name of readdirSync(dir)) {
		if (SKIP_DIRS.has(name)) continue;
		const full = join(dir, name);
		const info = statSync(full);
		if (info.isDirectory()) {
			collectTestFiles(full, out);
		} else if (/\.test\.tsx?$/.test(name)) {
			out.push(full);
		}
	}
	return out;
}

function buildPath() {
	const sep = process.platform === "win32" ? ";" : ":";
	const current = process.env.PATH || "";
	const extra = [];
	if (process.platform === "win32") {
		const local = process.env.LOCALAPPDATA;
		if (local) extra.push(join(local, "nsh", "bin"));
	} else {
		const home = process.env.HOME;
		if (home) extra.push(join(home, ".local", "bin"), join(home, ".nsh", "bin"));
	}
	const missing = extra.filter((dir) => dir && !current.split(sep).includes(dir));
	return missing.length ? `${missing.join(sep)}${sep}${current}` : current;
}

function runStage(name, command, args, options = {}) {
	const started = Date.now();
	const printable = [command, ...args].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ");
	if (options.list) {
		return { name, ok: true, ms: 0, command: printable, skipped: true };
	}
	process.stdout.write(`\n▶ ${name}  ${printable}\n`);
	const result = spawnSync(command, args, {
		cwd: APP_DIR,
		env: { ...process.env, PATH: buildPath() },
		encoding: "utf8",
		windowsHide: true,
		stdio: options.verbose ? "inherit" : ["ignore", "pipe", "pipe"],
	});
	const ms = Date.now() - started;
	if (!options.verbose) {
		const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
		if (output) {
			const lines = output.split(/\r?\n/);
			const tail = lines.slice(-12);
			process.stdout.write(`${tail.join("\n")}\n`);
		}
	}
	const ok = result.status === 0 && !result.error;
	if (result.error) process.stderr.write(`启动失败：${result.error.message}\n`);
	process.stdout.write(`${ok ? "✓" : "✗"} ${name}  ${(ms / 1000).toFixed(1)}s\n`);
	return { name, ok, ms, command: printable };
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		process.stdout.write(usage());
		return 0;
	}
	const nsh = process.env.NSH_BIN || "nsh";
	const cargo = process.env.CARGO_BIN || "cargo";
	const testFiles = collectTestFiles().map((file) => relative(APP_DIR, file).replace(/\\/g, "/")).sort();
	const stages = [];

	if (opts.only.includes("check")) {
		stages.push(() => runStage("check", nsh, ["check"], { verbose: opts.verbose, list: opts.list }));
	}
	if (opts.only.includes("rust")) {
		const args = ["test", "--manifest-path", join("ext", "pideck-core", "Cargo.toml")];
		// Rust libtest 只接受单个名称过滤串，多个 --filter 时取第一个；UI 侧仍支持多个过滤。
		if (opts.filters.length) args.push("--", opts.filters[0]);
		stages.push(() => runStage("rust", cargo, args, { verbose: opts.verbose, list: opts.list }));
	}
	if (opts.only.includes("ui")) {
		if (!opts.list) mkdirSync(dirname(opts.junit), { recursive: true });
		const args = ["test", "--junit", opts.junit];
		for (const filter of opts.filters) args.push("--filter", filter);
		args.push(...testFiles);
		stages.push(() => runStage("ui", nsh, args, { verbose: opts.verbose, list: opts.list }));
	}

	if (opts.list) {
		process.stdout.write(`将执行阶段：${opts.only.join(", ")}\n`);
		process.stdout.write(`UI 测试文件（${testFiles.length}）：\n${testFiles.map((file) => `  - ${file}`).join("\n")}\n`);
		for (const stage of stages) stage();
		return 0;
	}

	process.stdout.write(`PiDeck NSH 测试：阶段 ${opts.only.join(" → ")}；UI 测试文件 ${testFiles.length} 个\n`);
	const results = [];
	for (const stage of stages) {
		const result = stage();
		results.push(result);
		if (!result.ok && !opts.keepGoing) break;
	}
	const failed = results.filter((item) => !item.ok);
	process.stdout.write("\n──────── 测试汇总 ────────\n");
	for (const item of results) {
		process.stdout.write(`${item.ok ? "✓" : "✗"} ${item.name.padEnd(6)} ${(item.ms / 1000).toFixed(1)}s\n`);
	}
	if (failed.length) {
		process.stdout.write(`失败阶段：${failed.map((item) => item.name).join(", ")}\n`);
		return 1;
	}
	process.stdout.write("全部门禁通过。\n");
	return 0;
}

try {
	process.exitCode = main();
} catch (error) {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
}