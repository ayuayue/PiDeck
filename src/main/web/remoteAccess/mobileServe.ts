import type { AppLogger } from "../../logging/AppLogger";
import { parseElectronProxyRules } from "../../skills/skillHubInstallProxy";
import { CloudflaredTunnelProcess, detectCloudflaredBinary, QuickTunnelRateLimitError } from "./cloudflaredTunnel";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { buildTailscaleChildEnv, defaultCommandFn, detectTailscaleBinary, parseTailscaleStatus, parseTailscaleStatusStdout } from "./tailscaleAccess";
import type { MobileStatus } from "../../../shared/types/mobilePairing";

// A stable origin lets paired phones reconnect even when the loopback port changes.
const port = "18443";
const SERVE_SETUP_FALLBACK_URL = "https://login.tailscale.com/admin/dns";
// `tailscale serve` prints this on stdout and keeps running when the tailnet has not enabled Serve/HTTPS.
const SERVE_DISABLED_PATTERN = /serve is not enabled on your tailnet|https not enabled on (?:your )?tailnet|https certificates? (?:is |are )?not enabled/i;
export class MobileServeError extends Error {
	constructor(
		readonly issue: NonNullable<MobileStatus["issue"]>,
		readonly setupUrl?: string,
	) {
		super(issue);
	}
}

