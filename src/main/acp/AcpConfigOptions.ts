/**
 * ACP 会话级配置写入：session/set_config_option 的串行化下发 + 工具级记忆重放。
 *
 * 从 AcpAgentManager 抽出：配置写入是「串行链 + 迟到校验 + 记忆只落 agent 实际接受值」
 * 一整套约束（乱序响应、boolean 帧形状 #451、启动参数已定档时记忆让路），散在 manager
 * 里最容易在补一条记忆来源时破坏串行性。runtime 归属/通道发布仍经 host 回到 manager，
 * 会话成败判定不在此模块（失败只记日志，不能让记忆阻断开会话）。
 */
import type { AgentTab } from "../../shared/types/agent";
import type { AcpConfigOption } from "./acpProtocol";
import type { AcpAgentRuntime } from "./acpAgentRuntime";
import { acpConfigOptionValues, findAcpModeOption, isAcpBypassModeValue, isAcpModeOption, isRememberedAcpConfigOption, planAcpConfigReplay, resolveAcpModeChannel } from "./acpToolConfig";
import { acpPermissionDelivery, findAcpModeValueForLevel, identifyAcpModeLevel, resolveAcpPermissionAgent, resolveAcpToolPermissionLevel, type AcpPermissionAgentId, type AcpPermissionLevel } from "../../shared/acpPermissionLevels";

export type AcpConfigOptionsHost = {
	/** 取 runtime（缺失时抛 "No ACP runtime: <id>"，与 manager 的公共契约一致）。 */
	requireRuntime(agentId: string): AcpAgentRuntime;
	/** runtime 归属校验：stop/重建/重连后的迟到配置写入不得作用于新 runtime。 */
	ownsRuntime(runtime: AcpAgentRuntime): boolean;
	onConfigOptionsChanged?: (tab: AgentTab, options: AcpConfigOption[]) => void;
	rememberConfigOption?: (toolId: string, optionId: string, value: string | boolean) => void;
	/** 会话级安全策略/模式记忆回调（落盘到 SessionCatalogEntry.acpMode；缺省不持久化）。 */
	rememberSessionMode?: (deckSessionId: string, mode: string) => void;
	getToolConfigDefaults?: (toolId: string) => Record<string, string | boolean> | undefined;
	logger?: { info(channel: string, message: string, meta?: Record<string, unknown>): void; warn(channel: string, message: string, meta?: Record<string, unknown>): void };
};

export class AcpConfigOptions {
	constructor(private readonly host: AcpConfigOptionsHost) {}

	/** 下发配置选择并返回 agent 回传的完整 configOptions(规范:响应必带整表)。 */
	async applyConfigOption(agentId: string, optionId: string, value: string | boolean): Promise<AcpConfigOption[]> {
		const runtime = this.host.requireRuntime(agentId);
		const declaredOption = (runtime.configOptions ?? []).find((candidate) => candidate.id === optionId);
		const modeOption = isAcpModeOption(declaredOption ?? { id: optionId });
		// modes-only 会话（Gemini CLI 这类）：档位只经 session/set_mode 下发。
		// 两种都给的 agent（Kimi/MiMo）走 resolveAcpModeChannel 的 config_option 臂，不进这里。
		if (modeOption && resolveAcpModeChannel(runtime.configOptions, runtime.sessionModes)?.transport === "set_mode") {
			if (typeof value !== "string" || !value.trim()) throw new Error("session/set_mode requires a string modeId");
			await this.enqueueSetMode(runtime, value);
			const applied = runtime.sessionModes?.currentModeId || value;
			this.markPermissionLevel(runtime, applied);
			this.host.rememberConfigOption?.(runtime.tool.id, "mode", applied);
			this.rememberSessionMode(runtime, applied);
			return runtime.configOptions ?? [];
		}
		const options = await this.enqueueConfigOption(agentId, optionId, value, true);
		// 用户手动换档也算一次「事实」更新：换成别的档位后就不再是工具级配置档了。
		if (modeOption && typeof value === "string") {
			const applied = options.find((candidate) => candidate.id === optionId)?.currentValue;
			this.markPermissionLevel(runtime, typeof applied === "string" ? applied : value);
		}
		return options;
	}

