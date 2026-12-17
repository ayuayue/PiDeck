#!/usr/bin/env node
/**
 * Pi 1.10.0 离线 RPC 大历史加载基准。
 *
 * 目的：用真实 pi 子进程（`--mode rpc`）加载合成的大会话文件，经 `get_state` /
 * `get_messages` / `get_entries` 读取整段历史，测量：
 *   - 启动（含会话加载）与两条历史 RPC 的耗时、响应字节数；
 *   - pi 子进程的实际操作系统内存（RSS / 峰值 / 私有提交）；
 *   - 恢复的轮数（user/assistant/toolResult）与内容哈希是否与生成时一致。
 *
 * 隔离与安全：
 *   - 不发送 prompt，不调用模型，不产生外部请求；同时使用 `--offline`、空 agent 目录、
 *     禁用扩展/技能/工具/MCP/上下文文件/提示词模板/主题；
 *   - HOME、USERPROFILE、PI_CODING_AGENT_DIR、会话目录、临时目录全部指向工作区内临时目录，
 *     运行结束（含 SIGINT/SIGTERM）删除；不读写真实用户配置与凭据，并剥离常见凭据环境变量；
 *   - 只创建临时文件，不改动仓库源码/文档。
 *
 * 用法：
 *   node scripts/benchmark-pi-history.mjs
 *   node scripts/benchmark-pi-history.mjs --turns=200,2000,8000 --rounds=3 --content-bytes=768
 *   node scripts/benchmark-pi-history.mjs --pi=/path/to/node_modules/@earendil-works/pi-coding-agent/dist/cli.js --node=/path/to/node
 *
 * 退出码：0 = 全部轮次验证通过；1 = RPC/恢复校验失败；2 = 环境或参数错误。
 */

import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXPECTED_PI_VERSION = "1.10.0";
const DEFAULT_TURNS = "200,2000,8000";
const DEFAULT_ROUNDS = 3;
const DEFAULT_CONTENT_BYTES = 768;
const IDLE_RPC_TIMEOUT_MS = 120_000;
const STARTUP_TIMEOUT_MS = 180_000;
const SHUTDOWN_GRACE_MS = 8_000;
const MAX_RESPONSE_BYTES = 256 * 1024 * 1024;

const argv = process.argv.slice(2);
const options = {
	turns: parseTurnList(readOption("--turns") ?? DEFAULT_TURNS),
	rounds: parsePositiveInt(readOption("--rounds") ?? String(DEFAULT_ROUNDS), "--rounds"),
	contentBytes: parsePositiveInt(readOption("--content-bytes") ?? String(DEFAULT_CONTENT_BYTES), "--content-bytes"),
	piCli: readOption("--pi") ?? process.env.PI_BENCH_PI_CLI,
	nodeBin: readOption("--node") ?? process.env.PI_BENCH_NODE,
	allowVersionMismatch: argv.includes("--allow-version-mismatch"),
	keepTemp: argv.includes("--keep-temp"),
	jsonOnly: argv.includes("--json"),
	help: argv.includes("--help") || argv.includes("-h"),
};

if (options.help) {
	console.log(usage());
	process.exit(0);
}

const tempRoot = mkdtempSync(path.join(PROJECT_ROOT, ".pi-history-bench-"));
const dirs = {
	home: path.join(tempRoot, "home"),
	agent: path.join(tempRoot, "agent"),
	sessions: path.join(tempRoot, "sessions"),
	work: path.join(tempRoot, "work"),
	tmp: path.join(tempRoot, "tmp"),
};
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
let activeChild = null;
let cleanedUp = false;

process.once("SIGINT", () => handleSignal("SIGINT", 130));
process.once("SIGTERM", () => handleSignal("SIGTERM", 143));
process.once("exit", () => cleanupTemp());

function handleSignal(signal, code) {
	console.error(`\n[benchmark] received ${signal}, terminating pi child and cleaning up...`);
	try {
		activeChild?.kill();
	} catch {}
	cleanupTemp();
	process.exit(code);
}

