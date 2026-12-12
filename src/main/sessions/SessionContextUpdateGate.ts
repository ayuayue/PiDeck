/** Serializes context writes and lets activations wait for the last committed context. */
export class SessionContextUpdateGate {
	private readonly pending = new Map<string, Promise<void>>();

	/** Register synchronously, before cancellation can publish a detached runtime. */
	run<T>(sessionId: string, update: () => Promise<T>): Promise<T> {
		const previous = this.pending.get(sessionId);
		const result = (async () => {
			await previous;
			return update();
		})();
		// A failed write must release waiters and must not poison later updates.
		const settled = result.then(
			() => undefined,
			() => undefined,
		);
		this.pending.set(sessionId, settled);
		void settled.then(() => {
			if (this.pending.get(sessionId) === settled) this.pending.delete(sessionId);
		});
		return result;
	}

	/** Callers recheck after waiting, since another write may have been queued. */
	wait(sessionId: string): Promise<void> | undefined {
		return this.pending.get(sessionId);
	}
}
