/**
 * ACP CLI 子进程宿主：spawn 接线与进程树击杀（Windows taskkill 垫片还原见 PiLocator）。
 *
 * 从 AcpAgentManager 抽出的协作者：manager 只保留 runtime 级清理（flush/看门狗/
 * conn.close），进程生命周期细节集中在此。
 * 安全约束（AGENTS.md）：spawn 必须挂 error 监听；taskkill 等外部命令兜底 proc.kill()。
 * env 叠加：工具级 env（如 codex-acp 的 ZAI_CODING_KEY）叠在基础 env 之上，
 * 值可能含密钥——绝不进日志。
 */
import { spawn } from "node:child_process";
import type { AcpToolConfig } from "../../shared/types/acp";
import type { PiLocator } from "../pi/PiLocator";
import type { AcpProxyEnvSettings } from "../sessions/sessionProxyPolicy";
import { AcpConnection, type AcpSessionConnection } from "./AcpConnection";
import { CodexAppServerConnection } from "../codex/CodexAppServerConnection";
import { managedProcessEnv } from "../process/managedProcessOwner";
import { attachProcessToKillOnCloseJob, terminateProcessJob } from "../process/win32ProcessJob";

export const ACP_DISCOVERY_ONLY_ENV = "PIDECK_ACP_DISCOVERY_ONLY";

/** taskkill 自身等待上限：超时就不等了，按根进程兜底视为已收尾（退出路径不能被它挂死）。 */
const TASKKILL_WAIT_MS = 3_000;
/** taskkill 返回后等根进程 exitCode/exit 落定的复核窗口。 */
const KILL_VERIFY_WAIT_MS = 1_000;

export type AcpSpawnedProcess = {
	proc: import("node:child_process").ChildProcess;
	conn: AcpSessionConnection;
	/** spawn 失败/被杀的拒绝信号（proc error 事件）；create 的握手期与它 race。 */
	spawnFailure: Promise<never>;
};

export type AcpProcessHostDeps = {
	discoveryOnly?: boolean;
	piLocator: PiLocator;
	/** ACP 代理（settings.acpProxy*）：undefined = 不注入，进程继承系统环境变量。 */
	proxy?: AcpProxyEnvSettings;
	logger?: { info(channel: string, message: string, meta?: Record<string, unknown>): void; warn(channel: string, message: string, meta?: Record<string, unknown>): void };
};

/**
 * 启动 ACP CLI 子进程并接好 stdio 接线：
 * - stdin/stdout → AcpConnection（NDJSON JSON-RPC）；
 * - stderr → 主进程日志（CLI 诊断日志不上时间线）；
 * - proc error → conn.close 结算（未处理 error 事件会崩主进程，硬规则）；
 * - close（非 exit：Node 的 exit 早于 stdout 排空，close 才能收口末批消息）→ conn.finish。
 */
