import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname, delimiter } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

/** vm 沙箱与宿主不同 realm，strict deepEqual 会比原型；统一转成宿主纯值再比。 */
function eqDeep(actual, expected) {
	assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)));
}

const require = createRequire(import.meta.url);

const PI_LOCATOR_DIR = "src/main/pi";

/**
 * 在沙箱里加载一个项目内 TS 模块。
 * PiLocator 现在依赖 ../wsl/wslPiProbe 与 ../wsl/wslExe，相对导入必须一并解析，
 * 否则测试里 require 直接抛 MODULE_NOT_FOUND。
 */
function loadTsFile(filePath, sandboxExtra = {}) {
	const { outputText } = ts.transpileModule(readFileSync(filePath, "utf8"), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
	});
	const sandbox = {
		exports: {},
		require: (id) => {
			if (id.startsWith(".")) {
				return loadTsFile(join(dirname(filePath), id + ".ts"), sandboxExtra);
			}
			return require(id);
		},
		Buffer,
		TextDecoder,
		process,
		console,
		...sandboxExtra,
	};
	sandbox.global = sandbox;
	vm.runInNewContext(outputText, sandbox, { filename: filePath });
	return sandbox.exports;
}

function loadPiLocatorModule(platform = process.platform, envOverrides = {}, homePath = tmpdir(), moduleOverrides = {}, sandboxExtra = {}) {
	const filePath = join(PI_LOCATOR_DIR, "PiLocator.ts");
	const { outputText } = ts.transpileModule(readFileSync(filePath, "utf8"), {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
		},
	});
	// 沙箱内的 require：相对导入逐层以「发起 import 的文件所在目录」为基准解析。
	// 若把相对 specifier 直接丢给真实 require，会以 tests/ 为基准 → 生产代码新增本地 import 就整片 MODULE_NOT_FOUND。
	const sandboxRequire = (baseDir, id) => {
		if (id in moduleOverrides) return moduleOverrides[id];
		if (id === "electron") return { app: { getPath: () => homePath } };
		if (id.startsWith(".")) {
			const dependencyPath = join(baseDir, id + ".ts");
			return loadTsFile(dependencyPath, {
				process: sandbox.process,
				require: (nested) => sandboxRequire(dirname(dependencyPath), nested),
			});
		}
		return require(id);
	};
	const sandbox = {
		Buffer,
		TextDecoder,
		exports: {},
		process: {
			...process,
			env: { ...process.env, ...envOverrides },
			platform,
		},
		require: (id) => sandboxRequire(PI_LOCATOR_DIR, id),
		...sandboxExtra,
	};
	sandbox.global = sandbox;
	// 宿主开发机可能已设置 MISE_DATA_DIR 等变量（如 D:\mise-data），
	// 未显式覆盖时剔除，保证每个用例从“干净环境”出发验证默认路径逻辑。
	if (!("MISE_DATA_DIR" in envOverrides)) delete sandbox.process.env.MISE_DATA_DIR;
	if (!("MISE_INSTALL_PATH" in envOverrides)) delete sandbox.process.env.MISE_INSTALL_PATH;
	// 非 win32 用例不应看到宿主的 APPDATA/LOCALAPPDATA：PiLocator 会用它们拼
	// %APPDATA%\npm 候选目录，Windows 开发机上真实 npm 全局会提前命中（环境泄漏）。
	if (platform !== "win32" && !("APPDATA" in envOverrides)) delete sandbox.process.env.APPDATA;
	if (platform !== "win32" && !("LOCALAPPDATA" in envOverrides)) delete sandbox.process.env.LOCALAPPDATA;
	vm.runInNewContext(outputText, sandbox, {
		filename: "PiLocator.ts",
	});
	return sandbox.exports;
}

