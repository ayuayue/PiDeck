import { createParser } from "eventsource-parser";
import { createRetryingChatFetch } from "../web/webChatFetch";

type Status = "pending" | "trust" | "accepted" | "rejected" | "cancelled" | "unknown" | "missing";
type Attempt = { id: string; messageId: string; status: Status; interrupted: boolean; generation: symbol };

export class MobileDelivery {
	private readonly attempts = new Map<string, Attempt>();
	private readonly listeners = new Set<() => void>();

	constructor(private readonly request: typeof fetch) {}

	get = (id: string) => this.attempts.get(id);
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	clear() {
		this.attempts.clear();
		for (const listener of this.listeners) listener();
	}

	private update(id: string, attempt?: Attempt) {
		if (attempt) this.attempts.set(id, attempt);
		else this.attempts.delete(id);
		for (const listener of this.listeners) listener();
	}

	private async inspect({ id, messageId, generation }: Attempt, history: boolean, cancel = false): Promise<Status> {
		if (this.get(id)?.generation !== generation) return "unknown";
		const response = await this.request("/api/chat/status", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ id, messageId, cancel }),
		});
		if (!response.ok) return "unknown";
		const { status } = await response.json();
		if (this.get(id)?.generation !== generation) return "unknown";
		if (history && (status === "missing" || status === "unknown")) {
			const page = await this.request(`/api/sessions/${encodeURIComponent(id)}/messages/page`);
			if (!page.ok) return "unknown";
			const { messages } = await page.json();
			if (!Array.isArray(messages)) return "unknown";
			if (messages.some((message) => message.role === "user" && message.id === messageId)) return "accepted";
		}
		return ["pending", "trust", "accepted", "rejected", "cancelled", "missing"].includes(status) ? status : "unknown";
	}

	async refresh(id: string, cancel = false) {
		let attempt = this.get(id);
		if (!attempt) return;
		if (cancel) {
			attempt = { ...attempt, interrupted: true, status: "unknown" };
			this.update(id, attempt);
		}
		const status = await this.inspect(attempt, attempt.interrupted, cancel).catch(() => "unknown" as const);
		if (this.get(id) !== attempt) return;
		this.update(id, { ...attempt, status, interrupted: attempt.interrupted || cancel });
	}

	dismiss(id: string) {
		if (this.get(id)?.interrupted) this.update(id);
	}

	async send(body: string, signal: AbortSignal, send: () => Promise<Response>) {
		const { id, messageId }: { id: string; messageId: string } = JSON.parse(body);
		const attempt: Attempt = { id, messageId, status: "pending", interrupted: false, generation: Symbol() };
		this.update(id, attempt);
		const current = () => this.get(id)?.generation === attempt.generation && !signal.aborted;
		const onAbort = () => {
			const latest = this.get(id);
			if (latest?.generation === attempt.generation && !latest.interrupted) this.update(id);
		};
		signal.addEventListener("abort", onAbort, { once: true });
		const cleanup = () => signal.removeEventListener("abort", onAbort);
		const interrupt = () => {
			if (!current() || this.get(id)?.interrupted) return;
			this.update(id, { ...attempt, interrupted: true, status: "unknown" });
			void this.refresh(id);
		};
		let retry = false;
		const guarded = createRetryingChatFetch(async () => {
			if (retry) {
				const status = await this.inspect(attempt, true);
				if (!current() || status !== "missing") {
					if (current()) this.update(id, { ...attempt, interrupted: true, status });
					throw new Error("Delivery unconfirmed");
				}
			}
			retry = true;
			return send();
		});
		const response = await guarded("/api/chat", { body, signal }).catch((error) => {
			cleanup();
			interrupt();
			throw error;
		});
		if (!response.ok || !response.body) {
			cleanup();
			if (current()) this.update(id);
			return response;
		}
		const decoder = new TextDecoder();
		let done = false;
		const parser = createParser({
			onEvent: ({ data }) => {
				if (data === "[DONE]") done = true;
			},
		});
		const stream = new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				parser.feed(decoder.decode(chunk, { stream: true }));
				controller.enqueue(chunk);
			},
			flush: () => {
				if (!done) {
					interrupt();
					throw new TypeError("Chat stream interrupted");
				}
				if (current()) this.update(id);
			},
		});
		void response.body.pipeTo(stream.writable, { signal }).catch(interrupt).finally(cleanup);
		return new Response(stream.readable, response);
	}
}