export function spawnAcpProcess(tool: AcpToolConfig, cwd: string, deps: AcpProcessHostDeps): AcpSpawnedProcess {
	const invocation = deps.piLocator.createInvocation(tool.command, tool.args);
	// 代理只影响新启动的进程（HTTP_PROXY/NO_PROXY 在 spawn 时定格）：
	// 设置页改完后需重启会话才生效；工具级 env 仍可显式覆盖。
	// 工具级 env 叠加在基础进程 env 之上；值可能含密钥，绝不进日志。
	const childEnv = { ...deps.piLocator.createProcessEnv(deps.proxy, invocation.pathPrefix), ...(tool.env ?? {}) };
	delete childEnv[ACP_DISCOVERY_ONLY_ENV];
	if (deps.discoveryOnly) childEnv[ACP_DISCOVERY_ONLY_ENV] = "1";
	const env = managedProcessEnv(childEnv);
	deps.logger?.info("acp", "Spawning ACP agent", { tool: tool.name, command: invocation.command, args: invocation.args });
	// ACP 规范:client 透传 stdio 的其余输出(日志走 stderr);windowsHide 对齐全项目惯例;
	// windowsVerbatimArguments 必须原样透传,否则 Windows cmd-shim 回退下含空格/引号的路径会被 Node 二次转义。
	const proc = spawn(invocation.command, invocation.args, {
		cwd,
		stdio: ["pipe", "pipe", "pipe"],
		shell: invocation.shell,
		env,
		windowsHide: true,
		windowsVerbatimArguments: invocation.windowsVerbatimArguments,
	});
	// Windows：把整棵树绑进 kill-on-close Job（绑定失败自动降级为 taskkill /T 兜底）。
	// 主进程被强杀或 before-quit 清理超预算直接退出时，内核关句柄即清掉整棵 ACP 树，
	// 不再留下 cmd 垫片下的 node / MCP 孙进程锁住 release-dev 目录。
	attachProcessToKillOnCloseJob(proc);
	// spawn 失败/被杀必须挂 error 监听(硬规则:未处理 error 事件崩主进程)。
	const spawnFailure = new Promise<never>((_, reject) => {
		proc.once("error", (error) => reject(error));
	});
	const conn = tool.protocol === "codex-app-server" ? new CodexAppServerConnection(proc.stdin, proc.stdout, { discoveryOnly: deps.discoveryOnly }) : new AcpConnection(proc.stdin, proc.stdout);
	proc.on("error", (error) => conn.close(error));
	proc.stderr?.on("data", (chunk: Buffer) => {
		// CLI 诊断日志(stderr)只进主进程日志,不上时间线。
		const text = chunk.toString("utf8").trim();
		if (text) deps.logger?.info("acp", `[${tool.name}] ${text.slice(0, 2000)}`);
	});
	// Node 的 exit 早于 stdout 排空；close 才能收口，否则末批 update/result 会被丢弃。
	proc.once("close", (code, signal) => {
		conn.finish(new Error(`ACP agent exited (code=${code} signal=${signal})`));
	});
	return { proc, conn, spawnFailure };
}

/**
 * 有序停止的宽限（issue #475）：关 stdin 后 CLI 需要时间跑自己的 SessionEnd 钩子/清理，
 * 宽限到点仍未退出才整树强杀。
 *
 * 曾与 pi 侧 `WINDOWS_PI_GRACEFUL_EXIT_MS` 同值；pi 侧 2026-11 实测后提到 2500ms
 * （pi 会 await 扩展 session_shutdown 与在途凭据写入），ACP CLI 没有对应实测，维持 1500ms。
 */
export const ACP_GRACEFUL_EXIT_MS = 1_500;

/** 进程已自己结束：exitCode（正常退出）或 signalCode（被信号杀）任一落定即可。 */
function hasExited(proc: import("node:child_process").ChildProcess): boolean {
	return proc.exitCode !== null || proc.signalCode !== null;
}

/** 等进程自己退出，超时返回 false（调用方据此升级为整树强杀）。 */
function waitForExit(proc: import("node:child_process").ChildProcess, timeoutMs: number): Promise<boolean> {
	if (hasExited(proc)) return Promise.resolve(true);
	return new Promise<boolean>((resolve) => {
		let timer: NodeJS.Timeout;
		const onExit = (): void => {
			clearTimeout(timer);
			resolve(true);
		};
		proc.once("exit", onExit);
		timer = setTimeout(() => {
			proc.off("exit", onExit);
			resolve(false);
		}, timeoutMs);
	});
}

/**
 * 有序停止 ACP CLI（issue #475）：关闭 stdin 给 CLI 一个自己收尾的窗口，宽限到点仍未
 * 退出再走 killAcpProcessTree。
 *
 * 为什么必须关 stdin：`AcpConnection.close()` 只结算本端 pending、并不关管道，老路径
 * 「conn.close() → 立即 taskkill /T /F」等于 TerminateProcess——CLI 的 SessionEnd 钩子
 * 与自身清理（外部归档/统计/记忆提炼）全被跳过。pi 侧 #450 早已是「stdin.end() → 宽限
 * → 强杀」，这里对齐同一条停止语义。
 *
 * 非 Windows 保持原样：proc.kill() 发的 SIGTERM 本身就是优雅信号，没有 TerminateProcess
 * 那种「钩子必被跳过」的问题，不多等一秒。
 */
