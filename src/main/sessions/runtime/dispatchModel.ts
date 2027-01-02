import type { SessionRuntimeModelSelection } from "../../../shared/types";
import type { SessionAgentGateway, SessionCatalogGateway } from "./sessionRuntimeGateways";
/**
 * fork 化重发/编辑前的模型核对（issue #370）：pi 的 /fork 按旧分支的 model_change 恢复模型，
 * 模型被删除或改名时它只在进程内部记录回落（RPC 不暴露 modelFallbackMessage），
 * applyPreferences 也只能提示「偏好失效」后继续。不核对就会「用户以为在 A 模型上重发，
 * 请求实际打到默认供应商的模型」。只对显式要求核对的重发生效（普通发送沿用 2026-09 的
 * 降级不阻断策略）；读不到运行态时放行，核对本身不能变成新的阻塞点。
 */
export async function runtimeModelMismatch(catalog: SessionCatalogGateway, agents: SessionAgentGateway, sessionId: string, agentId: string): Promise<{ expected: string; actual: string } | undefined> {
	const entry = catalog.get(sessionId);
	const expected = entry?.model;
	if (!entry || !expected?.provider || !expected.modelId) return undefined;
	// DSH/ACP 的模型由各自 host 管，catalog 里的 model 不代表运行时选择，只核对 pi。
	if (entry.backend === "dsh" || entry.backend === "acp") return undefined;
	let actual: SessionRuntimeModelSelection | undefined;
	try {
		actual = await agents.getRuntimeModelThinkingState?.(agentId);
	} catch {
		return undefined;
	}
	if (!actual?.provider || !actual.modelId) return undefined;
	if (actual.provider === expected.provider && actual.modelId === expected.modelId) return undefined;
	return { expected: `${expected.provider}/${expected.modelId}`, actual: `${actual.provider}/${actual.modelId}` };
}
