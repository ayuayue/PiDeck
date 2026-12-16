import type { AgentTab, SendSessionPromptResult } from "../../../shared/types";

const DELIVERY_CACHE_TTL_MS = 10 * 60_000;
const DELIVERY_CACHE_MAX_ENTRIES = 500;

export class PromptDelivery {
	readonly createdAt = Date.now();
	status: "pending" | "accepted" | "rejected" | "unknown" | "cancelled" = "pending";
	settled = false;
	cancel?: () => void;
	readonly promise: Promise<SendSessionPromptResult>;

	constructor(
		readonly deviceId: string | undefined,
		send: (delivery: PromptDelivery) => Promise<SendSessionPromptResult>,
	) {
		this.promise = send(this)
			.then((result) => {
				if (this.status !== "cancelled") this.status = result.accepted ? "accepted" : (result.delivery ?? "rejected");
				return result;
			})
			.finally(() => {
				if (this.status === "pending") this.status = "unknown";
				this.cancel = undefined;
				this.settled = true;
			});
	}

	async waitForActivation(activation: Promise<AgentTab>) {
		const cancelled = new Promise<undefined>((resolve) => {
			this.cancel = () => {
				this.status = "cancelled";
				resolve(undefined);
			};
		});
		const ready = await Promise.race([activation, cancelled]);
		this.cancel = undefined;
		return this.status === "cancelled" ? undefined : ready;
	}
}

export function pruneDeliveryCache(entries: Map<string, PromptDelivery>) {
	const now = Date.now();
	for (const [key, entry] of entries) {
		if (entry.settled && now - entry.createdAt > DELIVERY_CACHE_TTL_MS) entries.delete(key);
	}
	if (entries.size <= DELIVERY_CACHE_MAX_ENTRIES) return;
	for (const [key, entry] of entries) {
		if (!entry.settled) continue;
		entries.delete(key);
		if (entries.size <= DELIVERY_CACHE_MAX_ENTRIES) break;
	}
}
