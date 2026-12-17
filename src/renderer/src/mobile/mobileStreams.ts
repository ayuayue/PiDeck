import { createParser } from "eventsource-parser";

// Android WebView 103–115 supports timeout and abort reasons, but not AbortSignal.any.
export function mobileSignal(signals: AbortSignal[]): AbortSignal {
	if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
	const controller = new AbortController();
	for (const signal of signals) {
		if (signal.aborted) {
			controller.abort(signal.reason);
			break;
		}
		signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true, signal: controller.signal });
	}
	return controller.signal;
}

/** Reassemble finite, authenticated Quick Tunnel responses for the unchanged WebChat consumers. */
export async function pollStream(open: Response, request: typeof fetch, signal: AbortSignal) {
	if (!open.ok) return open;
	const { stream } = await open.json();
	if (typeof stream !== "string" || !/^[a-f0-9-]{36}$/.test(stream)) throw new Error("Invalid mobile stream");
	const controller = new AbortController();
	const scope = mobileSignal([signal, controller.signal]);
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		async pull(output) {
			try {
				const next = await request("/api/mobile/poll", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stream }), signal: scope });
				if (!next.ok) throw new Error(`Mobile poll ${next.status}`);
				const { wire, done } = await next.json();
				scope.throwIfAborted();
				if (typeof wire !== "string" || typeof done !== "boolean") throw new Error("Invalid mobile frames");
				output.enqueue(encoder.encode(wire));
				if (done) {
					output.close();
					controller.abort();
					return;
				}
				// A peer that answers polls instantly must not keep this pull loop on the microtask queue:
				// without a macrotask boundary timers (watchdogs, UI, test deadlines) never run.
				await new Promise((resolve) => setTimeout(resolve, 0));
				scope.throwIfAborted();
			} catch (error) {
				// Release the abort listeners the scope added for this stream; the body is terminal either way.
				controller.abort();
				throw error;
			}
		},
		cancel: () => controller.abort(),
	});
	return new Response(body, { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } });
}

type StreamOptions = {
	request: (path: string, signal: AbortSignal) => Promise<Response>;
	remove: () => void;
};

export class MobileEventSource extends EventTarget {
	onopen: (() => void) | null = null;
	onerror: ((error: unknown) => void) | null = null;
	onmessage: ((event: MessageEvent<string>) => void) | null = null;
	private current?: AbortController;
	private timer?: ReturnType<typeof setTimeout>;
	private failures = 0;
	private closed = false;

	constructor(
		private readonly path: string,
		private readonly options: StreamOptions,
	) {
		super();
		if (path !== "/api/events" && !/^\/api\/sessions\/[^/?#]+\/stream$/.test(path)) throw new Error("Invalid mobile SSE path");
	}

	close() {
		this.closed = true;
		clearTimeout(this.timer);
		this.current?.abort();
		this.options.remove();
	}

	restart() {
		if (this.closed) return;
		clearTimeout(this.timer);
		this.current?.abort();
		const controller = new AbortController();
		this.current = controller;
		void this.consume(controller).catch((error) => {
			if (this.closed || this.current !== controller) return;
			const status = (error as { status?: unknown }).status;
			this.onerror?.(error);
			// A refused path (deleted session, revoked origin, stale build) will not heal by retrying.
			if (typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429) {
				this.close();
				return;
			}
			const delay = Math.min(30_000, 500 * 2 ** Math.min(this.failures++, 6));
			this.timer = setTimeout(() => this.restart(), delay);
		});
	}

	private async consume(controller: AbortController) {
		const { signal } = controller;
		const timeout = () => controller.abort();
		let watchdog = setTimeout(timeout, 20_000);
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		try {
			const response = await this.options.request(this.path, signal);
			signal.throwIfAborted();
			if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) throw Object.assign(new Error(`Mobile stream ${response.status}`), { status: response.status });
			reader = response.body.getReader();
			this.onopen?.();
			const decoder = new TextDecoder();
			const parser = createParser({
				maxBufferSize: 16 * 1024 * 1024,
				onError(error) {
					if (error.type === "max-buffer-size-exceeded") throw error;
				},
				onEvent: ({ event, data }) => {
					signal.throwIfAborted();
					const frame = new MessageEvent(event || "message", { data });
					if (frame.type === "message") this.onmessage?.(frame);
					this.dispatchEvent(frame);
				},
			});
			const opened = Date.now();
			while (!signal.aborted) {
				clearTimeout(watchdog);
				watchdog = setTimeout(timeout, 45_000);
				const chunk = await reader.read();
				signal.throwIfAborted();
				if (chunk.done) throw new Error("Mobile stream interrupted");
				if (Date.now() - opened >= 15_000) this.failures = 0;
				parser.feed(decoder.decode(chunk.value, { stream: true }));
			}
		} finally {
			clearTimeout(watchdog);
			controller.abort();
			await reader?.cancel().catch(() => undefined);
		}
	}
}
