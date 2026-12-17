/**
 * 手机端启动默认与 ACP 会话配置。从 webApi 拆出，避免超长数据层继续涨行。
 */
import type { AcpSessionConfigOption } from "../../../shared/types/acp";
import type { AgentBackend, ResolvedLaunchDefaults } from "../../../shared/types";
import { apiFetch } from "./webApi";

/** 与桌面新建会话同源的启动默认。失败返回空对象，输入框保持可手选。 */
export async function fetchLaunchDefaults(backend?: AgentBackend): Promise<ResolvedLaunchDefaults> {
	const params = new URLSearchParams();
	if (backend) params.set("backend", backend);
	const query = params.toString();
	const res = await apiFetch(`/api/launch-defaults${query ? `?${query}` : ""}`);
	if (!res.ok) return {};
	const body = (await res.json()) as { defaults?: ResolvedLaunchDefaults };
	return body.defaults ?? {};
}

/** ACP 会话的模型/思考/模式。运行时还没握手时返回空数组，调用方继续轮询。 */
export async function fetchAcpSessionConfig(sessionId: string): Promise<AcpSessionConfigOption[]> {
	const res = await apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/acp-config`);
	if (res.status === 409 || res.status === 503) return [];
	if (!res.ok) throw new Error(`acp config ${res.status}`);
	const body = (await res.json()) as { options?: AcpSessionConfigOption[] };
	return body.options ?? [];
}

export async function setAcpSessionConfig(sessionId: string, optionId: string, value: string | boolean): Promise<AcpSessionConfigOption[]> {
	const res = await apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/acp-config`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ optionId, value }),
	});
	if (!res.ok) throw new Error(`acp config ${res.status}`);
	const body = (await res.json()) as { options?: AcpSessionConfigOption[] };
	return body.options ?? [];
}
