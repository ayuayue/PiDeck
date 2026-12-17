import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname } from "node:os";
import { isPrivateLanIpv4, privateLanBases, unwrapIpv4 } from "../../shared/lanDirect";
import { mobileChannelForOrigin } from "../../shared/publicMobileRelay";
import { readMobileDeviceName, type MobileAction, type MobileChannel, type MobileDevice, type MobileInvite, type MobileStatus } from "../../shared/types/mobilePairing";
import { MobilePollStreams } from "./MobilePollStreams";
import { isMobileWebOrigin } from "./MobileWebOrigin";

type StoredDevice = { deviceId: string; deviceName: string; createdAt: number; digest: string; origin?: string };
type Service = { host: string; port: number; requiresAuth: boolean };
type ServeConfig = {
	TCP?: Record<string, { HTTPS?: boolean }>;
	Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
	AllowFunnel?: Record<string, boolean>;
};

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const loopback = new Set(["127.0.0.1", "localhost", "::1", "::ffff:127.0.0.1"]);
const mobileBind = new Set([...loopback, "0.0.0.0", "::"]);
const LANE_TTL_MS = 10 * 60_000;

export function serveEndpoint(config: ServeConfig, port: number): string | undefined {
	for (const [address, site] of Object.entries(config.Web ?? {})) {
		const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net):(\d{1,5})$/i.exec(address);
		if (!match || !config.TCP?.[match[2]]?.HTTPS || config.AllowFunnel?.[address] || Number(match[2]) > 65535 || Number(match[2]) < 1) continue;
		const proxy = site.Handlers?.["/"]?.Proxy;
		if (proxy && ["127.0.0.1", "localhost", "[::1]"].some((host) => proxy === `http://${host}:${port}` || proxy === `http://${host}:${port}/`)) return `https://${match[1]}${match[2] === "443" ? "" : `:${match[2]}`}`;
	}
}

export type ApproveMobile = (device: string, signal: AbortSignal) => Promise<boolean>;

export class MobilePairing {
	readonly polls = new MobilePollStreams();
	private devices: StoredDevice[] = [];
	private invite?: MobileInvite;
	private attempts = 0;
	private approval?: AbortController;
	private temporary = false;
	private origin?: string;
	private loaded = false;
	/** Relay fixed port is bound and may already be reachable through a pre-existing tunnel, but the new origin is not committed yet: deny every device request instead of trusting the old pairing. */
	private activating = false;
	private pending = Promise.resolve();
	private readonly responses = new Map<string, Set<ServerResponse>>();
	private readonly owners = new WeakMap<ServerResponse, string>();
	private readonly lanes = new Map<string, { deviceId: string; expiresAt: number }>();

	constructor(
		private readonly file: string,
		private readonly probe: (port: number) => Promise<string | undefined>,
		private readonly approve: ApproveMobile,
		private readonly now = Date.now,
	) {}

	private run<Result>(task: () => Promise<Result>): Promise<Result> {
		const operation = this.pending.then(async () => {
			if (!this.loaded) {
				const raw = this.temporary
					? "[]"
					: await readFile(this.file, "utf8").catch((error) => {
							if (error.code === "ENOENT") return "[]";
							throw error;
						});
				const rows = JSON.parse(raw);
				if (!Array.isArray(rows) || !rows.every((row) => typeof row?.deviceId === "string" && typeof row.deviceName === "string" && Number.isFinite(row.createdAt) && /^[a-f0-9]{64}$/.test(row.digest) && (row.origin === undefined || typeof row.origin === "string"))) throw new Error("Invalid device store");
				const kept = this.origin === undefined ? rows : rows.filter((row) => row.origin === undefined || row.origin === this.origin);
				if (kept.length !== rows.length) await this.save(kept);
				else this.devices = rows;
				this.loaded = true;
			}
			return task();
		});
		this.pending = operation.then(
			() => undefined,
			() => undefined,
		);
		return operation;
	}

	private async save(rows: StoredDevice[]) {
		if (this.temporary) {
			this.devices = rows;
			return;
		}
		const temp = `${this.file}.${randomUUID()}.tmp`;
		try {
			await writeFile(temp, JSON.stringify(rows), { mode: 0o600, flag: "wx" });
			await rename(temp, this.file);
			this.devices = rows;
		} finally {
			await rm(temp, { force: true }).catch(() => undefined);
		}
	}

