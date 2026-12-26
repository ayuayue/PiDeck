/**
 * #775：还没有绑定（bind）时到达的运行期事件不要静默丢弃。
 *
 * `emitSessionRuntimeEvent` 找不到绑定时原本直接 `return false`，实测有两类窗口在丢：
 * - fork / 换绑进行中：`beginRuntimeReplacement` 会删掉 agentIdBySession / sessionIdByAgent；
 * - agent 刚创建到 `bind()` 完成之间：fork 出来的新 agent 在 create completed 前 2~4 秒
 *   就开始吐 `agents:ui-request` / `agents:message`，那时它还没登记。
 *
 * 丢的不只是消息：`agents:ui-request`（用户确认 / 权限询问）丢了界面上既不显示也不处理。
 *
 * 这里按 agentId 暂存，等 `bind()` 建立绑定后按新绑定重投；换绑失败时丢弃。
 * 内存边界：每 agent 200 条、全局 64 个 agent、条目 30s TTL、单条载荷 >512KB 不缓存
 * （整块快照由换绑流程自己补发权威版）。
 */
const LIMIT_PER_AGENT = 200;
const TTL_MS = 30_000;
const MAX_AGENTS = 64;
const MAX_PAYLOAD_CHARS = 512 * 1024;

export interface BufferedRuntimeEvent {
	sourceChannel: string;
	payload: unknown;
	bufferedAt: number;
}

export class RuntimeEventBacklog {
	private readonly byAgent = new Map<string, BufferedRuntimeEvent[]>();
	private replayer: ((agentId: string) => void) | undefined;

	/** 注册「绑定建立后重投」的回调；由 index.ts 提供（需要 emitSessionRuntimeEvent）。 */
	setReplayer(replayer: ((agentId: string) => void) | undefined): void {
		this.replayer = replayer;
	}

	/** 暂存一条无绑定事件。返回 true 表示已入队（不算丢失）。 */
	buffer(agentId: string, sourceChannel: string, payload: unknown): boolean {
		const now = Date.now();
		this.prune(now);
		const existing = this.byAgent.get(agentId) ?? [];
		const fresh = existing.filter((entry) => now - entry.bufferedAt <= TTL_MS);
		if (fresh.length >= LIMIT_PER_AGENT) {
			this.byAgent.set(agentId, fresh);
			return false;
		}
		try {
			if (JSON.stringify(payload)?.length > MAX_PAYLOAD_CHARS) return false;
		} catch {
			return false;
		}
		fresh.push({ sourceChannel, payload, bufferedAt: now });
		this.byAgent.set(agentId, fresh);
		return true;
	}

	/** 取出并清空某 agent 的缓冲（按入队顺序）。 */
	take(agentId: string): BufferedRuntimeEvent[] {
		const events = this.byAgent.get(agentId) ?? [];
		this.byAgent.delete(agentId);
		return events;
	}

	/** 丢弃某 agent 的缓冲（换绑失败时用，免得变成永远不投的残留）。 */
	discard(agentId: string): void {
		this.byAgent.delete(agentId);
	}

	/** 绑定建立后重投缓冲；消费即清空，重投时即使再次入队也不会自激循环。 */
	replay(agentId: string): void {
		if (!this.replayer || !this.byAgent.has(agentId)) return;
		this.replayer(agentId);
	}

	private prune(now: number): void {
		for (const [agentId, entries] of this.byAgent) {
			const fresh = entries.filter((entry) => now - entry.bufferedAt <= TTL_MS);
			if (fresh.length === 0) this.byAgent.delete(agentId);
			else if (fresh.length !== entries.length) this.byAgent.set(agentId, fresh);
		}
		while (this.byAgent.size > MAX_AGENTS) {
			const oldest = this.byAgent.keys().next();
			if (oldest.done) break;
			this.byAgent.delete(oldest.value);
		}
	}
}

/** 进程级单例：绑定窗口只有一份，coordinator 与 index 共用。 */
export const runtimeEventBacklog = new RuntimeEventBacklog();

/** 接线：绑定建立后把缓冲事件按新绑定重投（index.ts 保持一行入口，避免主文件行数膨胀）。 */
export function attachRuntimeEventBacklogEmitter(emit: (agentId: string, sourceChannel: string, payload: unknown) => boolean): void {
	runtimeEventBacklog.setReplayer((agentId) => {
		for (const buffered of runtimeEventBacklog.take(agentId)) emit(agentId, buffered.sourceChannel, buffered.payload);
	});
}
