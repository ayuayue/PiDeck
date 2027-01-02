import type {
	AgentBackend,
	AgentGatewayCapability,
	AgentRuntimeState,
	AgentTab,
	AvailableModel,
	ChatMessage,
	CreateAgentInput,
	ImageContent,
	SessionMessageImageTarget,
	PiCommand,
	RewindCheckpointPage,
	RewindCheckpointPageParams,
	RewindRestoreResult,
	RewindRestoreScope,
	SendPromptInput,
	SendPromptResult,
	SessionRuntimeModelSelection,
	SessionUiResponseInput,
} from "../../shared/types";
import { agentEventTags } from "../../shared/ipc";
import type { SessionAgentGateway } from "../sessions/SessionRuntimeCoordinator";

/**
 * 多后端 agent 网关装配器：把 pi / dsh 等具体网关聚合成一个
 * `SessionAgentGateway`，供 SessionRuntimeCoordinator 无感消费。
 *
 * 路由规则：
 * - `create(input)` 按 `input.backend`（缺省走 `defaultBackend`，即 pi）选择网关；
 * - 其余按 agentId 路由到持有该 agent 的网关（ownerByAgent 缓存 + list() 兜底查找）；
 * - `onOutput` 聚合转发所有子网关事件（统一桥接进 sessions:runtime-event 用）。
 *
 * 能力（capabilities）取所有子网关的并集；具体能力缺失仍由各网关自行声明，
 * 上层 UI 按能力禁用入口。
 */
export class CompositeAgentGateway implements SessionAgentGateway {
	private readonly byBackend = new Map<AgentBackend, SessionAgentGateway>();
	private readonly ownerByAgent = new Map<string, SessionAgentGateway>();

	constructor(
		private readonly gateways: SessionAgentGateway[],
		private readonly defaultBackend: AgentBackend = "pi",
	) {
		for (const gateway of gateways) {
			this.byBackend.set(gateway.backend, gateway);
		}
	}

	/** 合成网关的身份：对外以默认后端自居（仅用于接口自洽，实际路由按 agent 归属）。 */
	get backend(): AgentBackend {
		return this.defaultBackend;
	}

	/** 可选能力并集。 */
	get capabilities(): ReadonlySet<AgentGatewayCapability> {
		const union = new Set<AgentGatewayCapability>();
		for (const gateway of this.gateways) {
			for (const capability of gateway.capabilities) union.add(capability);
		}
		return union;
	}

	/** 按 backend 解析网关；未知 backend 抛错（装配层应保证注册完整）。 */
	private resolveBackend(backend: AgentBackend | undefined): SessionAgentGateway {
		const target = backend ?? this.defaultBackend;
		const gateway = this.byBackend.get(target);
		if (!gateway) {
			throw new Error(`CompositeAgentGateway: no gateway for backend "${target}"`);
		}
		return gateway;
	}

	/** 按 agentId 定位网关；未知 agent 抛错（Coordinator 会转成 SESSION_COMMAND_FAILED）。 */
	private owner(agentId: string): SessionAgentGateway {
		const cached = this.ownerByAgent.get(agentId);
		if (cached) return cached;
		for (const gateway of this.gateways) {
			if (gateway.list().some((tab) => tab.id === agentId)) {
				this.ownerByAgent.set(agentId, gateway);
				return gateway;
			}
		}
		throw new Error(`CompositeAgentGateway: no gateway owns agent "${agentId}"`);
	}

	/** 可选能力存在性检查（不抽方法，避免丢 this）；缺失时抛与旧行为一致的错误，由 Coordinator 转 SESSION_COMMAND_FAILED。 */
	private requireCapability(gateway: SessionAgentGateway, method: "getCommands" | "reloadResources" | "exportHtml" | "editMessage" | "deleteMessage" | "setPermission" | "listCheckpoints" | "getCheckpointDiff" | "restoreCheckpoint"): void {
		if (typeof gateway[method] !== "function") {
			throw new Error(`CompositeAgentGateway: backend "${gateway.backend}" does not support ${method}`);
		}
	}

