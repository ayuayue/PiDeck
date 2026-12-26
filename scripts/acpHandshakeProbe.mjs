/**
 * ACP 握手探针（只读、零模型调用；手动运行，不进 CI）：
 *   node scripts/acpHandshakeProbe.mjs <command> [args...]
 *   例：node scripts/acpHandshakeProbe.mjs agy acp
 *       node scripts/acpHandshakeProbe.mjs npx -y @agentclientprotocol/codex-acp
 *
 * 用途：ACP 兼容性审计（docs/acp-compatibility.md + .pi/skills/pideck-acp-sync-audit）。
 * 对真实 CLI 走一遍 initialize → session/new，打印对方声明的能力、模式枚举、configOptions
 * 与握手期 session/update 的帧形状，随后立即退出——不发 prompt、不产生模型调用。
 *
 * 与生产握手对齐（src/main/acp/AcpHandshake.ts）：
 * - clientCapabilities：不声明 fs/terminal，声明 elicitation.form 与 CodeBuddy 的 _meta 两键
 *   （mainAgentSupport / modelCallMetrics）；改了生产握手声明，同步改这里。
 * - session/new 必带 mcpServers: []（opencode 的 zod 校验缺它直接 -32602）。
 *
 * 输出：stdout 一段 JSON（sessionId 归一为 "<session>" 便于跨版本 diff）；
 * 失败时 ok:false + error + stderrTail，退出码 1。
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTsCommonJs } from "../tests/helpers/loadTsCommonJs.mjs";

const command = process.argv[2];
const args = process.argv.slice(3);
if (!command) {
	console.error("usage: node scripts/acpHandshakeProbe.mjs <command> [args...]");
	process.exit(2);
}

const { AcpConnection } = loadTsCommonJs("src/main/acp/AcpConnection.ts");
const { PiLocator } = loadTsCommonJs("src/main/pi/PiLocator.ts");

const cwd = mkdtempSync(join(tmpdir(), "acp-handshake-probe-"));
const locator = new PiLocator();
const invocation = locator.createInvocation(command, args);
let stderrTail = "";

const proc = spawn(invocation.command, invocation.args, {
	cwd,
	env: { ...process.env },
	stdio: ["pipe", "pipe", "pipe"],
	shell: invocation.shell === true,
	windowsHide: true,
});

const killProcessTree = () => {
	if (process.platform === "win32" && typeof proc.pid === "number") {
		const killer = spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
		killer.on("error", () => {
			try {
				proc.kill();
			} catch {}
		});
		return;
	}
	try {
		proc.kill();
	} catch {}
};

proc.stderr?.on("data", (chunk) => {
	stderrTail = (stderrTail + chunk.toString()).slice(-2000);
});

const conn = new AcpConnection(proc.stdin, proc.stdout);
/** 握手期（session/new 返回前后）收到的 session/update 摘要：只看帧形状，不投影。 */
const updateKinds = {};
const availableCommands = [];
const configOptionUpdates = [];
conn.on("notification", (notification) => {
	if (notification.method === "config_option_update") {
		configOptionUpdates.push(notification.params ?? null);
		return;
	}
	if (notification.method !== "session/update") return;
	const update = notification.params?.update;
	if (!update || typeof update !== "object") return;
	const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "(missing)";
	updateKinds[kind] = (updateKinds[kind] ?? 0) + 1;
	if (kind === "available_commands_update") {
		// 规范键 availableCommands 优先（与生产 acpWireTolerance.ts 对齐），双键共存时标出
		const hasCanonical = Array.isArray(update.availableCommands);
		const hasLegacy = Array.isArray(update.commands);
		const raw = hasCanonical ? update.availableCommands : update.commands;
		if (Array.isArray(raw)) {
			const key = hasCanonical ? (hasLegacy ? "availableCommands+commands" : "availableCommands") : "commands";
			availableCommands.push({ key, names: raw.map((item) => item?.name).filter((name) => typeof name === "string") });
		}
	}
});

function finish(payload, exitCode) {
	process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
	try {
		conn.close();
	} catch {}
	try {
		proc.stdin.end();
	} catch {}
	killProcessTree();
	try {
		rmSync(cwd, { recursive: true, force: true });
	} catch {}
	process.exit(exitCode);
}

try {
	// 与 src/main/acp/AcpHandshake.ts 的生产握手保持一致（见文件头）
	const init = await conn.request(
		"initialize",
		{
			protocolVersion: 1,
			clientCapabilities: {
				fs: { readTextFile: false, writeTextFile: false },
				terminal: false,
				elicitation: { form: {} },
				_meta: { "codebuddy.ai": { mainAgentSupport: true, modelCallMetrics: true } },
			},
		},
		60_000,
	);
	const session = await conn.request("session/new", { cwd, mcpServers: [] }, 60_000);
	// session/new 之后有的 CLI 才推 available_commands_update 等通知，留一个短窗口
	await new Promise((resolve) => setTimeout(resolve, 600));

	const sessionResult = session && typeof session === "object" ? { ...session } : session;
	if (sessionResult && typeof sessionResult === "object" && "sessionId" in sessionResult) {
		sessionResult.sessionId = "<session>";
	}

	finish(
		{
			ok: true,
			command,
			args,
			initialize: {
				protocolVersion: init?.protocolVersion,
				agentInfo: init?.agentInfo ?? null,
				agentCapabilities: init?.agentCapabilities ?? null,
			},
			sessionNew: sessionResult,
			updates: { kinds: updateKinds, availableCommands, configOptionUpdates },
			stderrTail: stderrTail.trim(),
		},
		0,
	);
} catch (error) {
	finish(
		{
			ok: false,
			command,
			args,
			error: error?.message ?? String(error),
			stderrTail: stderrTail.trim(),
		},
		1,
	);
}
