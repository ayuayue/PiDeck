import { isLanDirectBase, joinLanApi } from "../../../shared/lanDirect";
import { MobileDelivery } from "./mobileDelivery";
import { isInvitationCode, isPublicRelayBase, joinMobileApi, normalizeMobileServer, parseMobileInvitation, validateMobileCredential, type MobileDeviceCredential, type MobileTransport } from "./mobileConnection";
import { MobileEventSource, mobileSignal, pollStream } from "./mobileStreams";

export type MobileConnectionRoute = "lan" | "remote";

export type MobileServiceOptions = {
	origin: string;
	storage: {
		get(key: string): Promise<string | null>;
		set(key: string, value: string): Promise<void>;
		remove(key: string): Promise<void>;
	};
	nativeFetch: typeof fetch;
	/** Optional transport for bounded JSON responses on authenticated polling connections. */
	relayFetch?: typeof fetch;
	/** Native cleartext client for a same-LAN short ticket. Absent on the web shell. */
	lanFetch?: typeof fetch;
	onUnauthorized?: () => void;
	onConnectionRoute?: (route: MobileConnectionRoute) => void;
	/** Cloudflare channels (Quick Tunnel or an own fixed hostname) must use "poll"; "auto" detects Quick Tunnel hosts. */
	transport?: "auto" | MobileTransport;
};

function invitationCode(input: string, origin: string) {
	if (isInvitationCode(input)) return input;
	const invite = parseMobileInvitation(input);
	if (invite.origin !== origin) throw new Error("Invalid mobile invitation");
	return invite.code;
}

function checkedCredential(value: MobileDeviceCredential, origin: string) {
	const credential = validateMobileCredential(value);
	if (credential.serverOrigin !== origin || !/^pdm_[\w-]{43}$/.test(credential.deviceToken)) throw new Error("Invalid mobile credential");
	return credential;
}

function usableCredential(raw: string, origin: string) {
	try {
		checkedCredential(JSON.parse(raw), origin);
		return true;
	} catch {
		return false;
	}
}

/** The stored device token, or undefined when the entry is corrupt or missing. */
function storedToken(raw: string | null) {
	if (!raw) return undefined;
	try {
		const value = JSON.parse(raw);
		return typeof value?.deviceToken === "string" ? value.deviceToken : undefined;
	} catch {
		return undefined;
	}
}

function ownsStoredCredential(raw: string | null, token: string) {
	if (raw === null) return false;
	const saved = storedToken(raw);
	// A corrupt entry cannot belong to another live pairing and is unusable; drop it.
	return saved === undefined || saved === token;
}

/** A parseable, valid credential for another server; restore must never delete it. */
function foreignCredential(raw: string, origin: string) {
	try {
		const value = JSON.parse(raw);
		return typeof value?.serverOrigin === "string" && normalizeMobileServer(value.serverOrigin) !== origin;
	} catch {
		return false;
	}
}

function negotiatedTransport(value: unknown): MobileTransport | undefined {
	return value === "poll" || value === "sse" ? value : undefined;
}

function chatBody(body: RequestInit["body"]) {
	if (typeof body !== "string") throw new Error("Expected a replayable chat body");
	const payload = JSON.parse(body);
	const user = payload.messages?.findLast((message: { role: string }) => message.role === "user");
	const id = payload.messageId ?? user?.id ?? crypto.randomUUID();
	if (!user || typeof id !== "string" || !id.trim()) throw new Error("Invalid mobile chat message");
	return JSON.stringify({ ...payload, messageId: id });
}

/** A recovery refresh that has not answered in this long belongs to a connection the network already dropped. */
const RESUME_TIMEOUT_MS = 5_000;

function scopedResponse(response: Response, signal: AbortSignal) {
	if (!response.body) return response;
	const body = response.body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				signal.throwIfAborted();
				controller.enqueue(chunk);
			},
		}),
		{ signal },
	);
	return new Response(body, response);
}

function responseStaysOnServer(responseUrl: string, server: string) {
	const url = new URL(responseUrl);
	const base = new URL(server);
	if (url.origin !== base.origin || url.username || url.password || url.hash) return false;
	if (base.pathname === "/") return true;
	return url.pathname === base.pathname || url.pathname.startsWith(`${base.pathname}/`);
}