	runtimeIdentity(tab: AgentTab) {
		const gateway = this.owner(tab.id);
		return gateway.runtimeIdentity ? gateway.runtimeIdentity(tab) : tab;
	}
	list(): AgentTab[] {
		return this.gateways.flatMap((gateway) => gateway.list());
	}

	/**
	 * 激活/重启/换绑后的状态+消息窗口重下发（index.ts emitReplacementState 消费）。
	 * pi 网关实现窗口协议（窗口段 + windowStart/totalLength/fileVersion）；其余后端
	 * 没有 getMessageWindow，回退全量消息（ACP/DSH 的 live 列表本身有界，全量即窗口）。
	 * 此前 emitReplacementState 只查 pi AgentManager，ACP/DSH 的 tab 查不到直接 return，
	 * 重启/换绑后的状态与消息窗口重下发全部静默失效（2027-03 审计发现 B）。
	 */
	getMessageWindow(agentId: string): {
		messages: ChatMessage[];
		windowStart?: number;
		totalLength: number;
		fileVersion?: string;
		windowStartFilePos?: number;
	} {
		const gateway = this.owner(agentId);
		const ownerWindow = (gateway as { getMessageWindow?: (id: string) => { messages: ChatMessage[]; windowStart?: number; totalLength: number; fileVersion?: string; windowStartFilePos?: number } }).getMessageWindow;
		if (typeof ownerWindow === "function") return ownerWindow.call(gateway, agentId);
		const messages = gateway.getMessages(agentId);
		return { messages, totalLength: messages.length };
	}

	async sendPrompt(input: SendPromptInput): Promise<SendPromptResult> {
		return this.owner(input.agentId).sendPrompt(input);
	}

	getMessages(agentId: string): ChatMessage[] {
		return this.owner(agentId).getMessages(agentId);
	}

	async create(input: CreateAgentInput): Promise<AgentTab> {
		const gateway = this.resolveBackend(input.backend);
		const tab = await gateway.create(input);
		this.ownerByAgent.set(tab.id, gateway);
		return tab;
	}

	/** standby 认领只路由 pi 网关（dsh 无进程池概念）；命中后登记归属供后续 owner() 定位。 */
	async claimStandbyAgent(input: { projectId: string; sessionId: string; noSession?: boolean }): Promise<AgentTab | null> {
		const gateway = this.byBackend.get("pi");
		if (typeof gateway?.claimStandbyAgent !== "function") return null;
		const tab = await gateway.claimStandbyAgent(input);
		if (tab) this.ownerByAgent.set(tab.id, gateway);
		return tab;
	}

	/** standby 补热只路由 pi 网关；dsh-only 部署不会因此多 spawn pi 进程。 */
	ensureStandbyAgent(projectId: string): void {
		this.byBackend.get("pi")?.ensureStandbyAgent?.(projectId);
	}

	/** 草稿命令预览只路由 pi 网关（dsh 无 standby 池）；网关缺失/失败返回 null。 */
	async draftCommands(projectId: string): Promise<PiCommand[] | null> {
		const gateway = this.byBackend.get("pi");
		if (typeof gateway?.draftCommands !== "function") return null;
		return gateway.draftCommands(projectId);
	}

	async restart(agentId: string): Promise<AgentTab> {
		const gateway = this.owner(agentId);
		const tab = await gateway.restart(agentId);
		this.ownerByAgent.set(tab.id, gateway);
		return tab;
	}

	async stop(agentId: string): Promise<void> {
		return this.owner(agentId).stop(agentId);
	}

	async rename(agentId: string, name: string): Promise<AgentTab> {
		return this.owner(agentId).rename(agentId, name);
	}

	async abort(agentId: string): Promise<void> {
		return this.owner(agentId).abort(agentId);
	}

	async compact(agentId: string, prompt?: string): Promise<AgentRuntimeState> {
		return this.owner(agentId).compact(agentId, prompt);
	}