	/**
	 * 记「本次会话是否真的处在工具级权限档上」——审批兜底（AcpSessionPolicy）的唯一判据。
	 *
	 * 不能按「agent 枚举里有没有这个值」判：Qoder 的 bypass_permissions 就在枚举里，运行期
	 * set_config_option 一律 -32603，按枚举判会当成已放行，用户继续每条点确认且没有提示。
	 */
	private markPermissionLevel(runtime: AcpAgentRuntime, appliedValue: string): void {
		const level = resolveAcpToolPermissionLevel(runtime.tool);
		runtime.permissionLevelReached = level ? identifyAcpModeLevel(resolveAcpPermissionAgent(runtime.tool), appliedValue) === level : undefined;
	}

	/**
	 * 现档位落 runtime（`session/set_mode` 响应与 `current_mode_update` 通知的共用写点）。
	 *
	 * 两条状态（标准 modes 与 mode configOption）不互相推导，只由**最新事件**覆盖：
	 * - `sessionModes.currentModeId` 永远跟着事件走（agent 没给 modes 但给了 mode configOption
	 *   时惰性建一条空枚举——空枚举不会让 resolveAcpModeChannel 改选通道，见 acpSessionModesAsOption）；
	 * - agent 同时给了 mode configOption 时把同一值镜像进它的 currentValue：configOption 是 UI
	 *   唯一数据源，不镜像界面就会一直停在旧档；但只镜像该枚举里存在的值，否则 select 会显示
	 *   一个选不中的值。两边冲突时后到的赢，没有优先级、也不回写。
	 */
	applyCurrentMode(runtime: AcpAgentRuntime, modeId: string | undefined): void {
		if (typeof modeId !== "string" || !modeId.trim()) return;
		const options = runtime.configOptions;
		const mode = findAcpModeOption(options);
		// 既没标准 modes 也没 mode configOption：这条事件与本会话无关，不凭空造状态。
		if (!runtime.sessionModes && !mode) return;
		runtime.sessionModes = { availableModes: runtime.sessionModes?.availableModes ?? [], currentModeId: modeId };
		if (!options || !mode || mode.currentValue === modeId) return;
		if (!acpConfigOptionValues(mode).includes(modeId)) return;
		const next = options.map((option) => (option === mode ? { ...option, currentValue: modeId } : option));
		runtime.configOptions = next;
		// 与 config_option_update 同口径：catalog 重载中只落状态，不往渲染层推半截表。
		if (!runtime.reloading) this.host.onConfigOptionsChanged?.(runtime.tab, next);
	}

	/** session/set_mode 与配置写入共享同一条串行链：交错下发会把档位写成更早的值。 */
	private enqueueSetMode(runtime: AcpAgentRuntime, modeId: string): Promise<void> {
		const previous = (runtime.configChain ?? Promise.resolve()).catch(() => undefined);
		const operation = previous.then(() => this.performSetModeRequest(runtime, modeId));
		runtime.configChain = operation.then(
			() => undefined,
			() => undefined,
		);
		return operation;
	}

	/**
	 * 真正发出 session/set_mode（规范参数只有 sessionId + modeId，规范响应体为空）。
	 * 档位变更的正规通知是 current_mode_update；响应里若带了 currentModeId（非规范，宽容读）
	 * 就一并喂给 applyCurrentMode，后到者覆盖。
	 */
	private async performSetModeRequest(runtime: AcpAgentRuntime, modeId: string): Promise<void> {
		if (!this.host.ownsRuntime(runtime)) throw new Error("ACP agent is not running");
		const conn = runtime.conn;
		if (!conn || conn.isClosed()) throw new Error("ACP agent is not running");
		const result = (await conn.request("session/set_mode", { sessionId: runtime.acpSessionId, modeId }, 15_000)) as { currentModeId?: unknown } | null;
		this.applyCurrentMode(runtime, typeof result?.currentModeId === "string" && result.currentModeId.trim() ? result.currentModeId : modeId);
	}

