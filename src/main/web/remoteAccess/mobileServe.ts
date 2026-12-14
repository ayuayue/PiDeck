import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { buildTailscaleChildEnv, defaultCommandFn, detectTailscaleBinary, parseTailscaleStatus, parseTailscaleStatusStdout } from "./tailscaleAccess";
import type { MobileStatus } from "../../../shared/types/mobilePairing";

// A stable origin lets paired phones reconnect even when the loopback port changes.
const port = "18443";
export class MobileServeError extends Error {
	constructor(readonly issue: NonNullable<MobileStatus["issue"]>) {
		super(issue);
	}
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

export async function openMobileServe(localPort: number, disconnected: () => void) {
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
	const child = spawn(binary, ["serve", "--https=" + port, target], { windowsHide: true, env: buildTailscaleChildEnv(process.env), stdio: "ignore" });
	let closed = false;
	let stopping = false;
	const done = new Promise<void>((resolve) => {
		const finish = () => {
			if (closed) return;
			closed = true;
			resolve();
			if (!stopping) disconnected();
		};
		child.once("error", finish);
		child.once("close", finish);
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
			if (!inspectMobilePort(await status(), node.dnsName, target)) continue;
			const verified = await probe();
			if (closed || verified.id !== node.id || verified.dnsName !== node.dnsName) break;
			return { origin: "https://" + node.dnsName + ":" + port, stop };
		}
		throw new MobileServeError("serve");
	} catch (error) {
		await stop();
		throw error;
	}
}