	async getRuntimeState(agentId: string): Promise<AgentRuntimeState> {
		return this.owner(agentId).getRuntimeState(agentId);
	}

	/** 可选能力转发：error 终态但进程仍存活时的原进程复活（pi 实现；dsh 未实现返回 false）。 */
	reviveIfProcessAlive(agentId: string): boolean {
		const gateway = this.owner(agentId);
		if (typeof gateway.reviveIfProcessAlive !== "function") return false;
		return gateway.reviveIfProcessAlive(agentId);
	}

	async getCommands(agentId: string): Promise<unknown[]> {
		const gateway = this.owner(agentId);
		this.requireCapability(gateway, "getCommands");
		return gateway.getCommands!(agentId);
	}

	async reloadResources(agentId: string): Promise<PiCommand[]> {
		const gateway = this.owner(agentId);
		this.requireCapability(gateway, "reloadResources");
		return gateway.reloadResources!(agentId);
	}

	async getAvailableModels(agentId: string): Promise<AvailableModel[]> {
		return this.owner(agentId).getAvailableModels(agentId);
	}

	async getAvailableThinkingLevels(agentId: string): Promise<string[] | undefined> {
		const gateway = this.owner(agentId);
		if (typeof gateway.getAvailableThinkingLevels !== "function") return undefined;
		return gateway.getAvailableThinkingLevels(agentId);
	}

	async exportHtml(agentId: string): Promise<unknown> {
		const gateway = this.owner(agentId);
		this.requireCapability(gateway, "exportHtml");
		return gateway.exportHtml!(agentId);
	}

	async editMessage(agentId: string, messageId: string, newText: string): Promise<void> {
		const gateway = this.owner(agentId);
		this.requireCapability(gateway, "editMessage");
		await gateway.editMessage?.(agentId, messageId, newText);
	}

	async deleteMessage(agentId: string, messageId: string): Promise<void> {
		const gateway = this.owner(agentId);
		this.requireCapability(gateway, "deleteMessage");
		await gateway.deleteMessage?.(agentId, messageId);
	}

	async listCheckpoints(agentId: string, params?: RewindCheckpointPageParams): Promise<RewindCheckpointPage> {
		const gateway = this.owner(agentId);
		this.requireCapability(gateway, "listCheckpoints");
		return gateway.listCheckpoints!(agentId, params);
	}

	async getCheckpointDiff(agentId: string, checkpointId: string): Promise<string> {
		const gateway = this.owner(agentId);
		this.requireCapability(gateway, "getCheckpointDiff");
		return gateway.getCheckpointDiff!(agentId, checkpointId);
	}

	async restoreCheckpoint(agentId: string, checkpointId: string, scope: RewindRestoreScope): Promise<RewindRestoreResult> {
		const gateway = this.owner(agentId);
		this.requireCapability(gateway, "restoreCheckpoint");
		return gateway.restoreCheckpoint!(agentId, checkpointId, scope);
	}

	/**
	 * 无 runtime 的 JSONL 改写只属于 pi：按默认后端解析网关，不按 agentId。
	 * DSH 网关没有该方法，走「不支持」错误，禁止硬造等价物。
	 */
	async mutatePersistedSessionMessage(
		sessionPath: string,
		messageId: string,
		operation: "edit" | "delete" | "resend" | "remove-image",
		options?: {
			newText?: string;
			environment?: import("../../shared/types").SessionEnvironment;
			wslDistro?: string;
			/** 渲染层消息的文件条目 id（meta.entryId），live randomUUID 的文件定位锚点。 */
			entryId?: string;
			imageTarget?: SessionMessageImageTarget;
		},
	): Promise<{ text: string; images?: ImageContent[] } | undefined> {
		const gateway = this.resolveBackend("pi");
		// 必须对象调用：抽成 const mutate = gateway.mutatePersistedSessionMessage 会丢 this，
		// AgentManager 内部读 this.toSessionHostPath 直接崩（「会话操作失败，请重试」）。
		if (typeof gateway.mutatePersistedSessionMessage !== "function") {
			throw new Error(`CompositeAgentGateway: backend "${gateway.backend}" does not support persisted session message mutation`);
		}
		return gateway.mutatePersistedSessionMessage(sessionPath, messageId, operation, options);
	}

