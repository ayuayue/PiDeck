import { createParser } from "eventsource-parser";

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
			const delay = Math.min(30_000, 500 * 2 ** Math.min(this.failures++, 6));
			this.timer = setTimeout(() => this.restart(), delay);
			this.onerror?.(error);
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
			if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) throw new Error(`Mobile stream ${response.status}`);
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