export function createMobileService(options: MobileServiceOptions) {
	const origin = normalizeMobileServer(options.origin);
	const publicRelay = isPublicRelayBase(origin);
	const quickTunnel = new URL(origin).hostname.endsWith(".trycloudflare.com");
	const configuredTransport = options.transport ?? "auto";
	const fallbackTransport: MobileTransport = quickTunnel || publicRelay ? "poll" : "sse";
	const resolveTransport = (stored?: MobileTransport): MobileTransport => (configuredTransport === "auto" ? (stored ?? fallbackTransport) : configuredTransport);
	const key = `pideck.mobile.v1.${encodeURIComponent(origin)}`;
	const streams = new Set<MobileEventSource>();
	let credential: MobileDeviceCredential | undefined;
	let lane: { base: string; ticket: string; expiresAt: number } | undefined;
	let connectionRoute: MobileConnectionRoute = "remote";
	let probing: Promise<void> | undefined;
	let probedAt = 0;
	let transport = resolveTransport();
	let generation = new AbortController();
	let changing = false;
	let disposed = false;
	let resuming: { promise: Promise<void>; controller: AbortController } | undefined;

	function setLane(next: typeof lane) {
		lane = next;
		const nextRoute: MobileConnectionRoute = next ? "lan" : "remote";
		if (connectionRoute === nextRoute) return;
		connectionRoute = nextRoute;
		options.onConnectionRoute?.(nextRoute);
	}

	function reset() {
		credential = undefined;
		setLane(undefined);
		generation.abort();
		delivery.clear();
		generation = new AbortController();
		for (const stream of streams) stream.close();
	}

	async function exclusive<Result>(operation: () => Promise<Result>) {
		if (disposed || changing) throw new Error("Mobile connection unavailable");
		changing = true;
		try {
			return await operation();
		} finally {
			changing = false;
		}
	}

	async function dispatch(server: string, path: string, init: RequestInit, token: string | undefined, viaLane: boolean) {
		const url = viaLane ? joinLanApi(server, path) : joinMobileApi(origin, path);
		const headers = new Headers(init.headers);
		for (const name of ["authorization", "origin", "cookie", "host", "referer", "if-none-match"]) headers.delete(name);
		if (token) headers.set("authorization", `Bearer ${token}`);
		const request = { ...init, headers, credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer" } satisfies RequestInit;
		init.signal?.throwIfAborted();
		const relay = !viaLane && !publicRelay && transport === "poll" && token && !url.pathname.startsWith("/api/pair/") ? options.relayFetch : undefined;
		const transportFetch = viaLane ? options.lanFetch : (relay ?? options.nativeFetch);
		if (!transportFetch) throw new Error("LAN transport unavailable");
		const response = await transportFetch(url.href, request);
		init.signal?.throwIfAborted();
		if (response.redirected || (response.url && !responseStaysOnServer(response.url, server)) || (response.status >= 300 && response.status < 400)) throw new Error("Unexpected mobile redirect");
		return init.signal ? scopedResponse(response, init.signal) : response;
	}

	function laneFor(path: string, token?: string) {
		if (!lane || !options.lanFetch || !token || path.startsWith("/api/pair/") || path === "/api/mobile/direct") return;
		if (!isLanDirectBase(lane.base) || lane.expiresAt <= Date.now()) {
			setLane(undefined);
			return;
		}
		return lane;
	}

	async function send(path: string, init: RequestInit, token?: string) {
		const active = laneFor(path, token);
		const method = (init.method ?? "GET").toUpperCase();
		const replayable = (method === "GET" || method === "HEAD") && !init.body;
		try {
			const response = await dispatch(active?.base ?? origin, path, init, active?.ticket ?? token, Boolean(active));
			if (!active || response.status !== 401) return response;
			await response.body?.cancel().catch(() => undefined);
			setLane(undefined);
			if (init.signal?.aborted || !replayable) throw new Error("LAN ticket rejected");
			return dispatch(origin, path, init, token, false);
		} catch (error) {
			if (!active || init.signal?.aborted) throw error;
			setLane(undefined);
			if (!replayable) throw error;
			return dispatch(origin, path, init, token, false);
		}
	}

	function preferLan() {
		const lanFetch = options.lanFetch;
		if (!lanFetch || !credential || disposed) return Promise.resolve();
		if (probing) return probing;
		const token = credential.deviceToken;
		probedAt = Date.now();
		probing = (async () => {
			let direct: Response;
			try {
				direct = await send("/api/mobile/direct", { method: "GET", signal: AbortSignal.timeout(8_000) }, token);
			} catch {
				return;
			}
			if (disposed || credential?.deviceToken !== token || !direct.ok) return;
			const body = await direct.json().catch(() => undefined);
			const basesValue = body && typeof body === "object" && "bases" in body ? body.bases : undefined;
			const ticketValue = body && typeof body === "object" && "ticket" in body ? body.ticket : undefined;
			const expiresValue = body && typeof body === "object" && "expiresAt" in body ? body.expiresAt : undefined;
			const bases = Array.isArray(basesValue) ? basesValue.filter((item): item is string => typeof item === "string" && isLanDirectBase(item)) : [];
			const ticket = typeof ticketValue === "string" && /^pdt_[A-Za-z0-9_-]{43}$/.test(ticketValue) ? ticketValue : undefined;
			const expiresAt = typeof expiresValue === "number" && expiresValue > Date.now() ? expiresValue : undefined;
			if (!ticket || !expiresAt || !bases.length) return;
			const winner = await Promise.any(
				bases.slice(0, 8).map(async (base) => {
					const ping = await lanFetch(joinLanApi(base, "/api/mobile/ping").href, {
						method: "GET",
						headers: { authorization: `Bearer ${ticket}` },
						credentials: "omit",
						redirect: "error",
						cache: "no-store",
						signal: AbortSignal.timeout(1_200),
					});
					if (!ping.ok) throw new Error("LAN probe failed");
					const payload = await ping.json().catch(() => undefined);
					if (!payload || typeof payload !== "object" || !("ok" in payload) || payload.ok !== true) throw new Error("LAN probe failed");
					return base;
				}),
			).catch(() => undefined);
			if (!winner || disposed || credential?.deviceToken !== token) return;
			setLane({ base: winner, ticket, expiresAt });
		})().finally(() => {
			probing = undefined;
		});
		return probing;
	}

	async function revokeToken(token: string, signal: AbortSignal) {
		const response = await send("/api/pair/revoke", { method: "POST", signal: mobileSignal([signal, AbortSignal.timeout(15_000)]) }, token);
		if (!response.ok || (await response.json()).ok !== true) throw new Error(`Mobile revoke ${response.status}`);
	}

	const request: typeof fetch = async (input, init = {}) => {
		if (typeof input !== "string" || !credential || changing || disposed) throw new Error("Mobile connection unavailable");
		const token = checkedCredential(credential, origin).deviceToken;
		if (options.lanFetch && probedAt === 0) await preferLan();
		else if (options.lanFetch && (!lane || lane.expiresAt < Date.now() + 60_000) && Date.now() - probedAt > 60_000) void preferLan();
		if (input.startsWith("/api/pair/")) throw new Error("Use the mobile pairing service");
		const isChat = input === "/api/chat";
		const signals = [generation.signal];
		if (init.signal) signals.push(init.signal);
		const streaming = isChat || input === "/api/events" || input.endsWith("/stream");
		if (!streaming) signals.push(AbortSignal.timeout(30_000));
		const signal = mobileSignal(signals);
		const body = isChat ? chatBody(init.body) : undefined;
		const perform = async () => {
			const options = { ...init, signal, body: body ?? init.body };
			if (transport !== "poll" || !streaming) return send(input, options, token);
			const open = await send(input + "?transport=poll", { ...options, signal: mobileSignal([signal, AbortSignal.timeout(20_000)]), headers: { accept: "application/json", ...(isChat ? { "content-type": "application/json" } : {}) } }, token);
			return pollStream(open, request, signal);
		};
		const response = body ? await delivery.send(body, signal, perform) : await perform();
		signal.throwIfAborted();
		if (response.status === 401) {
			await response.body?.cancel().catch(() => undefined);
			signal.throwIfAborted();
			reset();
			changing = true;
			try {
				const saved = await options.storage.get(key);
				if (ownsStoredCredential(saved, token)) await options.storage.remove(key);
			} finally {
				changing = false;
				options.onUnauthorized?.();
			}
			throw new Error("Mobile authentication expired");
		}
		return response;
	};

	const delivery = new MobileDelivery(request);
	return {
		delivery,
		quickTunnel,
		get transport(): MobileTransport {
			return transport;
		},
		get connectionRoute(): MobileConnectionRoute {
			return connectionRoute;
		},
		fetch: request,
		pair(invitation: string, deviceName: string) {
			return exclusive(async () => {
				const code = invitationCode(invitation.trim(), origin);
				const saved = await options.storage.get(key);
				// Only a usable credential blocks pairing; a corrupt or expired entry is replaced.
				if (credential || (saved !== null && usableCredential(saved, origin))) throw new Error("Revoke the previous device first");
				if (disposed) throw new Error("Mobile service closed");
				// Replace an unusable own entry, but never delete a credential that belongs to another server.
				if (saved !== null && !foreignCredential(saved, origin)) await options.storage.remove(key).catch(() => undefined);
				const signal = mobileSignal([generation.signal, AbortSignal.timeout(75_000)]);
				const response = await send("/api/pair/exchange", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, deviceName }), signal });
				if (!response.ok) throw new Error(`Mobile exchange ${response.status}`);
				const result = await response.json();
				const chosen = resolveTransport(negotiatedTransport(result.transport));
				const issued = checkedCredential({ serverOrigin: origin, deviceId: result.deviceId, deviceToken: result.token, expiresAt: null, transport: chosen }, origin);
				signal.throwIfAborted();
				try {
					await options.storage.set(key, JSON.stringify(issued));
				} catch (error) {
					await revokeToken(issued.deviceToken, new AbortController().signal).catch(() => undefined);
					throw error;
				}
				// The credential is durable once written, so pairing completes even if the caller was unmounted;
				// the shell still saves the origin afterwards, which makes the next launch recoverable.
				if (!disposed) credential = issued;
				transport = chosen;
				void preferLan();
				return { hostName: typeof result.hostName === "string" ? result.hostName.trim().slice(0, 80) : "" };
			});
		},
		restore() {
			return exclusive(async () => {
				reset();
				transport = resolveTransport();
				const saved = await options.storage.get(key);
				if (disposed) throw new Error("Mobile service closed");
				if (saved === null) return false;
				try {
					const restored = checkedCredential(JSON.parse(saved), origin);
					credential = restored;
					transport = resolveTransport(restored.transport);
					await preferLan();
					return true;
				} catch {
					// An unreadable or expired entry must not wedge startup: drop it and pair again.
					// A credential belonging to another server is not ours to delete.
					if (!foreignCredential(saved, origin)) await options.storage.remove(key);
					if (disposed) throw new Error("Mobile service closed");
					return false;
				}
			});
		},
		forget() {
			return exclusive(async () => {
				await options.storage.remove(key);
				reset();
			});
		},
		revoke() {
			return exclusive(async () => {
				if (!credential) throw new Error("No paired mobile device");
				const previous = credential;
				reset();
				try {
					await revokeToken(previous.deviceToken, generation.signal);
				} catch (error) {
					if (!disposed) credential = previous;
					throw error;
				}
				const saved = await options.storage.get(key);
				if (ownsStoredCredential(saved, previous.deviceToken)) await options.storage.remove(key);
			});
		},
		openStream(path: string) {
			if (!credential || disposed || changing) throw new Error("Mobile connection unavailable");
			const stream = new MobileEventSource(path, { request: (url, signal) => request(url, { signal, headers: { accept: "text/event-stream" } }), remove: () => streams.delete(stream) });
			streams.add(stream);
			stream.restart();
			return stream;
		},
		/**
		 * Restart the live subscriptions and refresh state once. The attempt is scoped: revoking,
		 * forgetting or a superseding {@link cancelResume} aborts only this refresh, never chat or auth.
		 * `streams: false` retries a failed refresh without interrupting a subscription that already
		 * recovered.
		 */
		async resume(options: { streams?: boolean; initial?: boolean } = {}) {
			// Foreground events arrive in bursts (and both appStateChange and visibilitychange fire);
			// share one restart+refresh instead of duplicating state requests and stream restarts.
			if (resuming) return resuming.promise;
			const controller = new AbortController();
			const restart = options.streams !== false;
			const promise = (async () => {
				if (restart) for (const stream of streams) stream.restart();
				// A 30 s state refresh would keep the app offline for a socket the network switch already
				// black-holed; recovery answers within one short attempt so the caller can retry sooner.
				// Cold start has no retry loop yet; retain the normal request deadline for slow links.
				const signal = options.initial ? controller.signal : mobileSignal([controller.signal, AbortSignal.timeout(RESUME_TIMEOUT_MS)]);
				const response = await request("/api/state", { signal });
				if (!response.ok) throw new Error(`Mobile resume ${response.status}`);
				await response.json();
			})().finally(() => {
				// Only the attempt that still owns the slot may clear it: a superseded attempt settles later.
				if (resuming?.controller === controller) resuming = undefined;
			});
			resuming = { promise, controller };
			return promise;
		},
		/** Cancel an in-flight recovery the network switch or backgrounding made stale; the next resume starts fresh. */
		cancelResume() {
			const current = resuming;
			resuming = undefined;
			current?.controller.abort();
		},
		dispose() {
			disposed = true;
			reset();
		},
	};
}

export type MobileService = ReturnType<typeof createMobileService>;
