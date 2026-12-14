/**
 * tailscale 渠道：CLI 定位、登录/在线状态解析、serve HTTPS 入口管理。
 *
 * 数据来源与命令（均为只读或幂等操作，参数数组传递、不经 shell）：
 * - `tailscale status --json` → BackendState / Self.TailscaleIPs / Self.DNSName
 * - `tailscale serve --bg http://127.0.0.1:<port>` → 建立固定 https 入口（配置由 tailscaled 持久化）
 * - `tailscale serve --https=443 --set-path=/ off` → 仅关闭已复核的 HTTPS 根入口
 *
 * serve 需要 tailnet 开启 MagicDNS + HTTPS 证书；未开启时命令会失败，
 * 错误原文透传给渲染层，由操作指南引导用户到管理台开启。
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import type { AppLogger } from "../../logging/AppLogger";

const execFileAsync = promisify(execFile);

/** status --json 中渲染层关心的最小字段子集（宽松解析：多余字段忽略）。 */
export type TailscaleStatusJson = {
	BackendState?: string;
	Self?: {
		ID?: string;
		Online?: boolean;
		TailscaleIPs?: string[];
		DNSName?: string;
	};
};

/** 可注入的命令执行器：测试用替身返回构造好的 status JSON，不跑真实 CLI。 */
export type TailscaleCommandFn = (args: string[], options?: { timeoutMs?: number }) => Promise<{ stdout: string; stderr: string }>;

/** 定位 tailscale CLI：PATH + 各平台官方安装目录兜底；找不到返回空串。 */
export function detectTailscaleBinary(): string {
	const exeName = "tailscale" + (process.platform === "win32" ? ".exe" : "");
	const candidates: string[] = [];
	const pathValue = process.env.PATH || process.env.Path || "";
	for (const dir of pathValue.split(delimiter)) {
		if (dir.trim()) candidates.push(join(dir, exeName));
	}
	if (process.platform === "win32") {
		// Windows 官方安装器默认目录（x64/x86）
		for (const base of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) {
			if (base) candidates.push(join(base, "Tailscale", exeName), join(base, "Tailscale IPN", exeName));
		}
	} else if (process.platform === "darwin") {
		candidates.push(join("/Applications/Tailscale.app/Contents/MacOS", "Tailscale"), join("/usr/local/bin", exeName), join("/opt/homebrew/bin", exeName));
	} else {
		candidates.push(join("/usr/bin", exeName), join("/usr/local/bin", exeName), join("/usr/sbin", exeName), join(homedir(), ".local", "bin", exeName));
	}
	for (const candidate of candidates) {
		try {
			if (existsSync(candidate)) return candidate;
		} catch {
			// 单目录不可读不影响继续
		}
	}
	return "";
}

/** 解析 status --json：提炼登录态、虚拟 IPv4 与 MagicDNS 机器名。 */
export function parseTailscaleStatus(json: TailscaleStatusJson): { loggedIn: boolean; backendState: string; ip: string; dnsName: string } {
	const backendState = typeof json.BackendState === "string" ? json.BackendState : "";
	const loggedIn = backendState === "Running";
	// TailscaleIPs[0] 是 IPv4（100.x.y.z），[1] 是 IPv6ULA；只取 v4 供直连 URL 使用
	const ip = loggedIn && Array.isArray(json.Self?.TailscaleIPs) ? (json.Self.TailscaleIPs.find((item) => item.includes(".")) ?? "") : "";
	const rawDns = typeof json.Self?.DNSName === "string" ? json.Self.DNSName : "";
	return { loggedIn, backendState, ip, dnsName: rawDns.replace(/\.$/, "") };
}

/**
 * status --json 的唯一成功形态是 JSON：非 JSON 说明 CLI 没按 CLI 模式运行（macOS GUI 版在非终端上下文
 * 会打印 "The Tailscale GUI failed to start: ..." 且退出码为 0）。V8 的 "Unexpected token 'T', \"The Tailsc\"..."
 * 无法定位原因，这里换成带 CLI 原文首行的错误，日志与设置页都能直接看到真实原因。
 */