/** Recognize tailnet-level Serve/HTTPS disabled output; only keep https URLs on login.tailscale.com. */
export function parseServeDisabledUrl(text: string): string | undefined {
	if (!SERVE_DISABLED_PATTERN.test(text)) return undefined;
	for (const match of text.matchAll(/https:\/\/login\.tailscale\.com\/[^\s"'<>]+/g)) {
		try {
			const url = new URL(match[0]);
			if (url.protocol === "https:" && url.hostname === "login.tailscale.com" && !url.username && !url.password) return url.toString();
		} catch {
			// 尝试下一个候选链接
		}
	}
	return SERVE_SETUP_FALLBACK_URL;
}

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new MobileServeError("serve");
	return value as Record<string, unknown>;
}

/** Inspect both persistent and transient Serve entries. Never edit a pre-existing entry. */
export function inspectMobilePort(json: string, dns: string, target?: string) {
	const config = record(JSON.parse(json) ?? {});
	const address = dns + ":" + port;
	let found = false;
	for (const item of [config, ...Object.values(record(config.Foreground ?? {}))]) {
		const site = record(item);
		const tcp = record(site.TCP ?? {});
		const web = record(site.Web ?? {});
		const entries = Object.keys(web).filter((key) => key.endsWith(":" + port));
		if (Object.keys(record(site.AllowFunnel ?? {})).some((key) => key.endsWith(":" + port))) throw new MobileServeError("occupied");
		if (!Object.hasOwn(tcp, port) && !entries.length) continue;
		if (!target || found || entries.length !== 1 || entries[0] !== address || record(tcp[port]).HTTPS !== true) throw new MobileServeError("occupied");
		const handlers = record(record(web[address]).Handlers);
		if (Object.keys(handlers).length !== 1 || ![target, target + "/"].includes(String(record(handlers["/"]).Proxy))) throw new MobileServeError("occupied");
		found = true;
	}
	return found;
}

function localProxy(value: string) {
	try {
		const url = new URL(value.includes("://") ? value : `http://${value}`);
		if (!["http:", "https:", "socks5:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return;
		if (!url.port || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== "/")) return;
		return `${url.protocol}//${url.host}`;
	} catch {
		return undefined;
	}
}

export function mobileCloudflare(logger: AppLogger, resolveProxy: () => Promise<string>, savedProxy: () => string) {
	return async (port: number, disconnected: () => void, retryLocalProxy = false) => {
		const binary = detectCloudflaredBinary();
		if (!binary) throw new MobileServeError("cloudMissing");
		const local = localProxy(savedProxy().trim());
		if (retryLocalProxy && !local) throw new MobileServeError("cloudLimited");
		const proxy = retryLocalProxy ? local : parseElectronProxyRules((await resolveProxy()).split(";")[0]);
		// 只给这次手机隧道的子进程传入代理，不改 Electron 会话或主进程环境。
		const tunnel = new CloudflaredTunnelProcess({
			logger,
			onEnded: disconnected,
			spawnFn: proxy ? (bin, args) => spawn(bin, args, { windowsHide: true, env: { ...process.env, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: "127.0.0.1,localhost,::1" } }) : undefined,
		});
		try {
			const origin = await tunnel.start(binary, port);
			tunnel.attachLifecycleWatch(disconnected);
			if (!tunnel.running || !/^https:\/\/[a-z0-9][a-z0-9-]*\.trycloudflare\.com$/i.test(origin)) throw new MobileServeError("cloudFailed");
			return { origin, stop: () => tunnel.stop() };
		} catch (error) {
			await tunnel.stop();
			if (error instanceof QuickTunnelRateLimitError) throw new MobileServeError(!retryLocalProxy && local && local !== proxy ? "cloudLimitedLocal" : "cloudLimited");
			if (retryLocalProxy) throw new MobileServeError("cloudProxyFailed");
			throw error;
		}
	};
}

export async function openMobileServe(localPort: number, disconnected: () => void, logger?: Pick<AppLogger, "warn">) {
	const binary = detectTailscaleBinary();
	if (!binary) throw new MobileServeError("missing");
	const command = defaultCommandFn(binary);
	const probe = async () => {
		const json = parseTailscaleStatusStdout((await command(["status", "--json"], { timeoutMs: 5000 })).stdout);
		const { loggedIn, dnsName } = parseTailscaleStatus(json);
		if (!loggedIn || !json.Self?.ID || json.Self.Online === false || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/i.test(dnsName)) throw new MobileServeError("offline");
		return { dnsName, id: json.Self.ID };
	};
	const node = await probe().catch(() => {
		throw new MobileServeError("offline");
	});
	const status = async () => (await command(["serve", "status", "--json"], { timeoutMs: 3500 })).stdout;
	inspectMobilePort(await status(), node.dnsName);
	const target = "http://127.0.0.1:" + localPort;
	// Foreground Serve is leased to this process. Closing it cannot delete another app's rule.
	const child = spawn(binary, ["serve", "--https=" + port, target], { windowsHide: true, env: buildTailscaleChildEnv(process.env), stdio: ["ignore", "pipe", "pipe"] });
	// 持续消费 stdout/stderr 防止管道写满卡住子进程；只保留尾部供诊断和识别。
	let output = "";
	let disabledUrl: string | undefined;
	const collect = (chunk: Buffer | string) => {
		output = (output + String(chunk)).slice(-8192);
		if (!disabledUrl) disabledUrl = parseServeDisabledUrl(output);
	};
	child.stdout?.on("data", collect);
	child.stderr?.on("data", collect);
	let closed = false;
	let stopping = false;
	let exitCode: number | null = null;
	const done = new Promise<void>((resolve) => {
		const finish = (code: number | null = null) => {
			exitCode = code ?? exitCode;
			if (closed) return;
			closed = true;
			resolve();
			if (!stopping) disconnected();
		};
		child.once("error", () => finish());
		child.once("close", (code) => finish(typeof code === "number" ? code : null));
	});
	const stop = async () => {
		stopping = true;
		if (!closed) child.kill();
		await done;
	};
	try {
		const deadline = Date.now() + 12000;
		while (!closed && Date.now() < deadline) {
			await delay(300);
			if (disabledUrl) throw new MobileServeError("serveDisabled", disabledUrl);
			if (closed) break;
			if (!inspectMobilePort(await status(), node.dnsName, target)) continue;
			const verified = await probe();
			if (closed || verified.id !== node.id || verified.dnsName !== node.dnsName) break;
			return { origin: "https://" + node.dnsName + ":" + port, stop };
		}
		if (disabledUrl) throw new MobileServeError("serveDisabled", disabledUrl);
		logger?.warn("mobile-serve", "tailscale serve did not become ready", { exitCode, output: output.trim().slice(-2000) });
		throw new MobileServeError("serve");
	} catch (error) {
		await stop();
		throw error;
	}
}
