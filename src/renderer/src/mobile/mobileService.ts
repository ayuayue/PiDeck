import { MobileDelivery } from "./mobileDelivery";
import { normalizeSecureOrigin, validateMobileCredential, type MobileDeviceCredential } from "./mobileConnection";
import { MobileEventSource } from "./mobileStreams";

export type MobileServiceOptions = {
	origin: string;
	storage: {
		get(key: string): Promise<string | null>;
		set(key: string, value: string): Promise<void>;
		remove(key: string): Promise<void>;
	};
	nativeFetch: typeof fetch;
	onUnauthorized?: () => void;
};

function invitationCode(input: string, origin: string) {
	if (/^\d{8}$/.test(input)) return input;
	const invite = new URL(input);
	const code = invite.searchParams.get("code") ?? "";
	if (invite.protocol !== "pideck:" || invite.host !== "pair" || invite.username || invite.password || invite.hash || invite.pathname || invite.searchParams.size !== 2 || !/^\d{8}$/.test(code) || normalizeSecureOrigin(invite.searchParams.get("url") ?? "") !== origin) {
		throw new Error("Invalid mobile invitation");
	}
	return code;
}

function checkedCredential(value: MobileDeviceCredential, origin: string) {
	const credential = validateMobileCredential(value);
	if (credential.serverOrigin !== origin || !/^pdm_[\w-]{43}$/.test(credential.deviceToken)) throw new Error("Invalid mobile credential");
	return credential;
}

function chatBody(body: RequestInit["body"]) {
	if (typeof body !== "string") throw new Error("Expected a replayable chat body");
	const payload = JSON.parse(body);
	const user = payload.messages?.findLast((message: { role: string }) => message.role === "user");
	const id = payload.messageId ?? user?.id ?? crypto.randomUUID();
	if (!user || typeof id !== "string" || !id.trim()) throw new Error("Invalid mobile chat message");
	return JSON.stringify({ ...payload, messageId: id });
}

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

export function createMobileService(options: MobileServiceOptions) {
	const origin = normalizeSecureOrigin(options.origin);
	const key = `pideck.mobile.v1.${encodeURIComponent(origin)}`;
	const streams = new Set<MobileEventSource>();
	let credential: MobileDeviceCredential | undefined;
	let generation = new AbortController();
	let changing = false;
	let disposed = false;

	function reset() {
		credential = undefined;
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

	async function send(path: string, init: RequestInit, token?: string) {
		const url = new URL(path, origin);
		if (!path.startsWith("/api/") || url.origin !== origin || !url.pathname.startsWith("/api/") || url.hash || url.searchParams.has("token")) throw new Error("Invalid mobile API URL");
		const headers = new Headers(init.headers);
		for (const name of ["authorization", "origin", "cookie", "host", "referer", "if-none-match"]) headers.delete(name);
		if (token) headers.set("authorization", `Bearer ${token}`);
		const request = { ...init, headers, credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer" } satisfies RequestInit;
		init.signal?.throwIfAborted();
		const response = await options.nativeFetch(url.href, request);
		init.signal?.throwIfAborted();
		if (response.redirected || (response.url && new URL(response.url).origin !== origin) || (response.status >= 300 && response.status < 400)) throw new Error("Unexpected mobile redirect");
		return init.signal ? scopedResponse(response, init.signal) : response;
	}

	async function revokeToken(token: string, signal: AbortSignal) {
		const response = await send("/api/pair/revoke", { method: "POST", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) }, token);
		if (!response.ok || (await response.json()).ok !== true) throw new Error(`Mobile revoke ${response.status}`);
	}

	const request: typeof fetch = async (input, init = {}) => {
		if (typeof input !== "string" || !credential || changing || disposed) throw new Error("Mobile connection unavailable");
		const token = checkedCredential(credential, origin).deviceToken;
		if (input.startsWith("/api/pair/")) throw new Error("Use the mobile pairing service");
		const isChat = input === "/api/chat";
		const signals = [generation.signal];
		if (init.signal) signals.push(init.signal);
		if (!isChat && input !== "/api/events" && !input.endsWith("/stream")) signals.push(AbortSignal.timeout(30_000));
		const signal = AbortSignal.any(signals);
		const body = isChat ? chatBody(init.body) : undefined;
		const perform = () => send(input, { ...init, signal, body: body ?? init.body }, token);
		const response = body ? await delivery.send(body, signal, perform) : await perform();
		signal.throwIfAborted();
		if (response.status === 401) {
			await response.body?.cancel().catch(() => undefined);
			signal.throwIfAborted();
			reset();
			changing = true;
			try {
				const saved = await options.storage.get(key);
				if (saved && JSON.parse(saved).deviceToken === token) await options.storage.remove(key);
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
		fetch: request,
		pair(invitation: string, deviceName: string) {
			return exclusive(async () => {
				const code = invitationCode(invitation.trim(), origin);
				if (credential || (await options.storage.get(key)) !== null) throw new Error("Revoke the previous device first");
				if (disposed) throw new Error("Mobile service closed");
				const signal = AbortSignal.any([generation.signal, AbortSignal.timeout(15_000)]);
				const response = await send("/api/pair/exchange", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, deviceName }), signal });
				if (!response.ok) throw new Error(`Mobile exchange ${response.status}`);
				const result = await response.json();
				const issued = checkedCredential({ serverOrigin: origin, deviceId: result.deviceId, deviceToken: result.token, expiresAt: null }, origin);
				try {
					signal.throwIfAborted();
					await options.storage.set(key, JSON.stringify(issued));
				} catch (error) {
					await revokeToken(issued.deviceToken, new AbortController().signal);
					throw error;
				}
				signal.throwIfAborted();
				credential = issued;
			});
		},
		restore() {
			return exclusive(async () => {
				reset();
				const saved = await options.storage.get(key);
				if (disposed) throw new Error("Mobile service closed");
				if (saved === null) return false;
				credential = checkedCredential(JSON.parse(saved), origin);
				return true;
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
				if (saved && JSON.parse(saved).deviceToken === previous.deviceToken) await options.storage.remove(key);
			});
		},
		openStream(path: string) {
			if (!credential || disposed || changing) throw new Error("Mobile connection unavailable");
			const stream = new MobileEventSource(path, { request: (url, signal) => request(url, { signal, headers: { accept: "text/event-stream" } }), remove: () => streams.delete(stream) });
			streams.add(stream);
			stream.restart();
			return stream;
		},
		async resume() {
			for (const stream of streams) stream.restart();
			const response = await request("/api/state");
			if (!response.ok) throw new Error(`Mobile resume ${response.status}`);
			await response.json();
		},
		dispose() {
			disposed = true;
			reset();
		},
	};
}

export type MobileService = ReturnType<typeof createMobileService>;