	/** Fixed-domain enable starts here: until selectChannel commits, the listener must authorize nobody. */
	beginActivation() {
		this.activating = true;
	}

	/** Enable failed or was aborted: the previous channel is live again. */
	endActivation() {
		this.activating = false;
	}

	// Quick Tunnel tokens must never be accepted on a later tunnel or on the private channel.
	// Relay devices are bound to their public origin: changing the address forces re-pairing,
	// while Tailscale rows (no origin) stay untouched and hidden from the relay channel.
	async selectChannel(temporary: boolean, origin?: string) {
		await this.pending;
		this.temporary = temporary;
		this.origin = temporary ? undefined : origin;
		this.loaded = false;
		this.devices = [];
		this.activating = false;
	}

	private matches(device: StoredDevice) {
		return this.origin === undefined ? device.origin === undefined : device.origin === this.origin;
	}

	// origin 只留在落盘记录里：有 origin 就是自有域名。没有 origin 的落盘记录只能是 Tailscale，临时隧道不落盘。
	private channelOf(device: StoredDevice): MobileChannel {
		return mobileChannelForOrigin(device.origin, this.temporary);
	}

	private listed(device: StoredDevice): MobileDevice {
		return { deviceId: device.deviceId, deviceName: device.deviceName, createdAt: device.createdAt, channel: this.channelOf(device) };
	}

	private enabled(service: Service | null): service is Service {
		return Boolean(service?.requiresAuth && mobileBind.has(service.host));
	}

	async manage(input: MobileAction, service: Service | null): Promise<MobileStatus> {
		if (input.action === "revoke") await this.revoke(input.deviceId);
		if (input.action === "rename") await this.rename(input.deviceId, input.deviceName);
		if (input.action === "cancel" || input.action === "invite") {
			this.invite = undefined;
			this.approval?.abort();
		}
		let state: MobileStatus["state"] = "disabled";
		let baseURL: string | undefined;
		if (this.enabled(service)) {
			try {
				baseURL = await this.probe(service.port);
				state = baseURL ? "ready" : "unconfigured";
			} catch {
				state = "unavailable";
			}
		}
		return this.run(async () => {
			if (this.invite && (this.invite.expiresAt <= this.now() || this.invite.baseURL !== baseURL)) this.invite = undefined;
			if (input.action === "invite" && baseURL) {
				const code = randomBytes(32).toString("base64url");
				this.invite = { baseURL, code, uri: `pideck://pair?url=${encodeURIComponent(baseURL)}&code=${code}`, expiresAt: this.now() + 120_000 };
				this.attempts = 5;
			}
			return { state, baseURL, invite: this.invite, devices: this.devices.filter((device) => this.matches(device)).map((device) => this.listed(device)) };
		});
	}

	private local(request: IncomingMessage, service: Service | null) {
		return this.enabled(service) && loopback.has(request.socket.remoteAddress ?? "") && (!request.headers.origin || isMobileWebOrigin(request.headers.origin));
	}

	async exchange(request: IncomingMessage, service: Service | null, input: { code?: unknown; deviceName?: unknown } | null, response: ServerResponse) {
		if (this.activating || !this.local(request, service) || response.destroyed) return;
		const invite = this.invite;
		if (!invite || invite.expiresAt <= this.now()) return;
		if (--this.attempts === 0) this.invite = undefined;
		const deviceName = readMobileDeviceName(input?.deviceName);
		if (input?.code !== invite.code || !deviceName) return;
		// Claim synchronously, but never hold the device-store queue across a human decision.
		this.invite = undefined;
		const approval = new AbortController();
		this.approval = approval;
		const abort = () => approval.abort();
		const timeout = setTimeout(abort, Math.min(60_000, invite.expiresAt - this.now()));
		response.once("close", abort);
		try {
			const allowed = await this.approve(deviceName, approval.signal).catch(() => false);
			if (!allowed) return;
			return await this.run(async () => {
				if (approval.signal.aborted || response.destroyed || this.approval !== approval || invite.expiresAt <= this.now()) return;
				const token = "pdm_" + randomBytes(32).toString("base64url");
				const deviceId = randomUUID();
				await this.save([...this.devices, { deviceId, deviceName, createdAt: this.now(), digest: digest(token), ...(this.origin ? { origin: this.origin } : {}) }]);
				if (approval.signal.aborted || response.destroyed) {
					await this.save(this.devices.filter((device) => device.deviceId !== deviceId));
					return;
				}
				// Custom Cloudflare domains cannot be detected from the hostname on the phone.
				return { deviceId, token, hostName: hostname() || "PiDeck", ...(this.origin ? { transport: "poll" as const } : {}) };
			});
		} finally {
			clearTimeout(timeout);
			response.off("close", abort);
			if (this.approval === approval) this.approval = undefined;
		}
	}

