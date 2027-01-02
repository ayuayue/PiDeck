import type { TimelineNodeReply, TimelineNodeRequest } from "../../../../../shared/timelineNodeReads";

export function timelineNodeDemandKey(request: TimelineNodeRequest): string {
	if (request.kind === "assistant-body") return JSON.stringify([request.kind, request.entryId, request.part]);
	if (request.kind === "tool-result") return JSON.stringify([request.kind, request.entryId]);
	if (request.kind === "groups") return JSON.stringify(["groups", request.replyId]);
	if (request.kind === "children") return JSON.stringify(["children", request.groupId, request.revision, request.start, request.count]);
	return JSON.stringify([request.kind, request.groupId, request.revision, request.entryId]);
}

export type TimelineNodeDemandResult = { readonly kind: "reply"; readonly request: TimelineNodeRequest; readonly value: TimelineNodeReply } | { readonly kind: "error"; readonly request: TimelineNodeRequest; readonly error: unknown };

interface DemandSubscription {
	readonly request: TimelineNodeRequest;
}

/** One instance for one session/branch. A subscription represents one
 * uninterrupted mounted demand. Leaving the window retires that subscription
 * even when the transport cannot cancel a request already in progress. */
export class TimelineNodeDemand {
	private readonly subscriptions = new Map<string, DemandSubscription>();
	private readonly pending = new Map<string, DemandSubscription>();
	private readonly waitingBodies = new Set<() => Promise<void>>();
	private readonly bodyOwners = new Set<() => void>();
	private active = 0;
	private limit = 8;

	constructor(
		private readonly read: (request: TimelineNodeRequest) => Promise<TimelineNodeReply>,
		private readonly receive: (result: TimelineNodeDemandResult) => void,
	) {}

	sync(requests: readonly TimelineNodeRequest[], limit = 8): void {
		this.limit = Number.isFinite(limit) ? Math.min(8, Math.max(1, Math.floor(limit))) : 8;
		const desired = new Map(requests.map((request) => [timelineNodeDemandKey(request), request]));
		for (const key of this.subscriptions.keys()) {
			if (desired.has(key)) continue;
			this.subscriptions.delete(key);
			this.pending.delete(key);
		}
		// Reorder only queued work; subscriptions already in flight retain ownership.
		const waiting = new Set(this.pending.keys());
		this.pending.clear();
		for (const [key, request] of desired) {
			const existing = this.subscriptions.get(key);
			if (existing && !waiting.has(key)) continue;
			const subscription = existing ?? { request };
			this.subscriptions.set(key, subscription);
			this.pending.set(key, subscription);
		}
		this.drain();
	}

	reset(): void {
		for (const cancel of this.bodyOwners) cancel();
		this.subscriptions.clear();
		this.pending.clear();
	}

	// Retiring a subscription cancels queued work, not an already issued IPC.
	// Keep that slot occupied until settlement, even across a reset.
	private drain(): void {
		while (this.active < this.limit) {
			const body = this.waitingBodies.values().next().value;
			if (body) {
				this.waitingBodies.delete(body);
				this.active++;
				void body().finally(this.release);
				continue;
			}
			const first = this.pending.entries().next().value;
			if (!first) return;
			const [key, subscription] = first;
			this.pending.delete(key);
			this.active++;
			void this.deliver(key, subscription).finally(this.release);
		}
	}
	private readonly release = () => {
		this.active--;
		this.drain();
	};

	/** Hooks own their cancellation signal. Settling the consumer early must
	 * not return the concurrency slot until the issued IPC actually settles. */
	readBody(request: Extract<TimelineNodeRequest, { kind: "assistant-body" | "tool-result" | "tool-body" }>, signal: AbortSignal): Promise<TimelineNodeReply | undefined> {
		if (signal.aborted) return Promise.resolve(undefined);
		return new Promise((resolve, reject) => {
			const detach = () => {
				signal.removeEventListener("abort", cancel);
				this.bodyOwners.delete(cancel);
			};
			const cancel = () => {
				this.waitingBodies.delete(start);
				detach();
				resolve(undefined);
			};
			const start = async () => {
				await Promise.resolve();
				if (!this.bodyOwners.has(cancel)) return;
				try {
					resolve(await this.read(request));
				} catch (error) {
					reject(error);
				} finally {
					detach();
				}
			};
			this.bodyOwners.add(cancel);
			signal.addEventListener("abort", cancel, { once: true });
			this.waitingBodies.add(start);
			this.drain();
		});
	}

	/** Start only after this commit has finished. Recheck after both the
	 * microtask and the transport so a replaced tree cannot receive old work. */
	private async deliver(key: string, subscription: DemandSubscription): Promise<void> {
		await Promise.resolve();
		if (this.subscriptions.get(key) !== subscription) return;
		const { request } = subscription;
		let result: TimelineNodeDemandResult;
		try {
			result = { kind: "reply", request, value: await this.read(request) };
		} catch (error) {
			result = { kind: "error", request, error };
		}
		if (this.subscriptions.get(key) === subscription) this.receive(result);
	}
}
