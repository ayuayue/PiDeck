/**
 * 自有 Cloudflare 固定隧道（Named Tunnel）中继。
 *
 * 与 quick tunnel 的差别：
 *   - quick: `cloudflared tunnel --url http://127.0.0.1:<随机端口>`，地址每次变化，不落配置；
 *   - named: `TUNNEL_TOKEN=... cloudflared tunnel --no-autoupdate run`，地址由用户在
 *     Cloudflare Zero Trust 里绑定 Public Hostname → `http://127.0.0.1:<固定端口>`，
 *     所以本机必须监听固定端口，手机端才能稳定使用同一个 HTTPS 地址。
 *
 * 两种用法：
 *   - 托管：保存 token，PiDeck 启动 cloudflared；token 只写 userData 下的 0600 文件。
 *   - 外部：用户自己运行 cloudflared/反代，配置不保存 token，PiDeck 只监听固定端口。
 *
 * 安全边界：token 只写 userData 下的 0600 文件，绝不进 renderer、日志、进程 argv
 * （经环境变量传递）；配置只允许 https 公网域名 + 1024–65535 端口，拒绝 loopback、
 * 内网后缀、RFC 2606 占位域名与 quick tunnel 域名。
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import type { AppLogger } from "../../logging/AppLogger";
import { MOBILE_RELAY_PORT, type MobileRelayConfig, type MobileRelayInfo, type MobileRelaySaveInput } from "../../../shared/types/mobilePairing";
import { detectCloudflaredBinary } from "./cloudflaredTunnel";
import { MobileServeError } from "./mobileServe";

export type MobileRelayDefaults = {
	origin?: string;
	port?: number | string;
	token?: string;
};

/** 仅供测试注入；生产走 node:child_process。 */
export type MobileRelaySpawnFn = (binary: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams;

export type MobileRelay = {
	info(): Promise<MobileRelayInfo>;
	config(): Promise<MobileRelayConfig | undefined>;
	save(input: MobileRelaySaveInput): Promise<MobileRelayConfig>;
	open(config: MobileRelayConfig, disconnected: () => void): Promise<{ origin: string; stop: () => Promise<void> }>;
};

const FILE_VERSION = 1;
const READY_TIMEOUT_MS = 30_000;
const STOP_RELEASE_MS = 3_000;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "::ffff:127.0.0.1"]);
const PUBLIC_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".test", ".invalid", ".trycloudflare.com"];

function invalid(): MobileServeError {
	return new MobileServeError("relayInvalid");
}

/** 归一化固定隧道对外地址：只接受 https 裸域名（可带默认端口 443）。 */
export function normalizeRelayOrigin(raw: unknown): string {
	if (typeof raw !== "string") throw invalid();
	const input = raw.trim();
	if (!input || input.length > 300) throw invalid();
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		throw invalid();
	}
	if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw invalid();
	if (url.pathname !== "/" && url.pathname !== "") throw invalid();
	if (url.port && url.port !== "443") throw invalid();
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	if (!host || host.length > 253 || isIP(host) !== 0) throw invalid();
	if (LOOPBACK.has(host)) throw invalid();
	if (PUBLIC_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix))) throw invalid();
	if (/(^|\.)(example\.(com|net|org))$/.test(host)) throw invalid();
	// 每一级都是合法 DNS label（字母数字开头结尾、可含连字符），保留 punycode。
	if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)) throw invalid();
	return `https://${host}`;
}

/** 固定端口必须是未受保护端口，避免要求管理员权限或和系统服务抢端口。 */
export function normalizeRelayPort(raw: unknown): number {
	const value = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1024 || value > 65535) throw invalid();
	return value;
}

/** Cloudflare tunnel token 是不透明文本；拒绝空白/控制字符，长度兜底。 */
export function normalizeRelayToken(raw: unknown): string {
	if (typeof raw !== "string") throw invalid();
	const token = raw.trim();
	if (token.length < 32 || token.length > 4096 || !/^[A-Za-z0-9+/=_.-]+$/.test(token)) throw invalid();
	return token;
}

export function normalizeRelayConfig(input: MobileRelaySaveInput, previousToken?: string): MobileRelayConfig {
	const origin = normalizeRelayOrigin(input.origin);
	const port = normalizeRelayPort(input.port);
	if (input.external === true) return { origin, port };
	const token = input.token === undefined || input.token === null || input.token === "" ? previousToken : normalizeRelayToken(input.token);
	if (!token) throw new MobileServeError("relayTokenRequired");
	return { origin, port, token };
}

