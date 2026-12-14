import { execFile } from "node:child_process";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname } from "node:os";
import { promisify } from "node:util";
import type { MobileAction, MobileDevice, MobileInvite, MobileStatus } from "../../shared/types/mobilePairing";
import { isMobileWebOrigin } from "./MobileWebOrigin";

type StoredDevice = MobileDevice & { digest: string };
type Service = { host: string; port: number; requiresAuth: boolean };
type ServeConfig = {
	TCP?: Record<string, { HTTPS?: boolean }>;
	Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
	AllowFunnel?: Record<string, boolean>;
};

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const loopback = new Set(["127.0.0.1", "localhost", "::1", "::ffff:127.0.0.1"]);

export function serveEndpoint(config: ServeConfig, port: number): string | undefined {
	for (const [address, site] of Object.entries(config.Web ?? {})) {
		const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net):(\d{1,5})$/i.exec(address);
		if (!match || !config.TCP?.[match[2]]?.HTTPS || config.AllowFunnel?.[address] || Number(match[2]) > 65535 || Number(match[2]) < 1) continue;
		const proxy = site.Handlers?.["/"]?.Proxy;
		if (proxy && ["127.0.0.1", "localhost", "[::1]"].some((host) => proxy === `http://${host}:${port}` || proxy === `http://${host}:${port}/`)) return `https://${match[1]}${match[2] === "443" ? "" : `:${match[2]}`}`;
	}
}

async function inspectServe(port: number) {
	const { stdout } = await promisify(execFile)("tailscale", ["serve", "status", "--json"], { timeout: 3500, windowsHide: true, maxBuffer: 256 * 1024 });
	return serveEndpoint(JSON.parse(stdout), port);
}

export class MobilePairing {
	private devices: StoredDevice[] = [];
	private invite?: MobileInvite;
	private attempts = 0;
	private loaded = false;
	private pending = Promise.resolve();
	private readonly responses = new Map<string, Set<ServerResponse>>();
	private readonly owners = new WeakMap<ServerResponse, string>();

	constructor(
		private readonly file: string,
		private readonly probe = inspectServe,
		private readonly now = Date.now,
	) {}

	private run<Result>(task: () => Promise<Result>): Promise<Result> {
		const operation = this.pending.then(async () => {
			if (!this.loaded) {
				const raw = await readFile(this.file, "utf8").catch((error) => {
					if (error.code === "ENOENT") return "[]";
					throw error;
				});
				const rows = JSON.parse(raw);
				if (!Array.isArray(rows) || !rows.every((row) => typeof row?.deviceId === "string" && typeof row.deviceName === "string" && Number.isFinite(row.createdAt) && /^[a-f0-9]{64}$/.test(row.digest))) throw new Error("Invalid device store");
				this.devices = rows;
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
		const temp = `${this.file}.${randomUUID()}.tmp`;
		try {
			await writeFile(temp, JSON.stringify(rows), { mode: 0o600, flag: "wx" });
			await rename(temp, this.file);
			this.devices = rows;
		} finally {
			await rm(temp, { force: true }).catch(() => undefined);
		}
	}

	private enabled(service: Service | null): service is Service {
		return Boolean(service?.requiresAuth && loopback.has(service.host));
	}

	async manage(input: MobileAction, service: Service | null): Promise<MobileStatus> {
		if (input.action === "revoke") await this.revoke(input.deviceId);
		if (input.action === "cancel") this.invite = undefined;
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
				const code = String(randomInt(100_000_000)).padStart(8, "0");
				this.invite = { baseURL, code, uri: `pideck://pair?url=${encodeURIComponent(baseURL)}&code=${code}`, expiresAt: this.now() + 120_000 };
				this.attempts = 5;
			}
			return { state, baseURL, invite: this.invite, devices: this.devices.map(({ deviceId, deviceName, createdAt }) => ({ deviceId, deviceName, createdAt })) };
		});
	}

	private local(request: IncomingMessage, service: Service | null) {
		return this.enabled(service) && loopback.has(request.socket.remoteAddress ?? "") && (!request.headers.origin || isMobileWebOrigin(request.headers.origin));
	}

	async exchange(request: IncomingMessage, service: Service | null, input: { code?: unknown; deviceName?: unknown } | null) {
		if (!this.local(request, service)) return;
		return this.run(async () => {
			const invite = this.invite;
			if (!invite || invite.expiresAt <= this.now()) return;
			if (--this.attempts === 0) this.invite = undefined;
			const deviceName = typeof input?.deviceName === "string" ? input.deviceName.trim() : "";
			if (input?.code !== invite.code || !deviceName || deviceName.length > 100 || /[\u0000-\u001f\u007f]/.test(deviceName)) return;
			this.invite = undefined;
			const token = `pdm_${randomBytes(32).toString("base64url")}`;
			const deviceId = randomUUID();
			await this.save([...this.devices, { deviceId, deviceName, createdAt: this.now(), digest: digest(token) }]);
			return { deviceId, token, hostName: hostname() || "PiDeck" };
		});
	}

	async authorize(request: IncomingMessage, response: ServerResponse, service: Service | null) {
		const token = /^Bearer (pdm_[\w-]{43})$/.exec(request.headers.authorization ?? "")?.[1];
		if (!token || !this.local(request, service)) return;
		return this.run(async () => {
			const hash = digest(token);
			const device = this.devices.find((row) => row.digest === hash);
			if (!device || response.destroyed) return;
			const open = this.responses.get(device.deviceId) ?? new Set<ServerResponse>();
			this.responses.set(device.deviceId, open);
			open.add(response);
			this.owners.set(response, device.deviceId);
			response.once("close", () => open.delete(response));
			return device.deviceId;
		});
	}

	deviceFor(response: ServerResponse) {
		return this.owners.get(response);
	}

	revoke(deviceId: string, except?: ServerResponse) {
		return this.run(async () => {
			await this.save(this.devices.filter((device) => device.deviceId !== deviceId));
			for (const response of this.responses.get(deviceId) ?? []) if (response !== except) response.destroy();
			this.responses.delete(deviceId);
		});
	}

	stop() {
		this.invite = undefined;
		for (const open of this.responses.values()) for (const response of open) response.destroy();
		this.responses.clear();
	}
}