	/**
	 * 配置写入入队:串行化同一 runtime 的配置写入(乱序响应下迟到的旧整表会回退
	 * runtime.configOptions 并推过期通知;排队后通知顺序=请求顺序)。
	 * remember=false 用于新建会话重放,避免把记忆值再写回设置。
	 */
	private enqueueConfigOption(agentId: string, optionId: string, value: string | boolean, remember: boolean): Promise<AcpConfigOption[]> {
		const runtime = this.host.requireRuntime(agentId);
		const previous = (runtime.configChain ?? Promise.resolve()).catch(() => undefined);
		const operation = previous.then(() => this.performConfigOptionRequest(runtime, optionId, value, remember));
		runtime.configChain = operation.then(
			() => undefined,
			() => undefined,
		);
		return operation;
	}

	/** 真正发出 session/set_config_option;在串行链上迟到执行,需重新校验 runtime 归属与连接。 */
	private async performConfigOptionRequest(runtime: AcpAgentRuntime, optionId: string, value: string | boolean, remember: boolean): Promise<AcpConfigOption[]> {
		if (!this.host.ownsRuntime(runtime)) throw new Error("ACP agent is not running");
		const conn = runtime.conn;
		if (!conn || conn.isClosed()) throw new Error("ACP agent is not running");
		let result: { configOptions?: AcpConfigOption[] } | null;
		try {
			// boolean 项必须带上 agent 声明的 type：CodeBuddy 2.178.1 的 set_config_option
			// 对 {configId, value} 按 string 分支校验，boolean 值直接 -32602 Invalid params；
			// 带 type:"boolean" 才走 boolean 分支（issue #451）。select 项保持旧帧形状，
			// 部分实现（opencode 等）对多余字段更敏感，没必要多带。
			const declaredType = (runtime.configOptions ?? []).find((candidate) => candidate.id === optionId)?.type;
			const params = declaredType === "boolean" ? { sessionId: runtime.acpSessionId, configId: optionId, type: declaredType, value } : { sessionId: runtime.acpSessionId, configId: optionId, value };
			result = (await conn.request("session/set_config_option", params, 15_000)) as { configOptions?: AcpConfigOption[] } | null;
		} catch (error) {
			// 拒绝原因常只写在 error.data.details 里（如 Qoder 的 "unknown permission_mode: yolo"），
			// 而 IPC 只透传 message：不拼进去渲染层就只剩 "Internal error"，用户无从判断为什么没生效。
			const details = (error as { data?: { details?: unknown } } | null)?.data?.details;
			if (typeof details === "string" && details.trim() && !(error instanceof Error && error.message.includes(details))) {
				throw new Error(`${error instanceof Error ? error.message : String(error)}: ${details.trim()}`);
			}
			throw error;
		}
		if (!result || !Array.isArray(result.configOptions)) throw new Error("session/set_config_option returned no configOptions");
		runtime.configOptions = result.configOptions;
		this.host.onConfigOptionsChanged?.(runtime.tab, result.configOptions);
		if (remember) this.rememberAppliedConfigOption(runtime, optionId, value, result.configOptions);
		return result.configOptions;
	}

	/** 只记忆 agent 实际接受的值;模型类选项(用户口径)不落盘。 */
	private rememberAppliedConfigOption(runtime: AcpAgentRuntime, optionId: string, requested: string | boolean, options: AcpConfigOption[]): void {
		const option = options.find((candidate) => candidate.id === optionId);
		if (!option || !isRememberedAcpConfigOption(option)) return;
		const applied = option.currentValue ?? requested;
		if (typeof applied !== "string" && typeof applied !== "boolean") return;
		this.host.rememberConfigOption?.(runtime.tool.id, optionId, applied);
		if (isAcpModeOption(option) && typeof applied === "string") this.rememberSessionMode(runtime, applied);
	}

	/** 同步更新 runtime 与持久化目录上的会话级安全策略（重连/重启/历史恢复共用）。 */
	private rememberSessionMode(runtime: AcpAgentRuntime, mode: string): void {
		const clean = mode.trim();
		if (!clean) return;
		runtime.sessionMode = clean;
		if (runtime.tab.deckSessionId) this.host.rememberSessionMode?.(runtime.tab.deckSessionId, clean);
	}