function cleanupTemp() {
	if (cleanedUp) return;
	cleanedUp = true;
	if (options.keepTemp) {
		console.error(`[benchmark] --keep-temp: leaving ${tempRoot}`);
		return;
	}
	try {
		rmSync(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
	} catch (error) {
		console.error(`[benchmark] failed to remove temp dir ${tempRoot}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

/** @returns {number[]} */
function parseTurnList(raw) {
	const list = String(raw)
		.split(",")
		.map((part) => Number(part.trim()))
		.filter((value) => Number.isFinite(value) && value >= 0);
	if (list.length === 0) fail("--turns must be a comma-separated list of non-negative integers", 2);
	const unique = [...new Set(list.map((value) => Math.floor(value)))].sort((a, b) => a - b);
	if (unique[0] !== 0) unique.unshift(0);
	return unique;
}

function parsePositiveInt(raw, flag) {
	const value = Number(raw);
	if (!Number.isInteger(value) || value <= 0) fail(`${flag} must be a positive integer`, 2);
	return value;
}

function readOption(flag) {
	const prefix = `${flag}=`;
	const withEquals = argv.find((arg) => arg.startsWith(prefix));
	if (withEquals) return withEquals.slice(prefix.length);
	const index = argv.indexOf(flag);
	return index >= 0 ? argv[index + 1] : undefined;
}

function fail(message, code = 2) {
	console.error(`[benchmark] ${message}`);
	cleanupTemp();
	process.exit(code);
}

function usage() {
	return `Pi 1.10.0 offline RPC large-history benchmark

Usage:
  node scripts/benchmark-pi-history.mjs [options]

Options:
  --turns=<list>       Comma-separated turn counts, 0 = empty-session baseline (default: ${DEFAULT_TURNS})
  --rounds=<n>         Fresh pi process per round, median reported (default: ${DEFAULT_ROUNDS})
  --content-bytes=<n>  Padding bytes per message body (default: ${DEFAULT_CONTENT_BYTES})
  --pi=<path>          pi coding-agent dist/cli.js (default: auto-detect via project node_modules / mise / PATH)
  --node=<path>        Node binary used to run pi (default: node next to the pi install, else current node)
  --allow-version-mismatch  Permit a pi version other than ${EXPECTED_PI_VERSION}
  --keep-temp          Keep the isolated temp workspace (debug only; default removes it)
  --json               Print only the machine-readable result JSON
  -h, --help           Show this help
`;
}

// ---------------------------------------------------------------------------
// pi / node discovery
// ---------------------------------------------------------------------------

function resolvePiCli() {
	if (options.piCli) {
		const resolved = assertFile(options.piCli, "--pi");
		// 允许 --pi 直接指向 pi.cmd/pi shim；只有真正的 .js/.mjs 才直接交给 node。
		return /\.(c?js|mjs)$/i.test(resolved) ? resolved : (deriveCliFromShim(resolved) ?? resolved);
	}
	const candidates = [path.join(PROJECT_ROOT, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"), path.join(PROJECT_ROOT, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js")];
	for (const candidate of candidates) if (existsSync(candidate)) return candidate;

	const fromMise = tryWhich("mise", ["which", "pi"]);
	const fromPath = fromMise ?? tryWhich(process.platform === "win32" ? "where" : "which", ["pi"]);
	if (fromPath) {
		const derived = deriveCliFromShim(fromPath);
		if (derived) return derived;
	}
	fail("cannot locate pi coding-agent dist/cli.js; pass --pi=<path> (a local node_modules, mise, or PATH pi works)", 2);
}

function tryWhich(command, args) {
	try {
		const output = execFileSync(command, args, { encoding: "utf8", timeout: 10_000, windowsHide: true }).trim();
		return (
			output
				.split(/\r?\n/)
				.map((line) => line.trim())
				.find(Boolean) ?? null
		);
	} catch {
		return null;
	}
}

function deriveCliFromShim(shimPath) {
	let target = shimPath;
	try {
		if (!/\.(cmd|bat|ps1)$/i.test(shimPath)) target = realpathSync(shimPath);
	} catch {}
	if (/\.(c?js|mjs)$/i.test(target) && existsSync(target)) return target;
	const base = path.dirname(shimPath);
	const packageCandidates = [
		path.join(base, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
		path.join(base, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
		path.join(base, "..", "lib/node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
		path.join(base, "..", "lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
	];
	for (const candidate of packageCandidates) if (existsSync(candidate)) return path.resolve(candidate);
	// mise 的 pi.cmd 指向同目录 node_modules：从 shim 文本里取相对 cli 路径，避免猜测布局。
	if (/\.cmd$/i.test(shimPath)) {
		try {
			const text = readFileSync(shimPath, "utf8");
			const match = text.match(/((?:node_modules|lib)[\\/][^"\r\n]*pi-coding-agent[\\/]dist[\\/](?:bundle[\\/])?cli\.js)/i);
			if (match) {
				const candidate = path.join(base, match[1]);
				if (existsSync(candidate)) return path.resolve(candidate);
			}
		} catch {}
	}
	return null;
}

function resolveNodeBin(piCli) {
	if (options.nodeBin) return assertFile(options.nodeBin, "--node");
	const nodeName = process.platform === "win32" ? "node.exe" : "node";
	let dir = path.dirname(piCli);
	for (let depth = 0; depth < 6; depth += 1) {
		const candidate = path.join(dir, nodeName);
		if (existsSync(candidate)) return candidate;
		dir = path.dirname(dir);
	}
	return process.execPath;
}

function assertFile(filePath, flag) {
	const resolved = path.resolve(filePath);
	if (!existsSync(resolved) || !statSync(resolved).isFile()) fail(`${flag} does not point to a file: ${resolved}`, 2);
	return resolved;
}

function readPiVersion(piCli) {
	let dir = path.dirname(piCli);
	for (let depth = 0; depth < 5; depth += 1) {
		const packagePath = path.join(dir, "package.json");
		if (existsSync(packagePath)) {
			try {
				const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
				if (pkg.name === "@earendil-works/pi-coding-agent") return { version: pkg.version, packageDir: dir };
			} catch {}
		}
		dir = path.dirname(dir);
	}
	return { version: "unknown", packageDir: null };
}

// ---------------------------------------------------------------------------
// synthetic session
// ---------------------------------------------------------------------------

/**
 * 生成确定性的 v3 线性会话（无随机数、无当前时间），重复运行得到逐字节相同的输入。
 * 每轮包含：user 文本、assistant 文本 + 一个 toolCall、toolResult 文本。
 * pi 加载会话时可能追加自己的 entry（例如 thinking_level_change），所以每次运行都复制一份
 * 全新模板，避免上一轮的追加污染下一轮。
 */
function buildSession({ turns, contentBytes, tag }) {
	const sessionPath = path.join(tempRoot, `template-${tag}.jsonl`);
	const sessionId = "0b6c2f0e-1111-4222-8333-444455556666";
	const baseTime = Date.parse("2025-01-01T00:00:00.000Z");
	const lines = [JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date(baseTime).toISOString(), cwd: dirs.work })];
	const texts = [];
	let parentId = null;
	let counter = 0;
	const nextId = () => (++counter).toString(16).padStart(8, "0");
	const pad = (fill, bytes) => fill.repeat(bytes);
	const expected = { user: turns, assistant: turns, toolResult: turns, entries: turns * 3 };

	for (let index = 0; index < turns; index += 1) {
		const marker = `TURN-${String(index).padStart(6, "0")}`;
		const at = baseTime + index * 3_000;
		const userText = `${marker} USER ${pad("u", Math.max(1, Math.floor(contentBytes / 2)))}`;
		const assistantText = `${marker} ASSISTANT ${pad("a", contentBytes)}`;
		const toolText = `${marker} TOOL ${pad("t", contentBytes)}`;
		texts.push(userText, assistantText, toolText);

		const userId = nextId();
		lines.push(
			JSON.stringify({
				type: "message",
				id: userId,
				parentId,
				timestamp: new Date(at).toISOString(),
				message: { role: "user", content: userText, timestamp: at },
			}),
		);
		const assistantId = nextId();
		lines.push(
			JSON.stringify({
				type: "message",
				id: assistantId,
				parentId: userId,
				timestamp: new Date(at + 1000).toISOString(),
				message: {
					role: "assistant",
					content: [
						{ type: "text", text: assistantText },
						{ type: "toolCall", id: `call_${index}`, name: "read", arguments: { path: `note-${index}.txt` } },
					],
					api: "anthropic-messages",
					provider: "anthropic",
					model: "claude-sonnet-4-5",
					usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30 },
					stopReason: "toolUse",
					timestamp: at + 1000,
				},
			}),
		);
		const toolId = nextId();
		lines.push(
			JSON.stringify({
				type: "message",
				id: toolId,
				parentId: assistantId,
				timestamp: new Date(at + 2000).toISOString(),
				message: {
					role: "toolResult",
					toolCallId: `call_${index}`,
					toolName: "read",
					content: [{ type: "text", text: toolText }],
					isError: false,
					timestamp: at + 2000,
				},
			}),
		);
		parentId = toolId;
	}

	const body = `${lines.join("\n")}\n`;
	writeFileSync(sessionPath, body);
	return {
		sessionPath,
		turns,
		expected,
		bytes: Buffer.byteLength(body),
		sessionSha256: sha256(Buffer.from(body)),
		contentSha256: sha256(Buffer.from(texts.join("\u0000"))),
	};
}

function sha256(buffer) {
	return createHash("sha256").update(buffer).digest("hex");
}

function messageText(message) {
	if (!message || typeof message !== "object") return "";
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content
		.filter((block) => block && block.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("\n");
}

// ---------------------------------------------------------------------------
// RPC child + memory sampling
// ---------------------------------------------------------------------------

function createChildEnv() {
	const env = { ...process.env };
	for (const key of Object.keys(env)) {
		// 凭据与宿主 pi 状态全部剔除；只保留 PATH 等运行必需变量。
		if (/^PI_/.test(key)) delete env[key];
		else if (/(API_?KEY|APIKEY|ACCESS_KEY|_TOKEN$|_SECRET$|SECRET_KEY|_PASSWORD$|PASSWD|_CREDENTIALS?$|_OAUTH$|AUTH_TOKEN)/i.test(key)) delete env[key];
		else if (key === "NODE_OPTIONS" || key === "NODE_PATH") delete env[key];
	}
	Object.assign(env, {
		HOME: dirs.home,
		USERPROFILE: dirs.home,
		XDG_CONFIG_HOME: path.join(dirs.home, ".config"),
		XDG_DATA_HOME: path.join(dirs.home, ".local", "share"),
		XDG_CACHE_HOME: path.join(dirs.home, ".cache"),
		PI_CODING_AGENT_DIR: dirs.agent,
		PI_CODING_AGENT_SESSION_DIR: dirs.sessions,
		PI_OFFLINE: "1",
		TMPDIR: dirs.tmp,
		TEMP: dirs.tmp,
		TMP: dirs.tmp,
	});
	if (process.platform === "win32") {
		const root = path.parse(dirs.home).root;
		const appDataRoaming = path.join(dirs.home, "AppData", "Roaming");
		const appDataLocal = path.join(dirs.home, "AppData", "Local");
		mkdirSync(appDataRoaming, { recursive: true });
		mkdirSync(appDataLocal, { recursive: true });
		Object.assign(env, {
			HOMEDRIVE: root.replace(/[\\/]$/, ""),
			HOMEPATH: dirs.home.slice(root.length - 1),
			APPDATA: appDataRoaming,
			LOCALAPPDATA: appDataLocal,
		});
	}
	return env;
}

function createRpcClient(child) {
	const pending = new Map();
	let buffer = Buffer.alloc(0);
	let sequence = 0;
	let protocolErrors = 0;
	const stderrChunks = [];
	let exited = false;

	// pi 提前退出时 stdin 写入会 EPIPE；不监听会变成未捕获的 stream error。
	child.stdin.on("error", () => {});

	child.stderr.on("data", (chunk) => {
		if (stderrChunks.reduce((sum, item) => sum + item.length, 0) < 16 * 1024) stderrChunks.push(Buffer.from(chunk));
	});

	child.stdout.on("data", (chunk) => {
		buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
		let newline;
		while ((newline = buffer.indexOf(0x0a)) !== -1) {
			const raw = buffer.subarray(0, newline);
			buffer = buffer.subarray(newline + 1);
			const line = raw.toString("utf8").replace(/\r$/, "");
			if (!line.trim()) continue;
			let message;
			try {
				message = JSON.parse(line);
			} catch {
				protocolErrors += 1;
				continue;
			}
			if (message?.type === "response" && typeof message.id === "string") {
				const waiter = pending.get(message.id);
				if (waiter) {
					pending.delete(message.id);
					clearTimeout(waiter.timer);
					waiter.resolve({ data: message.data, success: message.success === true, error: message.error, bytes: raw.length });
				}
			}
		}
		if (buffer.length > MAX_RESPONSE_BYTES) {
			buffer = Buffer.alloc(0);
			for (const waiter of pending.values()) {
				clearTimeout(waiter.timer);
				waiter.reject(new Error(`RPC response exceeded ${MAX_RESPONSE_BYTES} bytes guard`));
			}
			pending.clear();
		}
	});

	child.once("exit", (code, signal) => {
		exited = true;
		rejectPending(new Error(`pi exited before response: code=${code} signal=${signal}`));
	});

	child.once("error", (error) => {
		exited = true;
		rejectPending(new Error(`failed to spawn pi: ${error.message}`));
	});

	function rejectPending(error) {
		for (const waiter of pending.values()) {
			clearTimeout(waiter.timer);
			waiter.reject(error);
		}
		pending.clear();
	}

	return {
		request(type, params = {}, timeoutMs = IDLE_RPC_TIMEOUT_MS) {
			if (exited) return Promise.reject(new Error(`pi already exited; cannot send ${type}`));
			const id = `bench-${++sequence}`;
			const payload = `${JSON.stringify({ id, type, ...params })}\n`;
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					pending.delete(id);
					reject(new Error(`${type} timed out after ${timeoutMs}ms`));
				}, timeoutMs);
				pending.set(id, { resolve, reject, timer });
				child.stdin.write(payload, (error) => {
					if (error) {
						clearTimeout(timer);
						pending.delete(id);
						reject(error);
					}
				});
			});
		},
		get stderrText() {
			return Buffer.concat(stderrChunks).toString("utf8").trim();
		},
		get protocolErrors() {
			return protocolErrors;
		},
	};
}

async function sampleProcessMemory(pid) {
	if (!pid) return null;
	try {
		if (process.platform === "linux") {
			const status = readFileSync(`/proc/${pid}/status`, "utf8");
			const read = (key) => {
				const match = status.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB$`, "m"));
				return match ? Number(match[1]) * 1024 : null;
			};
			return { rss: read("VmRSS"), peakRss: read("VmHWM"), privateBytes: null, source: "proc/status" };
		}
		if (process.platform === "win32") {
			const script = `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if ($p) { "{0} {1} {2}" -f $p.WorkingSet64, $p.PeakWorkingSet64, $p.PrivateMemorySize64 }`;
			const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
				encoding: "utf8",
				timeout: 20_000,
				windowsHide: true,
			});
			const [rss, peakRss, privateBytes] = stdout
				.trim()
				.split(/\s+/)
				.map((value) => Number(value));
			if (![rss, peakRss, privateBytes].every(Number.isFinite)) return null;
			return { rss, peakRss, privateBytes, source: "Get-Process" };
		}
		const { stdout } = await execFileAsync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8", timeout: 10_000 });
		const [rssKb] = stdout
			.trim()
			.split(/\s+/)
			.map((value) => Number(value));
		if (!Number.isFinite(rssKb)) return null;
		return { rss: rssKb * 1024, peakRss: null, privateBytes: null, source: "ps" };
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// one measured run
// ---------------------------------------------------------------------------

