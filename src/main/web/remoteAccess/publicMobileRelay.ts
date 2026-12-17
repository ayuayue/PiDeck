import { PUBLIC_MOBILE_RELAY_ORIGIN, publicRelayBase } from "../../../shared/publicMobileRelay";
import type { MobileStatus } from "../../../shared/types/mobilePairing";
import { DesktopConnector } from "../../../../public-mobile-relay/src/node/desktop-connector.mjs";
import { loadOrCreatePublicRelayCredentials } from "./publicMobileRelayCredentials";

export type PublicRelayLease = { origin: string; stop: () => void };
export type OpenPublicRelay = (port: number, disconnected: () => void) => Promise<PublicRelayLease>;

type RelaySocket = {
	readyState: number;
	on(event: string, fn: (...args: unknown[]) => void): void;
	send(data: string): void;
	close(code?: number, reason?: string): void;
	terminate(): void;
};

/** Node's global WebSocket, shaped like the reference connector's socket. Packaged builds must not depend on the ws package. */
class NodeRelaySocket implements RelaySocket {
	private readonly socket: WebSocket;
	private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

	constructor(url: string, options?: { headers?: Record<string, string> }) {
		const Socket = globalThis.WebSocket as unknown as new (address: string, init?: { headers?: Record<string, string> }) => WebSocket;
		this.socket = new Socket(url, { headers: options?.headers });
		this.socket.addEventListener("open", () => this.emit("open"));
		this.socket.addEventListener("message", (event) => {
			if (typeof event.data === "string") this.emit("message", event.data, false);
			else this.emit("message", event.data, true);
		});
		this.socket.addEventListener("close", (event) => this.emit("close", event.code));
		this.socket.addEventListener("error", () => this.emit("error", new Error("relay socket error")));
	}

	get readyState() {
		return this.socket.readyState;
	}

	on(event: string, fn: (...args: unknown[]) => void) {
		const set = this.listeners.get(event) ?? new Set();
		set.add(fn);
		this.listeners.set(event, set);
	}

	send(data: string) {
		this.socket.send(data);
	}

	close(code?: number, reason?: string) {
		this.socket.close(code, reason);
	}

	terminate() {
		this.socket.close();
	}

	private emit(event: string, ...args: unknown[]) {
		for (const fn of this.listeners.get(event) ?? []) fn(...args);
	}
}

function issueFor(error: unknown): MobileStatus["issue"] {
	const message = error instanceof Error ? error.message : "";
	return /HTTP 401|HTTP 403/.test(message) ? "publicRelayAuth" : "publicRelayFailed";
}

export function openOfficialMobileRelay(file: string): OpenPublicRelay {
	return async (port, disconnected) => {
		const creds = await loadOrCreatePublicRelayCredentials(file);
		let published = false;
		let closed = false;
		const connector = new DesktopConnector({
			relayOrigin: PUBLIC_MOBILE_RELAY_ORIGIN,
			hostId: creds.hostId,
			hostSecret: creds.hostSecret,
			localPort: port,
			reconnect: false,
			WebSocketImpl: NodeRelaySocket,
			onStatus: (status) => {
				if (status.type !== "closed") return;
				closed = true;
				if (published) disconnected();
			},
		});
		try {
			await connector.connect();
			if (closed) throw new Error("Official relay closed before the phone address was published");
		} catch (error) {
			connector.stop();
			throw Object.assign(new Error("Official relay failed"), { issue: issueFor(error) });
		}
		published = true;
		return {
			origin: publicRelayBase(creds.hostId),
			stop: () => connector.stop(),
		};
	};
}