	/**
	 * 工具级归一权限档：握手后按声明表把它的取值下发到当前会话。
	 *
	 * 只能用运行期下发：Claude 适配器不读启动参数（初始模式只取 settings.json 的
	 * permissions.defaultMode），Qoder 适配器直接拒绝 set_config_option（见 #444 同类问题）。
	 * 所以失败只记日志——某些 CLI 版本压根没有这一档，不该因此开不了会话。
	 * 启动参数已经定档（Qoder `--permission-mode`）时记忆重放会让路，见 pinnedModeOptionId。
	 *
	 * session/load 恢复的会话也必须下发：agent 不持久化权限模式，load 回来的是新进程的默认档
	 * （CodeBuddy/Claude 实测都是 auto），跳过这一步历史会话就从 full/bypass 掉回 auto。
	 * 已处于目标档时 currentValue 与目标值相等，自然不会重复下发。
	 *
	 * 下发通道按 resolveAcpModeChannel 选：agent 声明了 mode configOption 走 set_config_option，
	 * 只有标准 modes 的（Gemini CLI）走 session/set_mode——否则它的 yolo 永远发不出去。
	 */
	async applyToolPermissionDefault(runtime: AcpAgentRuntime): Promise<void> {
		const level = resolveAcpToolPermissionLevel(runtime.tool);
		// 未配置 = 跟随 agent（undefined），配置了就先当成「未到位」，成功路径再置 true。
		runtime.permissionLevelReached = undefined;
		if (!level) return;
		const agent = resolveAcpPermissionAgent(runtime.tool);
		const channel = resolveAcpModeChannel(runtime.configOptions, runtime.sessionModes);
		const target = channel ? findAcpModeValueForLevel(channel.option, level, agent) : undefined;
		// 会话已经在所选档上（agent 自己恢复、或启动参数已定档）：无需下发，事实成立。
		if (target !== undefined && channel && channel.option.currentValue === target) {
			runtime.permissionLevelReached = true;
			return;
		}
		// 拿不到该档取值，或该档只能靠启动参数/客户端放行：配置层不发请求
		// （`target` 缺失时更不得凭空发一个值）。
		if (target === undefined || !channel || acpPermissionDelivery(agent, level).kind !== "option") {
			runtime.permissionLevelReached = false;
			return;
		}
		try {
			if (channel.transport === "set_mode") await this.enqueueSetMode(runtime, target);
			else await this.enqueueConfigOption(runtime.tab.id, channel.option.id, target, false);
			runtime.permissionLevelReached = true;
		} catch (error) {
			// 记忆里不落这条：用户没主动选过，写进去会污染后续会话的默认值。
			// 也不阻断开会话——某些 CLI 版本没有这个档位，或附录只支持部分取值。
			runtime.permissionLevelReached = false;
			this.host.logger?.warn("acp", `[${runtime.tool.name}] permission level rejected: ${level}`, { error: error instanceof Error ? error.message : String(error) });
		}
	}

	/**
	 * 已定好的档位项 id（记忆重放必须让路）。
	 *
	 * 两种情况：启动参数已经定档（Qoder 只能靠 `--permission-mode`，运行期 set_config_option
	 * 回 -32603 unknown permission_mode: yolo），或本轮开机后我们已把配置档下发到位。若这里不拦，
	 * 重放记忆里的旧档位（如 auto）会把会话降回非所选档——新会话显示 Auto、重开（session/load
	 * 不重放）反而正常，正是这条链。
	 */
	private pinnedModeOptionId(runtime: AcpAgentRuntime): string | undefined {
		const level = resolveAcpToolPermissionLevel(runtime.tool);
		if (!level) return undefined;
		const agent = resolveAcpPermissionAgent(runtime.tool);
		const channel = resolveAcpModeChannel(runtime.configOptions, runtime.sessionModes);
		if (!channel) return undefined;
		const target = this.resolveLevelValue(channel, level, agent);
		return target !== undefined && channel.option.currentValue === target ? channel.option.id : undefined;
	}