async function runOnce({ label, turns, session, pi, env }) {
	const baseArgs = [pi.cli, "--mode", "rpc", "--no-themes", "--offline", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-tools", "--no-mcp", "--no-context-files", "--agent-dir", dirs.agent, "--session-dir", dirs.sessions, "--session", session.sessionPath];
	const startedAt = performance.now();
	const child = spawn(pi.node, baseArgs, {
		cwd: dirs.work,
		env,
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
	activeChild = child;
	const memorySamples = [];
	const recordMemory = async (phase) => {
		const memory = await sampleProcessMemory(child.pid);
		if (memory) memorySamples.push({ phase, ...memory });
	};
	const rpc = createRpcClient(child);
	const exitPromise = new Promise((resolve) => {
		child.once("exit", (code, signal) => resolve({ code, signal }));
		child.once("error", (error) => resolve({ code: null, signal: null, error: String(error) }));
	});

	let startupMs = null;
	let stateData = null;
	let messages = null;
	let entries = null;
	let leafId = null;
	let messagesBytes = 0;
	let entriesBytes = 0;
	let messagesMs = null;
	let entriesMs = null;
	let messagesHash = null;
	let entriesHash = null;
	let messageEntries = [];
	const verification = [];

	try {
		const state = await rpc.request("get_state", {}, STARTUP_TIMEOUT_MS);
		startupMs = Math.round(performance.now() - startedAt);
		if (!state.success) throw new Error(`get_state failed: ${state.error ?? "unknown"}`);
		stateData = state.data ?? {};
		await recordMemory("afterGetState");

		const messagesStartedAt = performance.now();
		const messagesResponse = await rpc.request("get_messages", {}, IDLE_RPC_TIMEOUT_MS);
		messagesMs = Math.round(performance.now() - messagesStartedAt);
		messagesBytes = messagesResponse.bytes;
		if (!messagesResponse.success) throw new Error(`get_messages failed: ${messagesResponse.error ?? "unknown"}`);
		messages = Array.isArray(messagesResponse.data?.messages) ? messagesResponse.data.messages : [];
		await recordMemory("afterGetMessages");

		const entriesStartedAt = performance.now();
		const entriesResponse = await rpc.request("get_entries", {}, IDLE_RPC_TIMEOUT_MS);
		entriesMs = Math.round(performance.now() - entriesStartedAt);
		entriesBytes = entriesResponse.bytes;
		if (!entriesResponse.success) throw new Error(`get_entries failed: ${entriesResponse.error ?? "unknown"}`);
		entries = Array.isArray(entriesResponse.data?.entries) ? entriesResponse.data.entries : [];
		leafId = entriesResponse.data?.leafId ?? null;
		await recordMemory("afterGetEntries");

		// --- 内容恢复校验 ---
		const roles = messages.reduce(
			(counts, message) => {
				const role = message?.role;
				if (role === "user" || role === "assistant" || role === "toolResult") counts[role] += 1;
				return counts;
			},
			{ user: 0, assistant: 0, toolResult: 0 },
		);
		verification.push({
			check: "get_messages role counts",
			ok: roles.user === session.expected.user && roles.assistant === session.expected.assistant && roles.toolResult === session.expected.toolResult,
			detail: roles,
		});
		verification.push({
			check: "get_messages message count",
			ok: messages.length === session.expected.entries,
			detail: { actual: messages.length, expected: session.expected.entries },
		});
		messagesHash = sha256(Buffer.from(messages.map(messageText).join("\u0000")));
		verification.push({
			check: "get_messages content hash",
			ok: messagesHash === session.contentSha256,
			detail: { actual: messagesHash, expected: session.contentSha256 },
		});
		messageEntries = entries.filter((entry) => entry?.type === "message");
		entriesHash = sha256(Buffer.from(messageEntries.map((entry) => messageText(entry.message)).join("\u0000")));
		verification.push({
			check: "get_entries message count",
			ok: messageEntries.length === session.expected.entries,
			detail: { actual: messageEntries.length, expected: session.expected.entries },
		});
		verification.push({
			check: "get_entries content hash",
			ok: entriesHash === session.contentSha256,
			detail: { actual: entriesHash, expected: session.contentSha256 },
		});
		const lastEntryId = entries.length > 0 ? entries[entries.length - 1]?.id : null;
		verification.push({
			check: "get_entries leafId",
			// pi 可能在加载时追加自己的 entry（如 thinking_level_change），因此 leafId 只校验
			// 「等于返回的最后一个 entry」，不假设它仍是生成时写入的最后一个 message。
			ok: leafId === lastEntryId && (turns === 0 || lastEntryId !== null),
			detail: { actual: leafId, expectedLastEntryId: lastEntryId },
		});
		verification.push({
			check: "get_state messageCount",
			ok: Number(stateData?.messageCount) === session.expected.entries,
			detail: { actual: stateData?.messageCount, expected: session.expected.entries },
		});
		verification.push({
			check: "get_state sessionFile",
			ok: !stateData?.sessionFile || path.resolve(stateData.sessionFile) === path.resolve(session.sessionPath),
			detail: { actual: stateData?.sessionFile ?? null, expected: session.sessionPath },
		});
	} finally {
		try {
			child.stdin.end();
		} catch {}
		const exit = await Promise.race([exitPromise, new Promise((resolve) => setTimeout(() => resolve(null), SHUTDOWN_GRACE_MS))]);
		if (exit === null) {
			child.kill();
			await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 2000))]);
		}
		activeChild = null;
	}

	const peakRss = Math.max(0, ...memorySamples.map((sample) => sample.peakRss ?? sample.rss ?? 0)) || null;
	const rssIdle = memorySamples.find((sample) => sample.phase === "afterGetState")?.rss ?? null;
	const privateBytes = memorySamples.find((sample) => sample.phase === "afterGetEntries")?.privateBytes ?? null;
	const stderrText = rpc.stderrText;
	const verified = verification.every((check) => check.ok);

	return {
		label,
		turns,
		sessionBytes: session.bytes,
		sessionSha256: session.sessionSha256,
		contentSha256: session.contentSha256,
		startupMs,
		getMessagesMs: messagesMs,
		getEntriesMs: entriesMs,
		getMessagesBytes: messagesBytes,
		getEntriesBytes: entriesBytes,
		messageCount: messages?.length ?? 0,
		entryCount: entries?.length ?? 0,
		stateMessageCount: stateData?.messageCount ?? null,
		rssIdleBytes: rssIdle,
		peakRssBytes: peakRss,
		privateBytes,
		memorySource: memorySamples[0]?.source ?? null,
		verification,
		verified,
		protocolErrors: rpc.protocolErrors,
		stderr: stderrText,
		messagesHash,
		entriesHash,
		nonMessageEntries: entries.length - messageEntries.length,
	};
}