function parseDefaults(defaults: MobileRelayDefaults | undefined, logger?: AppLogger): MobileRelayConfig | undefined {
	if (!defaults) return undefined;
	try {
		const external = defaults.token === undefined || defaults.token === "";
		return normalizeRelayConfig({ ...defaults, external });
	} catch (error) {
		logger?.warn("mobile-relay", "Ignoring invalid preset relay config", (error as Error).message);
		return undefined;
	}
}

function parseStored(text: string): MobileRelayConfig {
	const value = JSON.parse(text) as { version?: unknown; origin?: unknown; port?: unknown; token?: unknown };
	if (value?.version !== FILE_VERSION) throw invalid();
	return normalizeRelayConfig({ ...value, external: value.token === undefined || value.token === "" });
}

/** 配置仓库：持久化文件优先，出厂预置只作缺省值；损坏文件按未配置处理，保存时覆盖。 */
export class MobileRelayStore {
	private cache?: { config?: MobileRelayConfig; source?: "saved" | "default" };
	private loading?: Promise<void>;
	private readonly preset?: MobileRelayConfig;

	constructor(
		private readonly file: string,
		defaults?: MobileRelayDefaults,
		private readonly logger?: AppLogger,
	) {
		this.preset = parseDefaults(defaults, logger);
	}

	private async load(): Promise<void> {
		if (this.cache) return;
		this.loading ??= (async () => {
			const text = await readFile(this.file, "utf8").catch(() => "");
			if (text) {
				try {
					const config = parseStored(text);
					this.cache = { config, source: "saved" };
					return;
				} catch (error) {
					this.logger?.warn("mobile-relay", "Ignoring unreadable relay config", (error as Error).message);
				}
			}
			this.cache = this.preset ? { config: this.preset, source: "default" } : {};
		})().finally(() => {
			this.loading = undefined;
		});
		await this.loading;
	}

	async config(): Promise<MobileRelayConfig | undefined> {
		await this.load();
		return this.cache?.config;
	}

	async info(): Promise<MobileRelayInfo> {
		const config = await this.config();
		return {
			configured: Boolean(config),
			hasToken: Boolean(config?.token),
			...(this.cache?.source ? { source: this.cache.source } : {}),
			...(config ? { origin: config.origin, port: config.port } : {}),
		};
	}

	async save(input: MobileRelaySaveInput): Promise<MobileRelayConfig> {
		const previous = await this.config();
		const config = normalizeRelayConfig(input, previous?.token);
		const temp = `${this.file}.${randomUUID()}.tmp`;
		try {
			await writeFile(temp, JSON.stringify({ version: FILE_VERSION, ...config }), { mode: 0o600, flag: "wx" });
			await rename(temp, this.file);
		} finally {
			await rm(temp, { force: true });
		}
		this.cache = { config, source: "saved" };
		return config;
	}
}

function relayFailure(text: string): MobileServeError {
	return new MobileServeError(/unauthorized|invalid tunnel secret|invalid tunnel token|provided tunnel token|failed to unmarshal tunnel token|not a valid tunnel token|forbidden/i.test(text) ? "relayAuth" : "relayFailed");
}

/** 固定隧道子进程：token 走 TUNNEL_TOKEN，等 "Registered tunnel connection" 才算就绪。 */
class RelayTunnelProcess {
	private child?: ChildProcessWithoutNullStreams;
	private stopping = false;
	private ready = false;
	private output = "";
	private settled?: (ok: boolean) => void;
	private timer?: ReturnType<typeof setTimeout>;

	constructor(
		private readonly logger: AppLogger | undefined,
		private readonly disconnected: () => void,
		private readonly spawnFn?: MobileRelaySpawnFn,
		private readonly readyTimeoutMs = READY_TIMEOUT_MS,
	) {}