test("uses the pi shim bin directory as PATH prefix on macOS when node is beside the shim", () => {
	const root = join(tmpdir(), `pi-desktop-locator-${process.pid}-${Date.now()}`);
	const binDir = join(root, ".nvm", "versions", "node", "v22.22.1", "bin");
	mkdirSync(binDir, { recursive: true });
	const piPath = join(binDir, "pi");
	writeFileSync(piPath, "#!/usr/bin/env node\n", "utf8");
	writeFileSync(join(binDir, "node"), "", "utf8");

	try {
		const { PiLocator } = loadPiLocatorModule("darwin");
		const invocation = new PiLocator().createInvocation(piPath, ["--version"]);

		assert.equal(invocation.command, piPath);
		assert.deepEqual(invocation.args, ["--version"]);
		assert.equal(invocation.shell, false);
		assert.equal(invocation.pathPrefix, binDir);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("uses the pi cmd shim bin directory as PATH prefix on Windows when node.exe is beside the shim", () => {
	const root = join(tmpdir(), `pi-desktop-locator-win-${process.pid}-${Date.now()}`);
	const binDir = join(root, "nvm", "v22.22.1");
	mkdirSync(binDir, { recursive: true });
	const piPath = join(binDir, "pi.cmd");
	writeFileSync(piPath, '@echo off\r\nnode "%~dp0\\node_modules\\pi\\bin.js" %*\r\n', "utf8");
	writeFileSync(join(binDir, "node.exe"), "", "utf8");

	try {
		const { PiLocator } = loadPiLocatorModule("win32");
		const locator = new PiLocator();
		const invocation = locator.createInvocation(piPath, ["--version"]);

		assert.match(invocation.command.toLowerCase(), /cmd\.exe$/);
		assert.equal(JSON.stringify(invocation.args.slice(0, 3)), JSON.stringify(["/d", "/s", "/c"]));
		assert.equal(invocation.shell, false);
		assert.equal(invocation.pathPrefix, binDir);
		assert.equal(invocation.windowsVerbatimArguments, true);

		// Windows cmd 读 Path；createProcessEnv 必须把 pathPrefix 同步进 PATH/Path
		const env = locator.createProcessEnv(undefined, invocation.pathPrefix);
		assert.equal(typeof env.PATH, "string");
		assert.ok(String(env.PATH).startsWith(binDir));
		assert.equal(env.Path, env.PATH);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// #268 放宽供应商名（中文/数字/空格/标点）后，名称会经 createInvocation 进入 cmd-shim 命令行。
// 该通道用 windowsVerbatimArguments 把整条命令行直接交给 cmd.exe，没有 Node 的二次转义：
// 裸引号会打乱 /s /c 的引号配对，把后续参数里的 & 甩到引号外（实测 cmd 会真的执行 & 后面的
// 命令），因此含引号的参数必须被包住并双写内部引号。
test("cmd shim quote-wraps arguments containing double quotes", () => {
	const root = join(tmpdir(), `pi-desktop-locator-quote-${process.pid}-${Date.now()}`);
	const binDir = join(root, "nvm", "v22.22.1");
	mkdirSync(binDir, { recursive: true });
	const piPath = join(binDir, "pi.cmd");
	writeFileSync(piPath, "@echo off\r\n", "utf8");
	writeFileSync(join(binDir, "node.exe"), "", "utf8");

	try {
		const { PiLocator } = loadPiLocatorModule("win32");
		const invocation = new PiLocator().createInvocation(piPath, ["--provider", 'a"b', "--model", "m&calc", "--plain", "中文供应商"]);
		const commandLine = invocation.args[3];

		assert.ok(commandLine.includes('"a""b"'), `含引号的参数必须包住并双写：${commandLine}`);
		assert.ok(commandLine.includes('"m&calc"'), `含 & 的参数必须被引号包住：${commandLine}`);
		assert.ok(/(?:^| )中文供应商(?: |$)/.test(commandLine), `普通名称不应被多余引号包裹：${commandLine}`);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// ~ 不是 cmd 元字符（cmd 不展开 ~，那是 bash 的语义），但 Windows 8.3 短路径
// （C:\Users\RUNNER~1\...；CI 的 tmpdir、部分用户的临时/主目录）天生带 ~。若把 ~ 算进
// 「需要引号」，整条命令行会多套一层外引号，行尾那个引号直接粘在最后一个参数上。
// CI 的 tmpdir 恰好就是 8.3 路径而本地不是，所以这里显式造一个带 ~ 的目录来兜住。
test("cmd shim: tilde-only path (8.3 short name) gets no outer quote wrap", () => {
	const root = join(tmpdir(), `pi-desktop-locator-tilde-${process.pid}-~866`, "nvm", "v22.22.1");
	mkdirSync(root, { recursive: true });
	const piPath = join(root, "pi.cmd");
	writeFileSync(piPath, "@echo off\r\n", "utf8");
	writeFileSync(join(root, "node.exe"), "", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32");
		const invocation = new PiLocator().createInvocation(piPath, ["--provider", "中文供应商"]);
		const commandLine = invocation.args[3];

		assert.ok(commandLine.startsWith(piPath), `tilde 路径不应多套外引号：${commandLine}`);
		assert.match(commandLine, /(?:^| )中文供应商$/, `行尾引号不得粘在参数上：${commandLine}`);
	} finally {
		rmSync(join(tmpdir(), `pi-desktop-locator-tilde-${process.pid}-~866`), { recursive: true, force: true });
	}
});

// 回归 #169：Linux 下部分用户通过 alias "node /path/pi.js" 直接运行 JS 源文件（而非 npm shim）。
// createInvocation 必须把指向真实 .js 文件的路径改用 node 启动（无 shebang/可执行位不能直接 execve），
// 同时不能误拦裸命令名 "pi"（existsSync 对相对路径返回 false）。
test("createInvocation routes a .js pi entry through node on Linux", () => {
	const root = join(tmpdir(), `pi-desktop-locator-js-${process.pid}-${Date.now()}`);
	const jsPath = join(root, "pi.js");
	mkdirSync(root, { recursive: true });
	writeFileSync(jsPath, "#!/usr/bin/env node\nconsole.log('hi')\n", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("linux", {}, root);
		const invocation = new PiLocator().createInvocation(jsPath, ["--version"]);
		assert.equal(invocation.command, "node", "JS source must run via node, not direct execve");
		// VM 跨 realm：args 是沙箱内 Array，与宿主 Array 原型不同，用 JSON 文本比较。
		assert.equal(JSON.stringify(invocation.args), JSON.stringify([jsPath, "--version"]));
		assert.equal(invocation.shell, false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("createInvocation leaves bare pi command alone (no .js routing without a real file)", () => {
	const { PiLocator } = loadPiLocatorModule("linux", {}, tmpdir());
	const invocation = new PiLocator().createInvocation("pi", ["--version"]);
	assert.equal(invocation.command, "pi", "bare pi must not be rerouted to node");
	assert.equal(JSON.stringify(invocation.args), JSON.stringify(["--version"]));
});

test("createInvocation routes a .js pi entry through node.exe on Windows", () => {
	const root = join(tmpdir(), `pi-desktop-locator-js-win-${process.pid}-${Date.now()}`);
	const jsPath = join(root, "pi.js");
	mkdirSync(root, { recursive: true });
	writeFileSync(jsPath, "console.log('hi')", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(jsPath, ["--version"]);
		assert.equal(invocation.command, "node.exe");
		assert.equal(JSON.stringify(invocation.args), JSON.stringify([jsPath, "--version"]));
		assert.equal(invocation.shell, false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("createInvocation launches an existing Windows .exe directly without cmd.exe", () => {
	const root = join(tmpdir(), `pi-desktop-locator-exe-win-${process.pid}-${Date.now()}`);
	const exePath = join(root, "agy.exe");
	mkdirSync(root, { recursive: true });
	writeFileSync(exePath, "", "utf8");
	try {
		const mod = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const locator = new mod.PiLocator();
		const invocation = locator.createInvocation(exePath, ["acp"]);
		assert.equal(invocation.command, exePath);
		assert.equal(JSON.stringify(invocation.args), JSON.stringify(["acp"]));
		assert.equal(invocation.shell, false);
		assert.equal(invocation.windowsVerbatimArguments, undefined);
		assert.equal(locator.resolveArgCharBudget(exePath), mod.CREATE_PROCESS_ARG_CHAR_BUDGET);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// 自动发现：Linux 下若没有标准 pi shim，扫描应回退到 pi.js/mjs/cjs（#169 的 alias-JS 场景）；
// 存在标准 pi 时仍优先命中 pi，不被同名 JS 误拦。
test("resolveCommand auto-detects pi.js on Linux when no pi shim exists", () => {
	const root = join(tmpdir(), `pi-desktop-locator-jsdetect-${process.pid}-${Date.now()}`);
	const npmGlobal = join(root, ".npm-global", "bin");
	mkdirSync(npmGlobal, { recursive: true });
	writeFileSync(join(npmGlobal, "pi.js"), "console.log('pi')", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("linux", { PATH: "" }, root);
		const resolved = new PiLocator().resolveCommand(undefined, false, undefined, undefined);
		assert.equal(resolved, join(npmGlobal, "pi.js"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("resolveCommand prefers a real pi shim over a sibling pi.js on Linux", () => {
	const root = join(tmpdir(), `pi-desktop-locator-shimprio-${process.pid}-${Date.now()}`);
	const npmGlobal = join(root, ".npm-global", "bin");
	mkdirSync(npmGlobal, { recursive: true });
	writeFileSync(join(npmGlobal, "pi"), "#!/bin/sh\nexec node x\n", "utf8");
	writeFileSync(join(npmGlobal, "pi.js"), "console.log('pi')", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("linux", { PATH: "" }, root);
		const resolved = new PiLocator().resolveCommand(undefined, false, undefined, undefined);
		assert.equal(resolved, join(npmGlobal, "pi"), "standard shim must win over pi.js");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("getSearchDirs honors MISE_DATA_DIR and MISE_INSTALL_PATH on Windows", () => {
	const root = join(tmpdir(), `pi-desktop-locator-mise-${process.pid}-${Date.now()}`);
	const miseData = join(root, "mise-data");
	const miseInstalls = join(root, "custom-installs");
	const installDir = join(miseInstalls, "node", "v24.0.0");
	mkdirSync(installDir, { recursive: true });
	try {
		const { PiLocator } = loadPiLocatorModule(
			"win32",
			{
				MISE_DATA_DIR: miseData,
				MISE_INSTALL_PATH: miseInstalls,
				LOCALAPPDATA: join(root, "Local"),
				APPDATA: join(root, "Roaming"),
			},
			root,
		);
		const dirs = new PiLocator().getSearchDirs();
		// 自定义数据目录生效，且不再依赖 %LOCALAPPDATA%\mise 默认位置
		assert.ok(dirs.includes(join(miseData, "shims")));
		assert.ok(dirs.includes(installDir));
		assert.ok(!dirs.includes(join(root, "Local", "mise", "shims")));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("getSearchDirs falls back to %LOCALAPPDATA%\\mise without MISE_DATA_DIR (Windows)", () => {
	const root = join(tmpdir(), `pi-desktop-locator-mise-default-${process.pid}-${Date.now()}`);
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { LOCALAPPDATA: join(root, "Local"), APPDATA: join(root, "Roaming") }, root);
		const dirs = new PiLocator().getSearchDirs();
		assert.ok(dirs.includes(join(root, "Local", "mise", "shims")));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("getSearchDirs scans fnm node-versions and scoop dirs on Windows", () => {
	const root = join(tmpdir(), `pi-desktop-locator-fnm-${process.pid}-${Date.now()}`);
	const fnmInstall = join(root, "Local", "fnm", "node-versions", "v22.0.0", "installation");
	mkdirSync(fnmInstall, { recursive: true });
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { LOCALAPPDATA: join(root, "Local"), APPDATA: join(root, "Roaming") }, root);
		const dirs = new PiLocator().getSearchDirs();
		assert.ok(dirs.includes(fnmInstall));
		assert.ok(dirs.includes(join(root, "scoop", "shims")));
		assert.ok(dirs.includes(join(root, "scoop", "apps", "nodejs", "current")));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("getSearchDirs honors FNM_DIR and the scoop LTS channel on Windows (#551)", () => {
	const root = join(tmpdir(), `pi-desktop-locator-fnm-win-${process.pid}-${Date.now()}`);
	// scoop 装的 fnm 把 FNM_DIR 指到 scoop\apps\fnm\current，%LOCALAPPDATA%\fnm 并不存在。
	const fnmDir = join(root, "scoop", "apps", "fnm", "current");
	const fnmInstall = join(fnmDir, "node-versions", "v24.22.2", "installation");
	mkdirSync(fnmInstall, { recursive: true });
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { FNM_DIR: fnmDir, LOCALAPPDATA: join(root, "Local"), APPDATA: join(root, "Roaming") }, root);
		const dirs = new PiLocator().getSearchDirs();
		assert.ok(dirs.includes(fnmInstall), "FNM_DIR 覆盖的 fnm node-versions 要被扫描");
		assert.ok(dirs.includes(join(root, "scoop", "apps", "nodejs-lts", "current")), "scoop 的 LTS 通道目录要被扫描");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("getSearchDirs uses ~/.local/share/mise on darwin and linux", () => {
	for (const platform of ["darwin", "linux"]) {
		const root = join(tmpdir(), `pi-desktop-locator-mise-${platform}-${process.pid}-${Date.now()}`);
		try {
			const { PiLocator } = loadPiLocatorModule(platform, {}, root);
			const dirs = new PiLocator().getSearchDirs();
			assert.ok(dirs.includes(join(root, ".local", "share", "mise", "shims")), `${platform} should scan ~/.local/share/mise`);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}
});

test("createProcessEnv removes stale PiDeck proxy scope markers from inherited env", () => {
	const { PiLocator } = loadPiLocatorModule("darwin", { PIDECK_PI_PROXY_SCOPE: "model-only" });
	const env = new PiLocator().createProcessEnv();
	assert.equal(env.PIDECK_PI_PROXY_SCOPE, undefined);
});

test("createProcessEnv prepends search dirs to PATH/Path without pathPrefix (npm check path)", () => {
	const root = join(tmpdir(), `pi-desktop-locator-npm-env-${process.pid}-${Date.now()}`);
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { LOCALAPPDATA: join(root, "Local"), APPDATA: join(root, "Roaming") }, root);
		const env = new PiLocator().createProcessEnv();
		// npm 检测（piCheckNpm）直接复用该 env 执行 npm --version
		// 模块可能在 Linux 宿主上模拟 win32，不断言宿主分隔符。
		assert.ok(String(env.PATH).includes(join(root, "Local", "pnpm")));
		assert.equal(env.Path, env.PATH);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// ── WSL 探测（nvm/fnm 等非登录 shell 场景）──────────────────────

const FNM_PI = "/home/dev/.local/share/fnm/node-versions/v24.20.0/installation/bin/pi";
const FNM_NODE_BIN = FNM_PI.slice(0, FNM_PI.lastIndexOf("/"));
const FNM_PROBE_OUTPUT = `PIDECK_PI=${FNM_PI}\nPIDECK_NODE_BIN=${FNM_NODE_BIN}\n`;

/** 探测调用的特征：-e <shell> -lic <script>，脚本里带 PIDECK_PI= 输出键。 */
function isWslProbeArgs(args) {
	return Array.isArray(args) && args.includes("-lic") && typeof args[args.length - 1] === "string" && args[args.length - 1].includes("PIDECK_PI=");
}

/** 统计探测次数的 mock：TTL 用例要区分「命中缓存」与「真的又打了一次」。 */
function countingProbe(onProbe, probeOutput, version = "0.85.1") {
	const base = mockWslProbe({ probeOutput, version });
	return {
		execFile: (command, args, options, callback) => {
			if (isWslProbeArgs(args)) onProbe();
			base.execFile(command, args, options, callback);
		},
		execFileSync: () => "",
	};
}

function mockWslProbe({ probeOutput, version = "0.85.1" }) {
	return {
		execFile: (_command, args, _options, callback) => {
			if (isWslProbeArgs(args)) {
				callback(null, probeOutput, "");
				return;
			}
			callback(null, `${version}\n`, "");
		},
		execFileSync: () => "",
	};
}

test("places an explicit WSL cwd before the pi command", () => {
	const { PiLocator } = loadPiLocatorModule("win32");
	const invocation = new PiLocator().createInvocation("wsl://Ubuntu-24.04/root/pi", ["--mode", "rpc"], { wslCwd: "/root/ba cli" });

	assert.deepEqual(Array.from(invocation.args), ["-d", "Ubuntu-24.04", "-u", "root", "--cd", "/root/ba cli", "pi", "--mode", "rpc"]);
	assert.equal(invocation.wsl.distro, "Ubuntu-24.04");
});

test("keeps a validated Linux custom path as the persisted WSL setting", async () => {
	const { PiLocator } = loadPiLocatorModule("win32", {}, tmpdir(), {
		"node:child_process": {
			execFile: (_command, _args, _options, callback) => callback(null, "0.80.0\n", ""),
			execFileSync: () => "",
		},
	});
	const locator = new PiLocator();

	assert.equal(locator.resolveCommand("/opt/pi", true, "Ubuntu-24.04", "dev"), "wsl://Ubuntu-24.04/dev//opt/pi");
	const result = await locator.validateCustomPath("/opt/pi", true, "Ubuntu-24.04", "dev");

	assert.equal(result.installed, true);
	assert.equal(result.command, "/opt/pi");
});

// ── customPiPath 失效回退 ────────────────────────────────────────────────

test("resolveCommand falls back to auto-detection when customPiPath is stale (file gone)", () => {
	const root = join(tmpdir(), `pi-desktop-locator-stale-${process.pid}-${Date.now()}`);
	const pathDir = join(root, "path-bin");
	mkdirSync(pathDir, { recursive: true });
	writeFileSync(join(pathDir, "pi.cmd"), "@echo off\r\n", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule(
			"win32",
			{
				// PATH 里有一个真实候选（模拟 mise/nvm 目录），customPiPath 指向已删除的旧路径
				PATH: pathDir,
				LOCALAPPDATA: join(root, "Local"),
				APPDATA: join(root, "Roaming"),
			},
			root,
		);
		const locator = new PiLocator();
		const stale = join(root, "old-version", "pi.cmd"); // 文件不存在
		const resolved = locator.resolveCommand(stale, false, undefined, undefined);
		// 必须回退到自动扫描找到的候选，而不是把失效路径原样返回
		assert.equal(resolved, join(pathDir, "pi.cmd"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("resolveCommand keeps a valid customPiPath (still takes priority)", () => {
	const root = join(tmpdir(), `pi-desktop-locator-valid-${process.pid}-${Date.now()}`);
	const customDir = join(root, "custom");
	mkdirSync(customDir, { recursive: true });
	writeFileSync(join(customDir, "pi.cmd"), "@echo off\r\n", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { PATH: join(root, "path-bin") }, root);
		const custom = join(customDir, "pi.cmd");
		const resolved = new PiLocator().resolveCommand(custom, false, undefined, undefined);
		assert.equal(resolved, custom);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("resolveCommand auto-detects omp from PATH when pi is absent", () => {
	const root = join(tmpdir(), `pi-desktop-locator-omp-${process.pid}-${Date.now()}`);
	const pathDir = join(root, "path-bin");
	mkdirSync(pathDir, { recursive: true });
	writeFileSync(join(pathDir, "omp"), "#!/usr/bin/env bun\n", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("linux", { PATH: pathDir }, root);
		assert.equal(new PiLocator().resolveCommand(undefined, false, undefined, undefined), join(pathDir, "omp"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("resolveCommand auto-detects omp.cmd on Windows when pi is absent", () => {
	const root = join(tmpdir(), `pi-desktop-locator-omp-win-${process.pid}-${Date.now()}`);
	const pathDir = join(root, "path-bin");
	mkdirSync(pathDir, { recursive: true });
	writeFileSync(join(pathDir, "omp.cmd"), "@echo off\r\n", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { PATH: pathDir, LOCALAPPDATA: join(root, "Local"), APPDATA: join(root, "Roaming") }, root);
		assert.equal(new PiLocator().resolveCommand(undefined, false, undefined, undefined), join(pathDir, "omp.cmd"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("resolveCommand keeps pi ahead of omp even when omp appears earlier in PATH", () => {
	const root = join(tmpdir(), `pi-desktop-locator-omp-pref-${process.pid}-${Date.now()}`);
	const ompDir = join(root, "bin-a");
	const piDir = join(root, "bin-b");
	mkdirSync(ompDir, { recursive: true });
	mkdirSync(piDir, { recursive: true });
	writeFileSync(join(ompDir, "omp"), "#!/usr/bin/env bun\n", "utf8");
	writeFileSync(join(piDir, "pi"), "#!/usr/bin/env node\n", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("linux", { PATH: `${ompDir}${delimiter}${piDir}` }, root);
		assert.equal(new PiLocator().resolveCommand(undefined, false, undefined, undefined), join(piDir, "pi"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("resolveCommand auto-detects Windows standalone omp.exe under LOCALAPPDATA\\omp without npm/bun", () => {
	const root = join(tmpdir(), `pi-desktop-locator-omp-native-${process.pid}-${Date.now()}`);
	const localAppData = join(root, "Local");
	const ompDir = join(localAppData, "omp");
	const ompExe = join(ompDir, "omp.exe");
	mkdirSync(ompDir, { recursive: true });
	writeFileSync(ompExe, "MZ", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { PATH: "", LOCALAPPDATA: localAppData, APPDATA: join(root, "Roaming"), PI_INSTALL_DIR: "" }, root);
		const locator = new PiLocator();
		assert.ok(locator.getSearchDirs().includes(ompDir), "getSearchDirs 应包含官方安装脚本的 %LOCALAPPDATA%\\omp");
		assert.equal(locator.resolveCommand(undefined, false, undefined, undefined), ompExe);
		const invocation = locator.createInvocation(ompExe, ["--mode", "acp"]);
		assert.equal(invocation.command, ompExe);
		assert.deepEqual([...invocation.args], ["--mode", "acp"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("PI_INSTALL_DIR overrides the standalone omp install directory", () => {
	const root = join(tmpdir(), `pi-desktop-locator-omp-custom-${process.pid}-${Date.now()}`);
	const customDir = join(root, "custom-omp");
	const ompExe = join(customDir, "omp.exe");
	mkdirSync(customDir, { recursive: true });
	writeFileSync(ompExe, "MZ", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { PATH: "", LOCALAPPDATA: join(root, "Local"), APPDATA: join(root, "Roaming"), PI_INSTALL_DIR: customDir }, root);
		const locator = new PiLocator();
		assert.ok(locator.getSearchDirs().includes(customDir));
		assert.equal(locator.resolveCommand(undefined, false, undefined, undefined), ompExe);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("normalizeCustomPath keeps wsl:// markers intact (not treated as local files)", () => {
	const { PiLocator } = loadPiLocatorModule("win32", { PATH: "" }, tmpdir());
	// wsl:// 是标记串而非文件路径：Windows 补全 .cmd/.exe 必须跳过它，existsSync 检查也不得误伤
	assert.equal(new PiLocator().normalizeCustomPath("wsl://Ubuntu-24.04/root/pi"), "wsl://Ubuntu-24.04/root/pi");
});

test("resolveCommand falls back for unsupported .ps1 shims even when the file exists", () => {
	const root = join(tmpdir(), `pi-desktop-locator-ps1-${process.pid}-${Date.now()}`);
	const pathDir = join(root, "path-bin");
	mkdirSync(pathDir, { recursive: true });
	writeFileSync(join(pathDir, "pi.cmd"), "@echo off\r\n", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { PATH: pathDir, LOCALAPPDATA: join(root, "Local"), APPDATA: join(root, "Roaming") }, root);
		const ps1 = join(root, "pi.ps1");
		writeFileSync(ps1, "# shim\n", "utf8");
		const resolved = new PiLocator().resolveCommand(ps1, false, undefined, undefined);
		assert.equal(resolved, join(pathDir, "pi.cmd"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// ── WSL which 不得同步卡住主进程 ─────────────────────────────────

test("resolveCommand never calls execFileSync to probe WSL which pi", () => {
	let syncCalls = 0;
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", { PATH: "", Path: "" }, tmpdir(), {
		"node:child_process": {
			execFile: (_command, _args, _options, callback) => callback(null, "/usr/bin/pi\n", ""),
			execFileSync: () => {
				syncCalls += 1;
				return "";
			},
		},
	});
	resetWslCommandCache();
	const resolved = new PiLocator().resolveCommand(undefined, true, "Ubuntu-24.04", "dev");
	assert.equal(syncCalls, 0);
	// 缓存未预热时不得同步 which，但仍必须保持 WSL 边界，不能回退到宿主机 pi。
	assert.equal(resolved, "wsl://Ubuntu-24.04/dev/pi");
});

test("warmWslCommand caches the absolute linux pi path reported by the probe", async () => {
	let syncCalls = 0;
	let probeCalls = 0;
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), {
		"node:child_process": {
			execFile: (_command, args, _options, callback) => {
				if (isWslProbeArgs(args)) {
					probeCalls += 1;
					callback(null, FNM_PROBE_OUTPUT, "");
					return;
				}
				callback(null, "0.80.0\n", "");
			},
			execFileSync: () => {
				syncCalls += 1;
				return "";
			},
		},
	});
	resetWslCommandCache();
	const locator = new PiLocator();
	const warmed = await locator.warmWslCommand("Ubuntu-24.04", "dev");
	// 缓存的必须是探测到的绝对路径，而不是裸 `pi`：启动时同样不依赖 PATH
	assert.equal(warmed, `wsl://Ubuntu-24.04/dev/${FNM_PI}`);
	assert.equal(locator.resolveCommand(undefined, true, "Ubuntu-24.04", "dev"), warmed);
	await locator.warmWslCommand("Ubuntu-24.04", "dev");
	assert.equal(probeCalls, 1, "第二次 warm 应命中缓存");
	assert.equal(syncCalls, 0, "探测不得走同步子进程");
});

test("wsl invocation execs the absolute pi path with node bin injected into PATH", async () => {
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), { "node:child_process": mockWslProbe({ probeOutput: FNM_PROBE_OUTPUT }) });
	resetWslCommandCache();
	const locator = new PiLocator();
	const command = await locator.warmWslCommand("Ubuntu-24.04", "dev");
	const invocation = locator.createInvocation(command, ["--mode", "rpc"], { wslCwd: "/home/dev/my project" });

	// wsl.exe 由 resolveWslExe 定位（System32 / Sysnative / PATH 回退），这里只断言落在 wsl.exe 上
	assert.match(invocation.command, /wsl(\.exe)?$/i);
	// -e：不让 wsl.exe 把参数拼成命令行交给默认 shell 二次解析（空格/引号安全）
	const execIndex = invocation.args.indexOf("-e");
	assert.ok(execIndex > 0, "缺少 -e exec 分隔符");
	eqDeep(invocation.args.slice(execIndex, execIndex + 2), ["-e", "/usr/bin/env"]);
	assert.ok(invocation.args[execIndex + 2].startsWith(`PATH=${FNM_NODE_BIN}:`), `PATH 注入缺失：${invocation.args[execIndex + 2]}`);
	eqDeep(invocation.args.slice(-3), [FNM_PI, "--mode", "rpc"]);
	eqDeep(invocation.args.slice(0, 7), ["-d", "Ubuntu-24.04", "-u", "dev", "--cd", "/home/dev/my project", "-e"]);
});

test("wsl pi check uses exactly the same exec args as the launch path", async () => {
	const captured = [];
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), {
		"node:child_process": {
			execFile: (command, args, _options, callback) => {
				captured.push(args);
				if (isWslProbeArgs(args)) {
					callback(null, FNM_PROBE_OUTPUT, "");
					return;
				}
				callback(null, "0.85.1\n", "");
			},
			execFileSync: () => "",
		},
	});
	resetWslCommandCache();
	const locator = new PiLocator();
	const status = await locator.check(undefined, true, "Ubuntu-24.04", "dev");

	assert.equal(status.installed, true);
	assert.equal(status.version, "0.85.1");
	// 探测后紧跟的那次 --version 校验，参数结构必须与 createInvocation 一致
	const checkArgs = captured[captured.length - 1];
	eqDeep(checkArgs, ["-d", "Ubuntu-24.04", "-u", "dev", "-e", "/usr/bin/env", `PATH=${FNM_NODE_BIN}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, FNM_PI, "--version"]);
	// 同一份参数也能由 createInvocation 产出：探测通过 == 可启动
	eqDeep(locator.createInvocation(`wsl://Ubuntu-24.04/dev/${FNM_PI}`, ["--version"]).args, checkArgs);
	// 诊断展示用 command 带上绝对路径，用户能直接复制到 WSL 终端验证
	assert.equal(status.command, `wsl -d Ubuntu-24.04 -u dev ${FNM_PI}`);
});

test("listInstallations in wsl mode returns the distro pi as the only source (m00534)", async () => {
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), {
		"node:child_process": mockWslProbe({ probeOutput: FNM_PROBE_OUTPUT, version: "0.80.8" }),
	});
	resetWslCommandCache();
	const locator = new PiLocator();
	const installations = await locator.listInstallations(undefined, true, "Ubuntu-24.04", "dev");

	// WSL 模式只列发行版内这一份：设置页「Pi 命令来源」要能显示 WSL pi 的路径/版本，
	// 而不是一片空白（旧实现直接返回 []，用户不知道当前用的是谁）。
	assert.equal(installations.length, 1);
	const [installation] = installations;
	assert.equal(installation.source, "wsl");
	assert.equal(installation.path, FNM_PI);
	assert.equal(installation.realPath, FNM_PI);
	assert.equal(installation.version, "0.80.8");
	assert.equal(installation.isActive, true);

	// 用户存了自定义 Linux 路径时：列表跟着切到那份路径，而不是发行版默认 pi。
	const customInstallations = await locator.listInstallations("/opt/my-pi/bin/pi", true, "Ubuntu-24.04", "dev");
	assert.equal(customInstallations.length, 1);
	assert.equal(customInstallations[0].path, "/opt/my-pi/bin/pi");
	assert.equal(customInstallations[0].source, "wsl");
});

test("listInstallations in wsl mode returns [] when the distro has no pi", async () => {
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), {
		"node:child_process": {
			execFile: (_command, args, _options, callback) => {
				// 探测说没装 pi；之后任何 --version 校验（含回退裸 pi 标记）都必须失败
				if (isWslProbeArgs(args)) callback(null, "PIDECK_MISS=1\n", "");
				else callback(new Error("not found"), "", "");
			},
			execFileSync: () => "",
		},
	});
	resetWslCommandCache();
	const locator = new PiLocator();
	const installations = await locator.listInstallations(undefined, true, "Ubuntu-24.04", "dev");
	// 数组来自沙箱模块（不同 realm），deepStrictEqual 会因原型不同误报；用长度断言
	assert.equal(installations.length, 0);
});

test("a windows interop probe hit is not treated as a wsl installation", async () => {
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), { "node:child_process": mockWslProbe({ probeOutput: "PIDECK_PI=/mnt/c/Users/dev/AppData/Roaming/npm/pi\n" }) });
	resetWslCommandCache();
	const locator = new PiLocator();
	const warmed = await locator.warmWslCommand("Ubuntu-24.04", "dev");
	// /mnt/* 是 appendWindowsPath 带进来的宿主机 shim，不能当 WSL pi 用
	assert.equal(warmed, undefined);
	assert.equal(locator.resolveCommand(undefined, true, "Ubuntu-24.04", "dev"), "wsl://Ubuntu-24.04/dev/pi");
});

test("negative wsl probe is cached until the ttl expires", async () => {
	let probeCalls = 0;
	let now = 1_000;
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), { "node:child_process": countingProbe(() => (probeCalls += 1), "PIDECK_MISS=1\n") }, { Date: { now: () => now } });
	resetWslCommandCache();
	const locator = new PiLocator();

	assert.equal(await locator.warmWslCommand("Ubuntu-24.04", "dev"), undefined);
	assert.equal(probeCalls, 1);
	// TTL 内重复 warm：命中负缓存，不再打 wsl.exe
	assert.equal(await locator.warmWslCommand("Ubuntu-24.04", "dev"), undefined);
	assert.equal(probeCalls, 1, "负缓存 TTL 内不得重复探测");

	// 超过负缓存 TTL：用户可能刚在 WSL 里装完 pi，必须能自动恢复
	now += 61_000;
	assert.equal(await locator.warmWslCommand("Ubuntu-24.04", "dev"), undefined);
	assert.equal(probeCalls, 2, "负缓存过期后应重新探测");
});

test("force re-probes wsl even when a positive result is cached", async () => {
	let probeCalls = 0;
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), {
		"node:child_process": {
			execFile: (_command, args, _options, callback) => {
				if (isWslProbeArgs(args)) {
					probeCalls += 1;
					callback(null, FNM_PROBE_OUTPUT, "");
					return;
				}
				callback(null, "0.85.1\n", "");
			},
			execFileSync: () => "",
		},
	});
	resetWslCommandCache();
	const locator = new PiLocator();
	await locator.warmWslCommand("Ubuntu-24.04", "dev");
	await locator.warmWslCommand("Ubuntu-24.04", "dev");
	assert.equal(probeCalls, 1);

	// 设置页显式重检 / 切换 distro 后保存：忽略正缓存重新探测
	await locator.warmWslCommand("Ubuntu-24.04", "dev", { force: true });
	assert.equal(probeCalls, 2);
});

test("a custom wsl pi path derives its own node bin dir instead of inheriting the probe cache", async () => {
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), { "node:child_process": mockWslProbe({ probeOutput: FNM_PROBE_OUTPUT }) });
	resetWslCommandCache();
	const locator = new PiLocator();
	await locator.warmWslCommand("Ubuntu-24.04", "dev");

	// 用户手动指定了另一个 node 版本下的 pi：不得把探测缓存的 node 目录前置到 PATH
	const invocation = locator.createInvocation("wsl://Ubuntu-24.04/dev//opt/other-node/bin/pi", ["--version"]);
	const execIndex = invocation.args.indexOf("-e");
	assert.ok(invocation.args[execIndex + 2].startsWith("PATH=/opt/other-node/bin:"), invocation.args[execIndex + 2]);
});

test("checkWslInstallation reports the resolved linux path for the settings page", async () => {
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), { "node:child_process": mockWslProbe({ probeOutput: FNM_PROBE_OUTPUT }) });
	resetWslCommandCache();
	const status = await new PiLocator().checkWslInstallation("Ubuntu-24.04", "dev", { force: true });
	assert.equal(status.installed, true);
	assert.equal(status.piPath, FNM_PI);
	assert.equal(status.version, "0.85.1");
});

test("checkWslInstallation reports not-installed when the probe finds nothing", async () => {
	const { PiLocator, resetWslCommandCache } = loadPiLocatorModule("win32", {}, tmpdir(), { "node:child_process": mockWslProbe({ probeOutput: "PIDECK_MISS=1\n" }) });
	resetWslCommandCache();
	const status = await new PiLocator().checkWslInstallation("Ubuntu-24.04", "dev");
	assert.equal(status.installed, false);
	assert.equal(status.piPath, undefined);
});

// ── Windows .cmd 垫片：还原成 node + JS 入口直启 ──────────────────────────
//
// 经 cmd.exe /c 启动 npm 垫片有三个硬伤（实测确认）：
//   1) 命令行上限 8191 字符（CreateProcess 的 1/4），技能白名单逐条 --skill 注入时超长起不来；
//   2) 参数里的 %VAR% 会被 cmd 展开，路径被静默改写（加双引号也挡不住）；
//   3) 子进程树多一层 cmd.exe，kill() 只杀 cmd，真正的 pi(node) 变孤儿继续跑。
// 还原 entry 后 spawn 直接按 CreateProcess 规则传参，三点同时消除。

/** 真实 npm 生成的 pi.cmd 形态（取自 @earendil-works/pi-coding-agent 的全局安装）。 */
const NPM_PI_CMD = [
	"@ECHO off",
	"GOTO start",
	":find_dp0",
	"SET dp0=%~dp0",
	"EXIT /b",
	":start",
	"SETLOCAL",
	"CALL :find_dp0",
	"",
	'IF EXIST "%dp0%\\node.exe" (',
	'  SET "_prog=%dp0%\\node.exe"',
	") ELSE (",
	'  SET "_prog=node"',
	"  SET PATHEXT=%PATHEXT:;.JS;=;%",
	")",
	"",
	// eslint-disable-next-line no-useless-concat
	'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js" %*',
	"",
].join("\r\n");

/** 造一个「垫片 + 同目录 node.exe + node_modules 入口」的完整假安装。 */
function makeNpmShimInstall(shimBody = NPM_PI_CMD, entryRel = "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js") {
	const root = join(tmpdir(), `pi-desktop-locator-shim-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const binDir = join(root, "npm");
	mkdirSync(join(binDir, dirname(entryRel)), { recursive: true });
	const piCmd = join(binDir, "pi.cmd");
	writeFileSync(piCmd, shimBody, "utf8");
	writeFileSync(join(binDir, "node.exe"), "", "utf8");
	writeFileSync(join(binDir, entryRel), "console.log('pi')", "utf8");
	return { root, binDir, piCmd, entry: join(binDir, entryRel), nodeExe: join(binDir, "node.exe") };
}

test("Windows npm .cmd shim is launched via node + entry instead of cmd.exe", () => {
	const { root, binDir, piCmd, entry, nodeExe } = makeNpmShimInstall();
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--mode", "rpc"]);

		// 关键：不再经过 cmd.exe，proc.kill() 直接命中 pi 本体
		assert.ok(!/cmd\.exe$/i.test(invocation.command), `仍走了 cmd：${invocation.command}`);
		assert.equal(invocation.command, nodeExe, "应优先用与 pi 同目录的 node.exe");
		eqDeep(invocation.args, [entry, "--mode", "rpc"]);
		assert.equal(invocation.shell, false);
		// cmd 专属的引号包装必须整体消失：参数由 spawn 按 CreateProcess 规则转义
		assert.equal(invocation.windowsVerbatimArguments, undefined);
		assert.equal(invocation.pathPrefix, binDir);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("nodeArgs precede direct JS and npm shim entries but never reach other launch channels", () => {
	const { root, piCmd, entry, nodeExe } = makeNpmShimInstall();
	try {
		const { PiLocator } = loadPiLocatorModule("win32", {}, root);
		const locator = new PiLocator();
		const args = ["--mode", "rpc"];
		const nodeArgs = ["--optimize-for-size", "--max-semi-space-size=1"];
		for (const command of [entry, piCmd]) {
			eqDeep(locator.createInvocation(command, args, { nodeArgs }).args, [...nodeArgs, entry, ...args]);
			eqDeep(locator.createInvocation(command, args).args, [entry, ...args]);
		}
		rmSync(entry);
		for (const command of [piCmd, nodeExe, "wsl://Ubuntu-24.04/root/pi"]) {
			eqDeep(locator.createInvocation(command, args, { nodeArgs }), locator.createInvocation(command, args));
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("Windows omp.cmd is launched via bun, not node", () => {
	const shim = [
		"@ECHO off",
		"GOTO start",
		":find_dp0",
		"SET dp0=%~dp0",
		"EXIT /b",
		":start",
		"SETLOCAL",
		"CALL :find_dp0",
		"",
		'IF EXIST "%dp0%\\bun.exe" (',
		'  SET "_prog=%dp0%\\bun.exe"',
		") ELSE (",
		'  SET "_prog=bun"',
		")",
		"",
		'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@oh-my-pi\\pi-coding-agent\\dist\\cli.js" %*',
		"",
	].join("\r\n");
	const { root, binDir, piCmd, entry } = makeNpmShimInstall(shim, "node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js");
	const bunExe = join(binDir, "bun.exe");
	writeFileSync(bunExe, "", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--mode", "rpc", "--offline"], { nodeArgs: ["--optimize-for-size"] });
		assert.equal(invocation.command, bunExe);
		eqDeep(invocation.args, [entry, "--mode", "rpc", "--offline"]);
		assert.equal(invocation.windowsLaunch?.channel, "bun-direct");
		assert.equal(invocation.pathPrefix, binDir);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("Windows shim falls back to bare node.exe when no sibling node exists", () => {
	const { root, binDir, piCmd, entry } = makeNpmShimInstall();
	rmSync(join(binDir, "node.exe"), { force: true });
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--version"]);
		// 与垫片自身的 ELSE 分支一致：同目录无 node.exe 时回退到 PATH 上的 node
		assert.equal(invocation.command, "node.exe");
		eqDeep(invocation.args, [entry, "--version"]);
		assert.equal(invocation.pathPrefix, undefined);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("Windows shim falls back to cmd.exe when the referenced entry is missing", () => {
	const { root, piCmd, entry } = makeNpmShimInstall();
	rmSync(entry, { force: true });
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--version"]);
		// 入口不存在说明垫片形态与预期不符：必须原样回到改动前的 cmd 行为，不能盲启
		assert.match(invocation.command.toLowerCase(), /cmd\.exe$/);
		assert.equal(invocation.windowsVerbatimArguments, true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("Windows shim falls back to cmd.exe for a hand-written wrapper", () => {
	const body = '@echo off\r\npowershell -File "%~dp0\\pi.ps1" %*\r\n';
	const { root, piCmd } = makeNpmShimInstall(body);
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--version"]);
		assert.match(invocation.command.toLowerCase(), /cmd\.exe$/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// npm 12 起 npm.cmd/npx.cmd 换成变量式垫片：`SET "NPM_CLI_JS=%~dp0\node_modules\npm\bin\npm-cli.js"`
// + 执行行 `"%NODE_EXE%" "%NPM_CLI_JS%" %*`。按全文取第一个 `node_modules\...js` 会抓到变量赋值里的
// `npm-prefix.js`——实测把「装包」跑成「打印前缀」（exit 0 却什么都没装）。入口变量还可能被 prefix
// 覆盖，静态解析给不出与 cmd 等价的目标，所以这种形态必须回退 cmd.exe 而不是猜。
test("npm 12+ 的变量式 .cmd 垫片回退 cmd.exe（不再误取 npm-prefix.js）", () => {
	const body = [
		":: Created by npm, please don't edit manually.",
		"@ECHO OFF",
		"",
		"SETLOCAL",
		"",
		'SET "NODE_EXE=%~dp0\\node.exe"',
		'IF NOT EXIST "%NODE_EXE%" (',
		'  SET "NODE_EXE=node"',
		")",
		"",
		'SET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"',
		'SET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"',
		`FOR /F "delims=" %%F IN ('CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"') DO (`,
		'  SET "NPM_PREFIX_NPM_CLI_JS=%%F\\node_modules\\npm\\bin\\npm-cli.js"',
		")",
		'IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (',
		'  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"',
		")",
		"",
		'"%NODE_EXE%" "%NPM_CLI_JS%" %*',
		"",
	].join("\r\n");
	const { root, binDir, piCmd } = makeNpmShimInstall(body, "node_modules/npm/bin/npm-cli.js");
	// 两个入口都存在：旧实现会命中第一个（npm-prefix.js）并误判成 node 直启。
	writeFileSync(join(binDir, "node_modules", "npm", "bin", "npm-prefix.js"), "console.log('prefix')", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["install", "-g", "pkg"]);
		assert.match(invocation.command.toLowerCase(), /cmd\.exe$/, "入口在运行时才定，必须回退 cmd.exe");
		assert.equal(invocation.windowsVerbatimArguments, true);
		assert.match(invocation.windowsLaunch?.reason ?? "", /变量式|无法静态解析/);
		// 关键回归：绝不能把变量赋值里的 npm-prefix.js 当成入口。
		assert.ok(!invocation.args.some((arg) => arg.includes("npm-prefix.js")), `不得解析出 npm-prefix.js：${invocation.args.join(" ")}`);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("Windows shim rejects an entry pointing outside the shim directory", () => {
	// 垫片来自用户磁盘，属于不可信输入：node_modules 之外的路径必须拒绝。
	const body = '@echo off\r\nnode "%dp0%\\node_modules\\..\\..\\evil.js" %*\r\n';
	const { root, binDir, piCmd } = makeNpmShimInstall(body);
	writeFileSync(join(binDir, "..", "evil.js"), "console.log('nope')", "utf8");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--version"]);
		assert.match(invocation.command.toLowerCase(), /cmd\.exe$/, "逃逸路径不得被接管");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a 30k-char skill whitelist no longer rides on a cmd command line", () => {
	const { root, piCmd } = makeNpmShimInstall();
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		// 复刻技能白名单注入：--no-skills + 逐条 --skill <路径>
		const args = ["--no-skills"];
		for (let i = 0; i < 300; i += 1) args.push("--skill", `C:\\skills\\skill-${i}\\SKILL.md`);
		const invocation = new PiLocator().createInvocation(piCmd, args);
		const total = invocation.args.reduce((n, a) => n + a.length + 1, 0);

		assert.ok(total > 8191, `构造的场景应超过 cmd 上限，实际 ${total}`);
		// 走 node 直启：8191 上限不再适用，且没有 windowsVerbatimArguments 的手工引号路径
		assert.equal(invocation.windowsVerbatimArguments, undefined);
		assert.equal(invocation.shell, false);
		assert.equal(invocation.args.length, args.length + 1, "JS 入口 + 原参数应完整保留");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("resolveArgCharBudget follows the actual launch channel instead of a worst-case constant", () => {
	// 各通道的命令行上限差 4 倍，预算必须跟随实际通道。一刀切取最坏值（cmd.exe 8191）
	// 会在技能数刚过百时就关掉「禁用技能」，而 npm/pnpm 用户实际走的是 node 直启（32767）。
	const { root, binDir, piCmd, entry } = makeNpmShimInstall();
	try {
		const win = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const locator = new win.PiLocator();

		// npm .cmd 垫片会被还原成 node 直启 → 按 CreateProcess 上限给预算
		assert.equal(locator.resolveArgCharBudget(piCmd), win.CREATE_PROCESS_ARG_CHAR_BUDGET);
		assert.ok(win.CREATE_PROCESS_ARG_CHAR_BUDGET >= 20000, `node 直启预算应能容纳几百个技能，实际 ${win.CREATE_PROCESS_ARG_CHAR_BUDGET}`);
		// 回归防线：预算若被改回「统一按 cmd.exe 取」，这条会失败
		assert.ok(win.CREATE_PROCESS_ARG_CHAR_BUDGET > win.CMD_EXE_ARG_CHAR_BUDGET * 3, "node 直启预算必须显著高于 cmd.exe，否则又回到一刀切误拦");

		// 手写包装（垫片形态不符预期）→ 回退 cmd.exe，预算同步坍缩
		const wrapper = join(binDir, "pi-wrapper.cmd");
		writeFileSync(wrapper, '@echo off\r\npowershell -File "%~dp0\\pi.ps1" %*\r\n', "utf8");
		assert.equal(locator.resolveArgCharBudget(wrapper), win.CMD_EXE_ARG_CHAR_BUDGET);

		// 裸命令名（PATH 解析而非文件路径）同样落到 cmd.exe
		assert.equal(locator.resolveArgCharBudget("pi"), win.CMD_EXE_ARG_CHAR_BUDGET);

		// 直接跑 JS 源文件：由 node 启动，走 CreateProcess
		assert.equal(locator.resolveArgCharBudget(entry), win.CREATE_PROCESS_ARG_CHAR_BUDGET);

		// WSL：wsl.exe 同样由 CreateProcess 拉起，受同一上限约束
		assert.equal(locator.resolveArgCharBudget("wsl://Ubuntu-24.04/root/pi"), win.CREATE_PROCESS_ARG_CHAR_BUDGET);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}

	// 非 Windows 走 execve，上限是系统 ARG_MAX（Linux ≥2MB / macOS ≥1MB），实际不限制
	for (const platform of ["linux", "darwin"]) {
		const mod = loadPiLocatorModule(platform);
		assert.equal(new mod.PiLocator().resolveArgCharBudget("/usr/local/bin/pi"), mod.UNLIMITED_ARG_CHAR_BUDGET, `${platform} 不应受 Windows 命令行上限约束`);
	}
});

/**
 * 本地安装（node_modules/.bin/*.cmd）垫片：`"%dp0%\..\<包>\bin\<脚本>"`，入口通常无扩展名。
 * 此前只认「%dp0%\node_modules\...」的全局形态，本地形态一律落回 cmd.exe——
 * 用户看到命令行里有 cmd.exe 就会以为「改成 node 启动」没生效（现场误判）。
 */
function makeLocalBinShim(entryBody, entryRel = "node_modules/some-cli/bin/run") {
	const root = join(tmpdir(), `pi-desktop-locator-local-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const binDir = join(root, "node_modules", ".bin");
	mkdirSync(join(root, "node_modules", "some-cli", "bin"), { recursive: true });
	mkdirSync(binDir, { recursive: true });
	const piCmd = join(binDir, "pi.cmd");
	writeFileSync(piCmd, ["@ECHO off", "SETLOCAL", "CALL :find_dp0", 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', ")", 'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\..\\some-cli\\bin\\run" %*', ""].join("\r\n"), "utf8");
	writeFileSync(join(root, entryRel), entryBody, "utf8");
	return { root, binDir, piCmd, entry: join(root, entryRel) };
}

test("local node_modules/.bin shim with a node shebang is launched via node (not cmd.exe)", () => {
	const { root, piCmd, entry } = makeLocalBinShim("#!/usr/bin/env node\nconsole.log('pi')\n");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--mode", "rpc"]);

		assert.equal(invocation.command, "node.exe", "同目录无 node.exe 时回退 PATH 上的 node");
		eqDeep(invocation.args, [entry, "--mode", "rpc"]);
		assert.equal(invocation.shell, false);
		assert.equal(invocation.windowsVerbatimArguments, undefined, "node 直启不该走 cmd 的手工引号路径");
		eqDeep(invocation.windowsLaunch, { channel: "node-direct", entry });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("local .bin shim pointing at a non-node script stays on cmd.exe and reports why", () => {
	// 无扩展名 + shebang 不是 node：不能当 JS 入口跑，必须留在 cmd.exe（由 shell 自己解释）。
	const { root, piCmd } = makeLocalBinShim("#!/bin/sh\necho hi\n");
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--version"]);

		assert.match(invocation.command.toLowerCase(), /cmd\.exe$/);
		assert.equal(invocation.windowsLaunch.channel, "cmd-shim");
		assert.match(invocation.windowsLaunch.reason ?? "", /JS 入口不存在/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("cmd.exe fallback carries a reason so 'why not node' is answerable from diagnostics", () => {
	const { root, piCmd, entry } = makeNpmShimInstall();
	rmSync(entry, { force: true });
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--version"]);
		assert.equal(invocation.windowsLaunch.channel, "cmd-shim");
		assert.match(invocation.windowsLaunch.reason ?? "", /nvm\/pnpm 切换版本后残留的旧垫片/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a missing pi.cmd reports 'path does not exist' instead of a silent cmd fallback", () => {
	const { root, piCmd } = makeNpmShimInstall();
	rmSync(piCmd, { force: true });
	try {
		const { PiLocator } = loadPiLocatorModule("win32", { APPDATA: join(root, "Roaming") }, root);
		const invocation = new PiLocator().createInvocation(piCmd, ["--version"]);
		assert.equal(invocation.windowsLaunch.channel, "cmd-shim");
		assert.match(invocation.windowsLaunch.reason ?? "", /pi 路径不存在/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("composeCheckFailure surfaces the first meaningful stderr line instead of the generic copy only", () => {
	const seen = [];
	const { PiLocator } = loadPiLocatorModule("win32");
	// 与 mainProcessT 同形的迷你翻译器：校验的是 composeCheckFailure 的提取逻辑与参数透传，
	// 文案内容本身由 mainProcessI18n 测试覆盖。
	const locator = new PiLocator((key, params) => {
		seen.push({ key, params });
		return key === "mainPi.checkFailedReason" ? `REASON<${params?.reason}>` : `BASE<${key}>`;
	});
	// ANSI 噪音行（清洗后为空）被跳过，真实原因取自第一条非空行；其余行丢弃
	const composed = locator.composeCheckFailure("\x1b[0m\r\n/home/user/.volta/bin/pi: No such file or directory\r\nwsl: second line dropped");
	assert.equal(composed, "REASON</home/user/.volta/bin/pi: No such file or directory>");
	assert.ok(!composed.includes("\x1b"));
	// 全空输入回落到通用文案键
	assert.equal(locator.composeCheckFailure("  \r\n\t\n"), "BASE<mainPi.checkFailed>");
	// 超长首行截断到 160 字符 + 省略号
	const truncated = locator.composeCheckFailure("x".repeat(300));
	assert.equal(truncated, `REASON<${"x".repeat(160)}…>`);
});

test("composeCheckFailure 取 Node 异常行而不是崩溃栈首行，并带上 env node 版本（#484）", () => {
	const { PiLocator } = loadPiLocatorModule("darwin");
	const locator = new PiLocator((key, params) => (key === "mainPi.checkFailedReason" ? `REASON<${params?.reason}>` : `BASE<${key}>`));
	// node 太旧时 pi 的真实 stderr：首行只有 chunk 地址，缺哪个 API 在后面的异常行里。
	const raw = [
		"file:///Users/me/.npm-global/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-44DLKSKE.js:47",
		"        throw new TypeError('zlib.createZstdDecompress is not a function');",
		"        ^",
		"",
		"TypeError: zlib.createZstdDecompress is not a function",
		"    at Object.<anonymous> (file:///Users/me/.npm-global/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-44DLKSKE.js:47:15)",
	].join("\n");
	assert.equal(locator.composeCheckFailure(raw, "v22.14.0"), "REASON<TypeError: zlib.createZstdDecompress is not a function (node v22.14.0)>");
	// 未知 node 版本时不编造后缀；非 JS 异常（ENOENT/Permission denied）仍取第一条非空行
	assert.equal(locator.composeCheckFailure(raw), "REASON<TypeError: zlib.createZstdDecompress is not a function>");
	assert.equal(locator.composeCheckFailure("spawn /opt/stale/bin/pi ENOENT", "v22.14.0"), "REASON<spawn /opt/stale/bin/pi ENOENT>");
});

test("macOS 上 Homebrew 目录排在继承的 PATH 之前（#484：垫片的 env node 必须拿到 brew 新 node）", () => {
	// 模拟 GUI 启动的过期 PATH：/opt/legacy-node/bin 里的旧 node 在 env PATH 最前，brew 不在里面。
	// 只放一个目录：pathDirs 用宿主分隔符切分，多目录在 Windows 开发机上不会拆开。
	const envPath = "/opt/legacy-node/bin";
	const { PiLocator } = loadPiLocatorModule("darwin", { PATH: envPath });
	const locator = new PiLocator();
	const dirs = locator.getSearchDirs();
	assert.ok(dirs.indexOf("/opt/homebrew/bin") < dirs.indexOf("/opt/legacy-node/bin"), `brew bin 必须排在 env PATH 之前：${dirs.slice(0, 6).join(", ")}`);
	// 子进程 PATH 同源：shebang 的 `env node` 就是按它解析的
	const childPath = String(locator.createProcessEnv().PATH);
	assert.ok(childPath.indexOf("/opt/homebrew/bin") < childPath.indexOf("/opt/legacy-node/bin"));
	// 非 darwin 不加这两个目录：不能拿 brew 路径去污染 Linux/Windows 的候选
	const linux = loadPiLocatorModule("linux", { PATH: envPath });
	assert.ok(!new linux.PiLocator().getSearchDirs().includes("/opt/homebrew/bin"));
});

test("runCheck 失败时反查 env node 并把它写进原因与日志（#484）", async () => {
	const stderr = Buffer.from(["file:///opt/stale/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-44DLKSKE.js:47", "        throw new TypeError('zlib.createZstdDecompress is not a function');", "TypeError: zlib.createZstdDecompress is not a function"].join("\n"));
	const calls = [];
	const execFile = (command, args, _options, callback) => {
		calls.push({ command, args });
		if (command === "/usr/bin/env") {
			callback(null, "v22.14.0 /usr/local/bin/node\n", "");
			return;
		}
		if (command === "/bin/sh") {
			callback(null, "", "");
			return;
		}
		callback(Object.assign(new Error("Command failed: pi --version"), { code: 1 }), Buffer.alloc(0), stderr);
	};
	const { PiLocator } = loadPiLocatorModule("darwin", { PATH: "/opt/stale/bin:/usr/bin:/bin" }, tmpdir(), { "node:child_process": { execFile, execFileSync: () => "" } });
	const locator = new PiLocator((key, params) => (key === "mainPi.checkFailedReason" ? `REASON<${params?.reason}>` : `BASE<${key}>`));
	const status = await locator.validateCustomPath("/opt/stale/bin/pi", false, undefined, undefined);
	assert.equal(status.installed, false);
	assert.equal(status.error, "REASON<TypeError: zlib.createZstdDecompress is not a function (node v22.14.0)>");
	assert.ok(
		calls.some((call) => call.command === "/usr/bin/env" && Array.isArray(call.args) && call.args[0] === "node"),
		"失败后必须探一次 env node，否则「PATH 里有旧 node」无从确认",
	);
});

test("a driveless linux path without wsl context reports the actionable copy instead of ENOENT", async () => {
	const { PiLocator } = loadPiLocatorModule("win32");
	const locator = new PiLocator((key) => `KEY<${key}>`);
	// wslEnabled=false（对应设置草稿未提交 / 非 WSL 模式粘贴了 WSL 内路径）：
	// 不再把 Linux 绝对路径当 Windows 文件 spawn（必然 ENOENT + 笼统文案），
	// 而是直接提示先启用/保存 WSL 模式。
	const validated = await locator.validateCustomPath("/home/user/.volta/bin/pi", false, undefined, undefined);
	assert.equal(validated.installed, false);
	assert.equal(validated.error, "KEY<mainPi.linuxPathOutsideWsl>");
	assert.equal(validated.command, "/home/user/.volta/bin/pi");
	// /mnt/c 互操作路径同样命中（不能被当 Windows 可执行文件直接跑）
	const interop = await locator.validateCustomPath("/mnt/c/Users/x/AppData/Roaming/npm/pi", false, undefined, undefined);
	assert.equal(interop.error, "KEY<mainPi.linuxPathOutsideWsl>");
	// wsl:// 标记与 Windows 路径不受护栏影响——分别由 checkWslCommand / runCheck 分支的既有测试覆盖
});

test("getSearchDirs scans XDG fnm layouts and honors FNM_DIR on macOS/Linux (#318)", () => {
	for (const platform of ["darwin", "linux"]) {
		const root = join(tmpdir(), `pi-desktop-locator-fnm-xdg-${platform}-${process.pid}-${Date.now()}`);
		// 现代版 fnm 的 XDG 数据目录布局（#318 用户的实际布局：~/.local/share/fnm）
		mkdirSync(join(root, ".local", "share", "fnm", "node-versions", "v24.14.1", "installation", "bin"), { recursive: true });
		// FNM_DIR 整体覆盖：另指一处自定义根
		const fnmDir = join(root, "custom-fnm");
		mkdirSync(join(fnmDir, "node-versions", "v22.0.0", "installation", "bin"), { recursive: true });
		try {
			const { PiLocator } = loadPiLocatorModule(platform, { FNM_DIR: fnmDir }, root);
			const dirs = new PiLocator().getSearchDirs();
			assert.ok(dirs.includes(join(root, ".local", "share", "fnm", "node-versions", "v24.14.1", "installation", "bin")), `${platform} should scan XDG fnm node-versions`);
			assert.ok(dirs.includes(join(root, ".local", "share", "fnm", "current", "bin")), `${platform} should scan XDG fnm current/bin`);
			assert.ok(dirs.includes(join(fnmDir, "node-versions", "v22.0.0", "installation", "bin")), `${platform} should honor FNM_DIR override`);
			assert.ok(dirs.includes(join(fnmDir, "current", "bin")), `${platform} should scan FNM_DIR current/bin`);
			// 旧版默认目录 ~/.fnm 仍要扫（向后兼容旧安装）
			assert.ok(dirs.includes(join(root, ".fnm", "current", "bin")), `${platform} keeps scanning legacy ~/.fnm`);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}
});

test("getSearchDirs scans macOS Application Support fnm when XDG_DATA_HOME is unset", () => {
	const root = join(tmpdir(), `pi-desktop-locator-fnm-as-${process.pid}-${Date.now()}`);
	mkdirSync(join(root, "Library", "Application Support", "fnm", "current", "bin"), { recursive: true });
	try {
		const { PiLocator } = loadPiLocatorModule("darwin", { XDG_DATA_HOME: "" }, root);
		const dirs = new PiLocator().getSearchDirs();
		assert.ok(dirs.includes(join(root, "Library", "Application Support", "fnm", "current", "bin")), "macOS XDG data default should be scanned");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