// ---------------------------------------------------------------------------
// aggregation + reporting
// ---------------------------------------------------------------------------

function median(values) {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? Math.round((sorted[middle - 1] + sorted[middle]) / 2) : sorted[middle];
}

function summarize(runs) {
	const metric = (key) => median(runs.map((run) => run[key]).filter((value) => Number.isFinite(value)));
	const verified = runs.length > 0 && runs.every((run) => run.verified);
	const hashes = [...new Set(runs.map((run) => run.messagesHash))];
	return {
		rounds: runs.length,
		startupMs: metric("startupMs"),
		getMessagesMs: metric("getMessagesMs"),
		getEntriesMs: metric("getEntriesMs"),
		getMessagesBytes: metric("getMessagesBytes"),
		getEntriesBytes: metric("getEntriesBytes"),
		rssIdleBytes: metric("rssIdleBytes"),
		peakRssBytes: metric("peakRssBytes"),
		privateBytes: metric("privateBytes"),
		messageCount: runs[0]?.messageCount ?? 0,
		entryCount: runs[0]?.entryCount ?? 0,
		verified,
		hashes,
	};
}

function mib(bytes) {
	return bytes === null || bytes === undefined ? "n/a" : (bytes / (1024 * 1024)).toFixed(1);
}

function ms(value) {
	return value === null || value === undefined ? "n/a" : String(value);
}