export async function shutdownAcpProcess(proc: import("node:child_process").ChildProcess, options: { platform?: NodeJS.Platform; gracefulExitMs?: number } = {}): Promise<void> {
	if (hasExited(proc)) {
		// 根进程已退出（常见于 cmd 垫片先退）：不代表孙进程都死了。绑过 Job 的直接
		// 终止 Job 清掉剩余成员；没有 Job 的这里无树可枚举，交由 taskkill 路径兜底。
		terminateProcessJob(proc);
		return;
	}
	if ((options.platform ?? process.platform) !== "win32") {
		await killAcpProcessTree(proc);
		return;
	}
	try {
		proc.stdin?.end();
	} catch {
		/* 管道已关闭：照常等宽限/强杀 */
	}
	if (await waitForExit(proc, options.gracefulExitMs ?? ACP_GRACEFUL_EXIT_MS)) {
		// CLI 自己按有序退出走完了；Job 里若还挂着它没带走的 MCP 子进程，一并清掉。
		terminateProcessJob(proc);
		return;
	}
	await killAcpProcessTree(proc);
}

/**
 * 显式清扫已退出根进程可能遗留的 Job 成员（幂等）。供 runtime 清理在
 * `exitCode !== null` 早退分支调用，避免「根已退 → 直接 return → 孙进程留下」。
 */
export function cleanupAcpProcessDescendants(proc: import("node:child_process").ChildProcess): void {
	terminateProcessJob(proc);
}

/** 等待 taskkill 进程真正结束（close/error 任一落定，带超时兜底）。 */
function runTaskkillTree(procPid: number, proc: import("node:child_process").ChildProcess): Promise<void> {
	return new Promise<void>((resolve) => {
		let settled = false;
		const finish = (): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve();
		};
		const fallback = (): void => {
			try {
				proc.kill();
			} catch {}
		};
		let timer: NodeJS.Timeout | undefined;
		try {
			const killer = spawn("taskkill", ["/pid", String(procPid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
			// AGENTS 安全约束：外部命令必须挂 error 监听并兜底 proc.kill()。
			killer.once("error", () => {
				fallback();
				finish();
			});
			killer.once("close", finish);
			timer = setTimeout(finish, TASKKILL_WAIT_MS);
		} catch {
			fallback();
			finish();
		}
	});
}

/**
 * 进程树击杀（异步：等 taskkill 真跑完并复核根进程已退出）。
 *
 * Windows 下 spawn 常经 cmd.exe 垫片（.cmd shim），proc.kill() 只杀垫片进程，
 * CLI 孙进程成为孤儿（opencode 实测残留）；taskkill /T 按进程树强杀。
 * 旧实现 fire-and-forget：主进程恰好在 taskkill 完成前退出，或 proc 的 exit 先到
 * 导致 shutdown 提前 return，整棵树就留成孤儿锁住打包目录。现在：
 * 1. 若 spawn 时绑定了 kill-on-close Job，先 TerminateJobObject 立即清树；
 * 2. 再 await taskkill 结束并复核根进程退出，仍未退兜底 proc.kill()。
 */
export async function killAcpProcessTree(proc: import("node:child_process").ChildProcess): Promise<void> {
	if (process.platform === "win32" && typeof proc.pid === "number") {
		terminateProcessJob(proc);
		await runTaskkillTree(proc.pid, proc);
		if (await waitForExit(proc, KILL_VERIFY_WAIT_MS)) return;
		try {
			proc.kill();
		} catch {}
		return;
	}
	proc.kill();
}