	/** 当前会话里某一档的实际取值（声明表优先，其次语义识别）；频道不适用/无法识别时 undefined。 */
	private resolveLevelValue(channel: ReturnType<typeof resolveAcpModeChannel>, level: AcpPermissionLevel, agent: AcpPermissionAgentId): string | undefined {
		if (!channel) return undefined;
		return findAcpModeValueForLevel(channel.option, level, agent);
	}

	/**
	 * 握手后重放配置记忆（两层策略）：
	 * 1) 安全策略/模式（同时支持 set_config_option 与 session/set_mode）：
	 *    - 若工具级显式权限档已到位（pinnedModeId），让路不覆盖；
	 *    - 优先还原**本会话**记住的策略（runtime.sessionMode，恢复历史/重启/断线重连均生效）；
	 *    - 本会话无记录时回落**工具级**记住的策略：新建会话全量继承，历史会话保持保守（只补回 bypass 档，
	 *      避免用别的会话的记忆降级 agent 恢复出的模式或更强 bypass 档）。
	 * 2) 其余非模式选项（思考档等）：仅新建会话重放，session/load 交给 agent 自己恢复。
	 */
	async replayToolConfigDefaults(runtime: AcpAgentRuntime): Promise<void> {
		const defaults = this.host.getToolConfigDefaults?.(runtime.tool.id);
		// 工具级显式权限档优先：模式已到位时保住它，不让学来的记忆覆盖。
		const pinnedModeId = this.pinnedModeOptionId(runtime);
		const modeChannel = resolveAcpModeChannel(runtime.configOptions, runtime.sessionModes);
		const replayedModeId = modeChannel?.option.id;

		if (modeChannel && modeChannel.option.id !== pinnedModeId) {
			const targetMode = this.resolveReplayModeTarget(runtime, modeChannel.option, defaults);
			if (targetMode !== undefined && targetMode !== modeChannel.option.currentValue) {
				try {
					if (modeChannel.transport === "set_mode") {
						await this.enqueueSetMode(runtime, targetMode);
						const applied = runtime.sessionModes?.currentModeId || targetMode;
						if (!runtime.sessionMode) this.rememberSessionMode(runtime, applied);
					} else {
						const updated = await this.enqueueConfigOption(runtime.tab.id, modeChannel.option.id, targetMode, false);
						const applied = updated.find((candidate) => candidate.id === modeChannel.option.id)?.currentValue ?? targetMode;
						if (!runtime.sessionMode && typeof applied === "string") this.rememberSessionMode(runtime, applied);
					}
				} catch (error) {
					this.host.logger?.warn("acp", `[${runtime.tool.name}] remembered mode skipped: ${targetMode}`, {
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}
		}

		if (runtime.loadedSession) return;
		for (const item of planAcpConfigReplay(runtime.configOptions, defaults)) {
			if (item.id === pinnedModeId || item.id === replayedModeId) continue;
			try {
				await this.enqueueConfigOption(runtime.tab.id, item.id, item.value, false);
			} catch (error) {
				// 选项在当前 CLI 版本已移除/值被拒:跳过,不能让记忆阻断开会话。
				this.host.logger?.warn("acp", `[${runtime.tool.name}] remembered config skipped: ${item.id}`, {
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	/** 解析本次握手应重放的模式值：会话级记忆 > 工具级默认（历史无会话记录时仅补 bypass）。 */
	private resolveReplayModeTarget(runtime: AcpAgentRuntime, option: AcpConfigOption, defaults: Record<string, string | boolean> | undefined): string | undefined {
		const available = acpConfigOptionValues(option);
		const isAllowed = (value: string): boolean => available.length === 0 || available.includes(value);
		const sessionMode = runtime.sessionMode?.trim();
		if (sessionMode) return isAllowed(sessionMode) ? sessionMode : undefined;
		const toolDefault = defaults?.[option.id];
		if (typeof toolDefault !== "string" || !toolDefault.trim()) return undefined;
		const cleanDefault = toolDefault.trim();
		if (!isAllowed(cleanDefault)) return undefined;
		if (!runtime.loadedSession) return cleanDefault;
		if (!isAcpBypassModeValue(option.currentValue ?? false) && isAcpBypassModeValue(cleanDefault)) return cleanDefault;
		return undefined;
	}
}