	async prepareResendFromMessage(agentId: string, messageId: string): Promise<{ text: string; images?: ImageContent[] }> {
		return this.owner(agentId).prepareResendFromMessage(agentId, messageId);
	}

	async setModel(agentId: string, provider: string, modelId: string): Promise<unknown> {
		return this.owner(agentId).setModel(agentId, provider, modelId);
	}

	async getRuntimeModelThinkingState(agentId: string): Promise<SessionRuntimeModelSelection | undefined> {
		return this.owner(agentId).getRuntimeModelThinkingState?.(agentId);
	}

	async setThinking(agentId: string, level: string): Promise<unknown> {
		return this.owner(agentId).setThinking(agentId, level);
	}

	async setPermission(agentId: string, preset: string): Promise<unknown> {
		const gateway = this.owner(agentId);
		this.requireCapability(gateway, "setPermission");
		return gateway.setPermission!(agentId, preset);
	}

	/** 可选能力透传：pi 网关在会话时间线落系统提示；DSH 网关未实现则静默跳过。 */
	notifyModelPreferenceIgnored(agentId: string, provider: string, modelId: string): void {
		const gateway = this.owner(agentId);
		gateway.notifyModelPreferenceIgnored?.(agentId, provider, modelId);
	}

	async publishRuntimeState(agentId: string): Promise<void> {
		return this.owner(agentId).publishRuntimeState(agentId);
	}

	async getForkMessages(agentId: string): Promise<Array<{ entryId: string; text: string }>> {
		return this.owner(agentId).getForkMessages(agentId);
	}

	async forkSession(agentId: string, entryId: string): Promise<unknown> {
		return this.owner(agentId).forkSession(agentId, entryId);
	}

	async sendUIResponse(agentId: string, requestId: string, response: SessionUiResponseInput["response"]): Promise<unknown> {
		return this.owner(agentId).sendUIResponse(agentId, requestId, response);
	}

	touchUIRequest(agentId: string, requestId: string): boolean {
		return this.owner(agentId).touchUIRequest?.(agentId, requestId) ?? false;
	}

	notifyAskPending(agentId: string, sessionId: string, sessionTitle: string, question: string): void {
		for (const gateway of this.gateways) {
			if (gateway.list().some((tab) => tab.id === agentId)) {
				gateway.notifyAskPending(agentId, sessionId, sessionTitle, question);
				return;
			}
		}
	}

	/**
	 * 全后端状态快照订阅（桌宠等主进程内部消费者用）。
	 * 子网关的 agents:state 载荷只含自己的 tab，这里统一换成聚合后的 list()，
	 * 否则订阅方会拿 ACP 的列表把 pi 的 tab 覆盖掉。
	 */
	addStateListener(listener: (tabs: AgentTab[]) => void): () => void {
		return this.onOutput((channel) => {
			if (channel === agentEventTags.agentsState) listener(this.list());
		});
	}

	/** 全后端「成功收口」订阅：没有该能力的网关跳过（目前 pi/dsh/acp 都实现）。 */
	onAgentSettled(listener: (info: { agentId: string; title: string }) => void): () => void {
		const unsubscribers = this.gateways.map((gateway) => gateway.onAgentSettled?.(listener)).filter((unsubscribe): unsubscribe is () => void => typeof unsubscribe === "function");
		return () => {
			for (const unsubscribe of unsubscribers) unsubscribe();
		};
	}

	onOutput(listener: (channel: string, payload: unknown) => void): () => void {
		const unsubscribers = this.gateways.map((gateway) => gateway.onOutput(listener));
		return () => {
			for (const unsubscribe of unsubscribers) unsubscribe();
		};
	}
}