function signedMib(bytes) {
	if (bytes === null || bytes === undefined) return "n/a";
	return `${bytes >= 0 ? "+" : ""}${mib(bytes)}`;
}

function printTable(rows) {
	const header = ["size", "turns", "fileMiB", "startupMs", "messagesMs", "entriesMs", "idleRSSMiB", "peakRSSMiB", "deltaPeakMiB", "msgs", "entries", "content"];
	console.log(header.join("\t"));
	for (const row of rows) console.log(row.join("\t"));
}

async function main() {
	const piCli = resolvePiCli();
	const piVersion = readPiVersion(piCli);
	const nodeBin = resolveNodeBin(piCli);
	if (piVersion.version !== EXPECTED_PI_VERSION && !options.allowVersionMismatch) {
		fail(`expected pi ${EXPECTED_PI_VERSION}, found ${piVersion.version} at ${piCli} (pass --allow-version-mismatch to override)`, 2);
	}
	let nodeVersion = "unknown";
	try {
		nodeVersion = execFileSync(nodeBin, ["--version"], { encoding: "utf8", timeout: 10_000, windowsHide: true }).trim();
	} catch {}
	const env = createChildEnv();
	const pi = { cli: piCli, node: nodeBin, version: piVersion.version };

	if (!options.jsonOnly) {
		console.log("Pi offline RPC large-history benchmark");
		console.log(`pi:    ${piCli}`);
		console.log(`       version ${piVersion.version}; node ${nodeVersion} (${nodeBin})`);
		console.log(`temp:  ${tempRoot} (HOME/USERPROFILE/PI_CODING_AGENT_DIR/session/tmp isolated; removed on exit)`);
		console.log("flags: --offline --no-extensions --no-skills --no-prompt-templates --no-tools --no-mcp --no-context-files --no-themes");
		console.log(`rounds: ${options.rounds}; contentBytes: ${options.contentBytes}; turns: ${options.turns.join(",")}`);
		console.log("no prompt is sent: no model call, no network request; credentials are stripped from the child env\n");
	}

	const sessions = new Map();
	for (const turns of options.turns) {
		sessions.set(turns, buildSession({ turns, contentBytes: options.contentBytes, tag: `turns-${turns}` }));
	}

	const results = [];
	const summaries = new Map();
	for (let round = 1; round <= options.rounds; round += 1) {
		for (const turns of options.turns) {
			const session = sessions.get(turns);
			const label = turns === 0 ? "baseline" : `turns-${turns}`;
			// pi 会在加载时追加 entry；每轮用模板的新副本，保证输入状态一致、可重复。
			const runSessionPath = path.join(tempRoot, `session-${turns}-r${round}.jsonl`);
			copyFileSync(session.sessionPath, runSessionPath);
			const runSession = { ...session, sessionPath: runSessionPath };
			if (!options.jsonOnly) console.log(`[round ${round}/${options.rounds}] ${label} (${mib(session.bytes)} MiB session)...`);
			const result = await runOnce({ label, turns, session: runSession, pi, env });
			result.round = round;
			results.push(result);
			const list = summaries.get(turns) ?? [];
			list.push(result);
			summaries.set(turns, list);
			if (!result.verified) {
				const failedChecks = result.verification.filter((check) => !check.ok);
				console.error(`[benchmark] verification failed for ${label} round ${round}:`);
				for (const check of failedChecks) console.error(`  - ${check.check}: ${JSON.stringify(check.detail)}`);
				if (result.stderr) console.error(`  pi stderr: ${result.stderr.slice(0, 2000)}`);
			}
		}
	}

	const baselinePeak = median((summaries.get(0) ?? []).map((run) => run.peakRssBytes).filter(Number.isFinite));
	const rows = [];
	const summaryRows = [];
	for (const turns of options.turns) {
		const runs = summaries.get(turns) ?? [];
		const summary = summarize(runs);
		const deltaPeak = baselinePeak !== null && summary.peakRssBytes !== null ? summary.peakRssBytes - baselinePeak : null;
		summaryRows.push({ turns, summary, deltaPeak });
		rows.push([
			turns === 0 ? "baseline" : String(turns),
			String(turns),
			mib(sessions.get(turns).bytes),
			ms(summary.startupMs),
			ms(summary.getMessagesMs),
			ms(summary.getEntriesMs),
			mib(summary.rssIdleBytes),
			mib(summary.peakRssBytes),
			deltaPeak === null ? "n/a" : signedMib(deltaPeak),
			String(summary.messageCount),
			String(summary.entryCount),
			summary.verified ? "OK" : "FAILED",
		]);
	}

	const verifiedAll = results.length > 0 && results.every((run) => run.verified);
	if (!options.jsonOnly) {
		console.log("\nMedian of rounds (memory is the real pi OS process, not mocked):");
		printTable(rows);
		const deltas = summaryRows.filter((row) => row.turns > 0).map((row) => `${signedMib(row.deltaPeak)} MiB @ ${row.turns} turns`);
		console.log(`\nPeak RSS delta vs empty-session baseline: ${deltas.join(", ")}`);
		console.log("entries includes non-message entries pi appends on load (e.g. thinking_level_change); msgs is the recovered message count");
		const hashes = summaryRows.map((row) => `${row.turns} turns=${row.summary.hashes.join("/") || "n/a"}`);
		console.log(`Content hashes: ${hashes.join(" | ")}`);
		console.log(`Verification: ${verifiedAll ? "all rounds passed" : "FAILED (see details)"}`);
	}

	const report = {
		protocol: "pi-rpc",
		pi: { cli: piCli, version: piVersion.version, node: nodeBin, nodeVersion },
		flags: ["--mode", "rpc", "--offline", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-tools", "--no-mcp", "--no-context-files", "--no-themes"],
		isolation: {
			tempRoot,
			home: dirs.home,
			agentDir: dirs.agent,
			sessionDir: dirs.sessions,
			cleaned: options.keepTemp ? "kept (--keep-temp)" : "removed on process exit",
			credentialsStripped: true,
			networkRequests: "none (no prompt sent; --offline + PI_OFFLINE=1)",
		},
		config: { rounds: options.rounds, contentBytes: options.contentBytes, turns: options.turns },
		baselinePeakRssBytes: baselinePeak,
		summaries: summaryRows.map(({ turns, summary, deltaPeak }) => ({ turns, ...summary, deltaPeakBytes: deltaPeak })),
		runs: results,
		verified: verifiedAll,
	};
	if (!options.jsonOnly) console.log(`\nJSON:\n${JSON.stringify(report, null, 2)}`);
	else console.log(JSON.stringify(report, null, 2));
	if (!verifiedAll) process.exitCode = 1;
}

await main().catch((error) => {
	console.error(`[benchmark] fatal: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
	cleanupTemp();
	process.exit(1);
});
