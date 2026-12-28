/**
 * 一次补全侧车（pi-enhance-host）实例的公共装配：提示词增强 / 智能体调用 / 输入预测 /
 * 记忆学习 / 技能沉淀各自保留独立的 EnhancePromptService 单飞道（互不打断、各自 cancel、
 * 各自 systemPrompt），底层通过同一个 EnhanceHostPool 按启动指纹共享 1 个常驻进程。
 * resolveLaunch 现求值：用户改自定义 pi 路径或代理设置后下次调用即生效，无需重启。
 *
 * 从 index.ts 外移：巨文件只留工厂调用；deps 用 getter 读取，避免装配时提前抓取值。
 */
import { app } from "electron";
import type { AppLogger } from "../logging/AppLogger";
import { resolvePiAuthHostLaunch } from "../pi/auth/piAuthHostLaunch";
import { EnhanceHostPool } from "../pi/enhance/EnhanceHostPool";
import { EnhancePromptService, PI_ENHANCE_HOST_FILENAME } from "../pi/enhance/EnhancePromptService";
import type { PiLocator } from "../pi/PiLocator";
import type { SettingsStore } from "../settings/SettingsStore";

export type CompletionHelperNamespace = "enhance" | "agent-invoke" | "suggest" | "agent-memory" | "skill-sediment" | "automation-draft";

export type CompletionHelperServiceFactory = ((namespace: CompletionHelperNamespace) => EnhancePromptService) & {
	/** 仅返回当前已就绪且无活动 run 的共享侧车 PID，供 Windows 空闲工作集回收调用。 */
	getIdlePids: () => number[];
	/** 退出兜底：立即关闭共享池中的所有常驻/排空进程。 */
	disposePool: () => void;
};

export function createCompletionHelperServiceFactory(deps: { getAppLogger: () => AppLogger | undefined; getSettingsStore: () => SettingsStore; getPiLocator: () => PiLocator }): CompletionHelperServiceFactory {
	const pool = new EnhanceHostPool({
		idleExitMs: 0,
		logger: {
			debug: (message) => void deps.getAppLogger()?.debug("enhance-pool", message),
			info: (message) => void deps.getAppLogger()?.info("enhance-pool", message),
			warn: (message) => void deps.getAppLogger()?.warn("enhance-pool", message),
			error: (message) => void deps.getAppLogger()?.error("enhance-pool", message),
		},
	});
	const create = ((namespace: CompletionHelperNamespace) => {
		const log = (level: "debug" | "info" | "warn" | "error", message: string) => void deps.getAppLogger()?.[level](namespace, message);
		return new EnhancePromptService({
			pool,
			// 侧车 env 在 spawn 时固定，把本次要用的模型交给启动参数解析，按与 pi 会话同一套名单
			// 语义决定要不要走代理；换模型或改代理设置后指纹变化，池子会把旧忙进程排空后切换。
			resolveLaunch: (run) => {
				const settings = deps.getSettingsStore().get();
				return resolvePiAuthHostLaunch({
					settings,
					proxyModel: run,
					locator: deps.getPiLocator(),
					userDataPath: app.getPath("userData"),
					appPath: app.getAppPath(),
					resourcesPath: process.resourcesPath,
					isPackaged: app.isPackaged,
					helperFilename: PI_ENHANCE_HOST_FILENAME,
				});
			},
			// 只有「输入框增强」消费用户自定义模板；其余命名空间自带主进程角色设定，
			// 由服务层的 systemPrompt 优先级保证不会被这里覆盖。
			...(namespace === "enhance" ? { resolveSystemPrompt: () => deps.getSettingsStore().get().enhanceSystemPrompt?.trim() || undefined } : {}),
			logger: {
				debug: (message) => log("debug", message),
				info: (message) => log("info", message),
				warn: (message) => log("warn", message),
				error: (message) => log("error", message),
			},
		});
	}) as CompletionHelperServiceFactory;
	create.getIdlePids = () => pool.getIdlePids();
	create.disposePool = () => pool.dispose();
	return create;
}