export function parseTailscaleStatusStdout(stdout: string): TailscaleStatusJson {
	try {
		return JSON.parse(stdout) as TailscaleStatusJson;
	} catch {
		const firstLine = (stdout.trim().split("\n")[0] ?? "").slice(0, 200);
		throw new Error(firstLine ? `tailscale status 未返回 JSON：${firstLine}` : "tailscale status 没有输出");
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function onlyField(value: unknown, field: string): unknown {
	return isRecord(value) && Object.keys(value).length === 1 ? value[field] : undefined;
}

export function privateServeRoot(statusText: string, dnsName: string): string | null {
	const conflict = new Error("无法确认 Tailscale 私有 HTTPS 根入口，已保留现有配置");
	let config: unknown;
	try {
		config = JSON.parse(statusText);
	} catch {
		throw conflict;
	}
	if (!isRecord(config) || !dnsName || Object.keys(config).some((key) => !["TCP", "Web", "AllowFunnel"].includes(key))) throw conflict;
	const { TCP = {}, Web = {}, AllowFunnel = {} } = config;
	if (!isRecord(TCP) || !isRecord(Web) || !isRecord(AllowFunnel)) throw conflict;
	const address = `${dnsName}:443`;
	const sites = Object.keys(Web).filter((key) => key.endsWith(":443"));
	if (Object.keys(AllowFunnel).some((key) => key.endsWith(":443"))) throw conflict;
	if (!Object.hasOwn(TCP, "443") && !sites.length) return null;
	if (onlyField(TCP[443], "HTTPS") !== true || sites.length !== 1 || sites[0] !== address) throw conflict;
	const proxy = onlyField(onlyField(onlyField(Web[address], "Handlers"), "/"), "Proxy");
	if (typeof proxy !== "string" || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(proxy)) throw conflict;
	return proxy;
}

/** serve 入口的完整 https 地址（不带尾斜杠、不带 token）。 */
export function buildTailscaleServeUrl(dnsName: string): string {
	return dnsName ? `https://${dnsName}` : "";
}

/**
 * tailscale 子进程环境：父进程环境 + TERM 兜底。
 *
 * 观测（issue #351）：从 Dock/Finder 启动时 `status --json` 的 stdout 是 "The Tailscale GUI failed to start: ..."
 * 且退出码 0，从终端启动时正常。已核实：macOS GUI 版把 CLI 与 GUI 打进同一个二进制、官方文档称 CLI 模式
 * 「run from a terminal」（tailscale.com/docs/reference/tailscaled），launchd 给 GUI 应用的环境没有 TERM。
 * 推断（判定逻辑在闭源二进制里，仓内无法验证）：判定输入包含 TERM，依据是报告者的受控实验（只补 TERM 即恢复）。
 * 所以这里是「对齐终端启动的既有环境」，不是可自证的事实；若实测无效，下一步应转向「非 JSON 输出即显式失败
 * + 引导用户改用独立 CLI」，而不是继续往 env 里加变量。已有 TERM 不覆盖；非 macOS 平台补上无副作用。
 */
export function buildTailscaleChildEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return { ...baseEnv, TERM: baseEnv.TERM || "xterm-256color" };
}

/** 默认命令执行器：execFile 走数组参数；Windows 下 tailscale CLI 需要接收 UAC 提权标记的变体不存在，普通 exec 即可。 */
export function defaultCommandFn(binary: string): TailscaleCommandFn {
	return (args, options) =>
		execFileAsync(binary, args, {
			windowsHide: true,
			timeout: options?.timeoutMs ?? 15_000,
			maxBuffer: 1024 * 1024,
			// 必须显式传 env：需要「继承父进程环境 + 补 TERM」，否则 macOS GUI 版 CLI 不进入 CLI 模式
			env: buildTailscaleChildEnv(process.env),
		});
}

/**
 * tailscale 渠道读取器：每次调用都是即时探测（无缓存），RemoteAccessManager 负责聚合与推送。
 * 所有方法都不抛异常——探测失败以 error 字段返回，UI 永远能拿到可渲染的状态。
 */
export class TailscaleAccessReader {
	private readonly command: TailscaleCommandFn;

	constructor(
		private readonly deps: {
			logger: AppLogger;
			binary?: string;
			commandFn?: TailscaleCommandFn;
		},
	) {
		this.command = deps.commandFn ?? defaultCommandFn(deps.binary ?? "tailscale");
	}

	async probeStatus() {
		try {
			const { stdout } = await this.command(["status", "--json"], { timeoutMs: 10_000 });
			const json = parseTailscaleStatusStdout(stdout);
			const nodeId = typeof json.Self?.ID === "string" && json.Self.Online !== false ? json.Self.ID : "";
			return { ...parseTailscaleStatus(json), nodeId, error: "" };
		} catch (error) {
			// 未登录/守护进程未启动时 CLI 以非零码退出，消息本身可读，直接透传
			const message = error instanceof Error ? error.message : String(error);
			this.deps.logger.warn("web-remote", "tailscale status probe failed", { error: message });
			return { loggedIn: false, backendState: "", ip: "", dnsName: "", nodeId: "", error: message };
		}
	}

	async readServeRoot(dnsName: string): Promise<string | null> {
		const { stdout } = await this.command(["serve", "status", "--json"], { timeoutMs: 10_000 });
		return privateServeRoot(stdout, dnsName);
	}

	/**
	 * 启用 serve：把 https 入口指向 127.0.0.1:port。
	 * `--bg` 让 serve 在后台常驻（配置存进 tailscaled，与本应用生命周期解耦）。
	 * `--accept-risk=serve`：非交互环境下（无终端可确认）CLI 要求显式接受「把本机服务暴露给 tailnet」
	 * 的风险标志，否则直接以 "Command failed" 退出（Windows GUI 客户端场景必现）。
	 * 旧版 CLI 无此 flag（报 "flag provided but not defined: -accept-risk"），且旧版非交互也没有确认门槛：
	 * 首次带 flag 失败且错误命中该特征时去掉 flag 重试一次，两个版本方向都兼容。
	 * 错误经 cliErrorMessage 清洗：execFile 默认把命令行拼在首行，真实原因（stderr）在后续行。
	 */
	async startServe(port: number, beforeRetry: () => Promise<void>): Promise<void> {
		const plainArgs = ["serve", "--bg", `http://127.0.0.1:${port}`] as const;
		try {
			await this.command(["serve", "--bg", "--accept-risk=serve", `http://127.0.0.1:${port}`], { timeoutMs: 20_000 });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (!message.includes("not defined: -accept-risk") && !message.includes("not defined: --accept-risk")) {
				throw new Error(cliErrorMessage(error, `tailscale serve 启用失败（端口 ${port}）`));
			}
			// 旧版 CLI：无风险确认门槛，直接去 flag 重试；重试仍失败则按原路径报错
			await beforeRetry();
			try {
				await this.command([...plainArgs], { timeoutMs: 20_000 });
			} catch (retryError) {
				throw new Error(cliErrorMessage(retryError, `tailscale serve 启用失败（端口 ${port}）`));
			}
		}
	}

	async stopServe(): Promise<void> {
		try {
			await this.command(["serve", "--https=443", "--set-path=/", "off"], { timeoutMs: 10_000 });
		} catch (error) {
			throw new Error(cliErrorMessage(error, "tailscale serve 关闭失败"));
		}
	}
}

/**
 * 提取 CLI 失败的用户可读原因：execFile 错误 message 形如 "Command failed: <bin> <args>\n<stderr>"，
 * 首行是命令行回显（对用户是噪音），真实原因在 stderr 部分——取首个非空行，没有则回退到原 message。
 */
export function cliErrorMessage(error: unknown, fallbackPrefix: string): string {
	const message = error instanceof Error ? error.message : String(error);
	const lines = message.split("\n").map((line) => line.trim());
	const stderrLine = lines.slice(1).find((line) => line.length > 0);
	return stderrLine ? `${fallbackPrefix}: ${stderrLine}` : `${fallbackPrefix}: ${message}`;
}

/** 供测试注入的 spawn 引用（避免模块顶层绑定 node:child_process 造成沙箱不可替换）。 */
export const tailscaleSpawnRef = { spawn };