	async start(binary: string, config: MobileRelayConfig): Promise<void> {
		if (!binary) throw new MobileServeError("relayMissing");
		await new Promise<void>((resolve, reject) => {
			let settled = false;
			const done = (error?: Error) => {
				if (settled) return;
				settled = true;
				this.settled = undefined;
				clearTimeout(this.timer);
				if (error) reject(error);
				else resolve();
			};
			this.settled = (ok) => {
				done(ok ? undefined : relayFailure(this.output));
			};
			this.timer = setTimeout(() => done(new MobileServeError("relayFailed")), this.readyTimeoutMs);
			const args = ["tunnel", "--no-autoupdate", "run", "--protocol", "http2", "--edge-ip-version", "4"];
			const noProxy = [process.env.NO_PROXY, process.env.no_proxy, "127.0.0.1", "localhost", "::1"].filter(Boolean).join(",");
			const env: NodeJS.ProcessEnv = { ...process.env, TUNNEL_TOKEN: config.token, NO_PROXY: noProxy, no_proxy: noProxy };
			try {
				this.child = this.spawnFn ? this.spawnFn(binary, args, env) : (spawn(binary, args, { windowsHide: true, env }) as ChildProcessWithoutNullStreams);
			} catch {
				done(new MobileServeError("relayMissing"));
				return;
			}
			const child = this.child;
			const inspect = (chunk: Buffer) => {
				this.output = (this.output + chunk.toString()).slice(-65_536);
				if (!this.ready && /Registered tunnel connection|Connection [0-9a-f-]+ registered/i.test(this.output)) {
					this.ready = true;
					done();
				}
			};
			child.stdout.on("data", inspect);
			child.stderr.on("data", inspect);
			child.on("error", (error: NodeJS.ErrnoException) => {
				done(new MobileServeError(error.code === "ENOENT" ? "relayMissing" : "relayFailed"));
			});
			child.on("exit", () => {
				this.child = undefined;
				if (this.stopping) return;
				if (!this.ready) {
					done(relayFailure(this.output));
					return;
				}
				this.logger?.warn("mobile-relay", "Cloudflare relay tunnel exited");
				this.disconnected();
			});
		});
	}

	async stop(): Promise<void> {
		const child = this.child;
		if (!child) return;
		this.stopping = true;
		await new Promise<void>((resolve) => {
			let released = false;
			const finish = () => {
				if (released) return;
				released = true;
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(finish, STOP_RELEASE_MS);
			child.once("exit", finish);
			if (process.platform === "win32" && child.pid) {
				const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
				killer.on("error", () => child.kill());
				killer.on("exit", () => finish());
			} else {
				child.kill();
			}
		});
		this.child = undefined;
	}
}

/** 中继门面：配置读写 + 固定隧道启停。默认值由调用方注入（当前来自 PIDECK_MOBILE_RELAY_*）。 */
export function mobileRelay(options: { file: string; defaults?: MobileRelayDefaults; logger?: AppLogger; spawnFn?: MobileRelaySpawnFn; detectBinary?: () => string; readyTimeoutMs?: number }): MobileRelay {
	const store = new MobileRelayStore(options.file, options.defaults, options.logger);
	const detect = options.detectBinary ?? detectCloudflaredBinary;
	let tunnel: RelayTunnelProcess | undefined;
	return {
		info: () => store.info(),
		config: () => store.config(),
		save: (input) => store.save(input),
		async open(config, disconnected) {
			if (!config.token) {
				await tunnel?.stop();
				tunnel = undefined;
				return { origin: config.origin, stop: async () => {} };
			}
			if (!detect()) throw new MobileServeError("relayMissing");
			await tunnel?.stop();
			const binary = detect();
			const current = new RelayTunnelProcess(options.logger, disconnected, options.spawnFn, options.readyTimeoutMs);
			tunnel = current;
			try {
				await current.start(binary, config);
				return {
					origin: config.origin,
					stop: async () => {
						await current.stop();
						if (tunnel === current) tunnel = undefined;
					},
				};
			} catch (error) {
				await current.stop();
				if (tunnel === current) tunnel = undefined;
				throw error;
			}
		},
	};
}

/** 默认值预留：部署方可用环境变量预置自有域名/端口，可选私有令牌；首次保存后本机配置优先。 */
export function mobileRelayDefaults(env: NodeJS.ProcessEnv = process.env): MobileRelayDefaults {
	const origin = env.PIDECK_MOBILE_RELAY_ORIGIN?.trim();
	const port = env.PIDECK_MOBILE_RELAY_PORT?.trim();
	const token = env.PIDECK_MOBILE_RELAY_TOKEN?.trim();
	if (!origin) return {};
	return {
		origin,
		port: port || MOBILE_RELAY_PORT,
		...(token ? { token } : {}),
	};
}