	async authorize(request: IncomingMessage, response: ServerResponse, service: Service | null) {
		const token = /^Bearer (pdm_[\w-]{43})$/.exec(request.headers.authorization ?? "")?.[1];
		if (this.activating || !token || !this.local(request, service)) return;
		return this.run(async () => {
			// Activation may start while this authorization waits for the store queue.
			if (this.activating) return;
			const hash = digest(token);
			const device = this.devices.find((row) => row.digest === hash && this.matches(row));
			if (!device || response.destroyed) return;
			this.track(device.deviceId, response);
			return device.deviceId;
		});
	}

	/** Issue a short LAN ticket. The long-lived device token stays on the loopback tunnel path. */
	direct(deviceId: string, port: number, addresses: readonly string[]) {
		this.dropLane(deviceId);
		const bases = privateLanBases(addresses, port);
		if (!bases.length || !this.devices.some((device) => device.deviceId === deviceId && this.matches(device))) return { bases: [] as string[] };
		const ticket = "pdt_" + randomBytes(32).toString("base64url");
		const expiresAt = this.now() + LANE_TTL_MS;
		this.lanes.set(digest(ticket), { deviceId, expiresAt });
		return { bases, ticket, expiresAt };
	}

	/** Accept only a live LAN ticket from a private address. Pairing paths and the device token are refused. */
	authorizeLane(request: IncomingMessage, response: ServerResponse): string | undefined {
		if (this.activating || response.destroyed) return;
		const path = new URL(request.url ?? "/", "http://localhost").pathname;
		if (!path.startsWith("/api/") || path.startsWith("/api/pair/")) return;
		const remote = unwrapIpv4(request.socket.remoteAddress ?? "");
		if (!isPrivateLanIpv4(remote)) return;
		const ticket = /^Bearer (pdt_[A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? "")?.[1];
		if (!ticket) return;
		const row = this.lanes.get(digest(ticket));
		if (!row || row.expiresAt <= this.now()) {
			if (row) this.lanes.delete(digest(ticket));
			return;
		}
		if (!this.devices.some((device) => device.deviceId === row.deviceId && this.matches(device))) return;
		this.track(row.deviceId, response);
		return row.deviceId;
	}

	private track(deviceId: string, response: ServerResponse) {
		const open = this.responses.get(deviceId) ?? new Set<ServerResponse>();
		this.responses.set(deviceId, open);
		open.add(response);
		this.owners.set(response, deviceId);
		response.once("close", () => open.delete(response));
	}

	private dropLane(deviceId: string) {
		for (const [key, row] of this.lanes) if (row.deviceId === deviceId || row.expiresAt <= this.now()) this.lanes.delete(key);
	}

	deviceFor(response: ServerResponse) {
		return this.owners.get(response);
	}

	rename(deviceId: string, deviceName: string) {
		const name = readMobileDeviceName(deviceName);
		if (!name) throw new Error("Invalid mobile device name");
		return this.run(async () => {
			const current = this.devices.find((device) => device.deviceId === deviceId);
			if (!current) throw new Error("Unknown mobile device");
			if (current.deviceName === name) return;
			await this.save(this.devices.map((device) => (device.deviceId === deviceId ? { ...device, deviceName: name } : device)));
		});
	}

	revoke(deviceId: string, except?: ServerResponse) {
		return this.run(async () => {
			await this.save(this.devices.filter((device) => device.deviceId !== deviceId));
			this.dropLane(deviceId);
			for (const response of this.responses.get(deviceId) ?? []) if (response !== except) response.destroy();
			this.polls.close(deviceId);
			this.responses.delete(deviceId);
		});
	}

	stop() {
		this.activating = false;
		this.lanes.clear();
		this.polls.close();
		this.approval?.abort();
		if (this.temporary) this.devices = [];
		this.invite = undefined;
		for (const open of this.responses.values()) for (const response of open) response.destroy();
		this.responses.clear();
	}
}
