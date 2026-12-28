/**
 * pi-deck-automation —— 自动任务工具扩展（docs/host-boundaries.md 例外十一）。
 *
 * 让普通本机 pi 会话里的 agent 在对话中直接替用户创建、查看、编辑、试跑或删除当前项目的自动任务，
 * 无需用户手工去设置页开启对外 MCP 服务。
 *
 * **协议**：
 * POST `<PIDECK_AUTOMATION_URL>`，请求头带 `x-pideck-automation-token`，
 * 请求体为 `{ op: "create" | "list" | "manage", ... }`，回 `{ ok: true, data }` 或 `{ ok: false, error }`。
 *
 * **硬约束**：
 * 1. env 缺失（纯终端跑 pi / 宿主端点未就绪 / 远端 SSH 会话）→ 不注册任何工具（fail-safe）。
 * 2. 启动读取后立刻存入进程内私有 symbol 并从 process.env 清除，避免 bash/powershell 子进程继承令牌绕过工具审计，同时兼容 /reload 重载。
 * 3. 调用方身份与所属项目完全由宿主按 token → agentId → SessionCatalog 绑定解析，本扩展不上报 projectId。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";

const DEFAULT_TIMEOUT_MS = 30_000;
const ENDPOINT_CACHE_KEY = Symbol.for("pideck.automation.endpoint");

type CachedEndpoint = { url: string; token: string };

const CreateTaskParams = Type.Object({
	name: Type.String({ description: "简洁的任务名称（≤60 字），例如「工作日 PR 风险巡检」「每日 Git 变更日报」" }),
	prompt: Type.String({
		description:
			"每次触发时交给后台新会话独立执行的完整指令。背景会话看不到当前对话上下文，必须把检查范围、步骤、判定标准和输出格式写自足；巡检类任务建议约定「若无异常直接输出『无发现』」。",
	}),
	schedule_type: StringEnum(["cron", "manual"], {
		description: "cron = 按五段本地时间 Cron 周期自动执行；manual = 仅手动触发",
	}),
	cron: Type.Optional(
		Type.String({
			description: "五段本地时间 Cron 表达式（schedule_type='cron' 时必填），格式：分 时 日 月 周，例如 '0 9 * * 1-5'（工作日 9:00）、'30 18 * * *'（每天 18:30）、'0 * * * *'（每小时）",
		}),
	),
	enabled: Type.Optional(Type.Boolean({ description: "创建后是否立即启用定时调度，默认 true" })),
	mode: Type.Optional(StringEnum(["normal", "plan", "goal"], { description: "执行工作模式：normal（默认直接执行）/ plan（只读分析出计划）/ goal（持续推进直到目标完成）" })),
	agent_id: Type.Optional(Type.String({ description: "可选：绑定 PiDeck 智能体市场里的智能体 ID（不传则使用默认助手）" })),
	quiet_when_clean: Type.Optional(Type.Boolean({ description: "无异常时是否自动静默（不弹系统通知、自动标为已读），巡检类任务建议设为 true" })),
	run_now: Type.Optional(Type.Boolean({ description: "创建成功后是否立刻触发一次试跑，默认 false（仅当用户明确要求立刻跑一次时传 true）" })),
	timeout_minutes: Type.Optional(Type.Number({ description: "可选：单次运行超时上限（分钟）。不传/0 = 不限制；仅在用户明确提出时才传" })),
	max_tokens: Type.Optional(Type.Number({ description: "可选：Token 上限。不传/0 = 不限制；仅在用户明确提出时才传" })),
	max_cost_usd: Type.Optional(Type.Number({ description: "可选：花费上限（USD）。不传/0 = 不限制；仅在用户明确提出时才传" })),
});

const ListTasksParams = Type.Object({});

const ManageTaskParams = Type.Object({
	action: StringEnum(["update", "run_now", "delete"], {
		description: "update = 修改已有任务；run_now = 立即试跑一次；delete = 删除任务（仅当用户明确要求删除时使用）",
	}),
	task_id: Type.String({ description: "目标任务 ID（先调用 list_automation_tasks 获取）" }),
	name: Type.Optional(Type.String({ description: "action='update' 时可选：新任务名" })),
	prompt: Type.Optional(Type.String({ description: "action='update' 时可选：新的独立执行指令" })),
	schedule_type: Type.Optional(StringEnum(["cron", "manual"], { description: "action='update' 时可选：切换调度类型" })),
	cron: Type.Optional(Type.String({ description: "action='update' 且 schedule_type='cron' 时的五段本地时间 Cron 表达式" })),
	enabled: Type.Optional(Type.Boolean({ description: "action='update' 时可选：启用或暂停任务" })),
	mode: Type.Optional(StringEnum(["normal", "plan", "goal"], { description: "action='update' 时可选：工作模式" })),
	agent_id: Type.Optional(Type.String({ description: "action='update' 时可选：绑定智能体 ID；传空字符串解除绑定" })),
	quiet_when_clean: Type.Optional(Type.Boolean({ description: "action='update' 时可选：无异常时是否自动静默" })),
	timeout_minutes: Type.Optional(Type.Number({ description: "action='update' 时可选：单次运行超时上限（分钟）；传 0 解除该上限" })),
	max_tokens: Type.Optional(Type.Number({ description: "action='update' 时可选：Token 上限；传 0 解除该上限" })),
	max_cost_usd: Type.Optional(Type.Number({ description: "action='update' 时可选：花费上限（USD）；传 0 解除该上限" })),
});

type EndpointResult = { ok: true; data: unknown } | { ok: false; error: string };

function textResult(value: unknown, isError = false) {
	return {
		content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
		details: { response: value },
		...(isError ? { isError: true } : {}),
	};
}

function readAndScrubEndpoint(): CachedEndpoint | null {
	const store = globalThis as Record<symbol, unknown>;
	const envUrl = process.env.PIDECK_AUTOMATION_URL?.trim();
	const envToken = process.env.PIDECK_AUTOMATION_TOKEN?.trim();
	if (envUrl && envToken) {
		const endpoint = { url: envUrl, token: envToken };
		store[ENDPOINT_CACHE_KEY] = endpoint;
		// 立即从 process.env 清除，避免后续 bash/powershell 子进程继承令牌绕过工具审计。
		delete process.env.PIDECK_AUTOMATION_URL;
		delete process.env.PIDECK_AUTOMATION_TOKEN;
		return endpoint;
	}
	const cached = store[ENDPOINT_CACHE_KEY] as Partial<CachedEndpoint> | undefined;
	if (cached?.url && cached?.token) return { url: cached.url, token: cached.token };
	return null;
}

export default function piDeckAutomation(pi: ExtensionAPI): void {
	const endpoint = readAndScrubEndpoint();
	if (!endpoint) return;
	const { url, token } = endpoint;

	async function call(frame: Record<string, unknown>, signal?: AbortSignal): Promise<EndpointResult> {
		if (signal?.aborted) return { ok: false, error: "aborted" };
		const controller = new AbortController();
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, DEFAULT_TIMEOUT_MS);
		const onAbort = () => controller.abort();
		signal?.addEventListener("abort", onAbort, { once: true });
		try {
			const response = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json", "x-pideck-automation-token": token },
				body: JSON.stringify(frame),
				signal: controller.signal,
			});
			const rawText = await response.text();
			let body: unknown;
			try {
				body = JSON.parse(rawText);
			} catch {
				return { ok: false, error: response.ok ? "invalid-response" : `http-${response.status}` };
			}
			return body && typeof body === "object" && "ok" in body ? (body as EndpointResult) : { ok: false, error: "invalid-response" };
		} catch {
			if (signal?.aborted) return { ok: false, error: "aborted" };
			if (timedOut) return { ok: false, error: "timeout" };
			return { ok: false, error: "pideck-unreachable" };
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		}
	}

	const asToolResult = (result: EndpointResult) => (result.ok ? textResult(result.data) : textResult({ error: result.error }, true));

	pi.registerTool({
		name: "create_automation_task",
		label: "Create Automation Task",
		description:
			"在当前 PiDeck 项目里创建一条后台自动任务（定时 Cron 或手动触发）。当用户希望定期自动巡检、生成日报、跑测试或把当前讨论好的流程设为定时任务时，直接调用本工具落盘创建。",
		promptSnippet: "Create a scheduled or manual background automation task in the current PiDeck project",
		promptGuidelines: [
			"当用户说「每天/每周/工作日帮我自动…」「把这个做成定时任务」「建一个自动任务」时，直接用 create_automation_task 落盘创建，不要只把 Cron 贴在回复里让用户自己手填。",
			"每次自动任务触发都会开启一个全新的后台会话，它看不到当前对话历史——因此 prompt 必须改写成完全自足、带清晰检查步骤与输出约定的独立指令。",
			"巡检/告警类任务建议把 quiet_when_clean 设为 true，并在 prompt 里约定「若无异常或无需处理，首行仅回复『无发现』」。",
			"创建任务默认不限制超时/Token/花费上限；只有用户明确提出时才传 timeout_minutes / max_tokens / max_cost_usd。",
			"若用户没有明确说明执行频率，可以选最合理的默认值（如工作日 09:00）或在需求明显模糊时简短确认后再建；创建成功后清晰汇报任务名称、人话周期与下次执行时间。",
		],
		parameters: CreateTaskParams,
		async execute(_toolCallId, params, signal) {
			const record = params as Record<string, unknown>;
			return asToolResult(await call({ op: "create", ...record }, signal));
		},
	});

	pi.registerTool({
		name: "list_automation_tasks",
		label: "List Automation Tasks",
		description: "列出当前 PiDeck 项目里的所有自动任务（含 ID、名称、Cron 周期、启停状态、下次执行时间与最近一次运行摘要）。修改/删除/查重前先调用它。",
		promptSnippet: "List automation tasks configured for the current PiDeck project",
		parameters: ListTasksParams,
		async execute(_toolCallId, _params, signal) {
			return asToolResult(await call({ op: "list" }, signal));
		},
	});

	pi.registerTool({
		name: "manage_automation_task",
		label: "Manage Automation Task",
		description: "修改当前项目的已有自动任务（改周期/指令/启停）、立即触发一次试跑（run_now），或删除任务（delete）。",
		promptSnippet: "Update, run now, or delete an existing automation task in the current project",
		promptGuidelines: [
			"修改或删除前先调 list_automation_tasks 拿到准确的 task_id。",
			"delete 仅在用户明确要求删除任务时使用；run_now 会真实启动后台会话并消耗模型额度。",
		],
		parameters: ManageTaskParams,
		async execute(_toolCallId, params, signal) {
			const record = params as Record<string, unknown>;
			return asToolResult(await call({ op: "manage", ...record }, signal));
		},
	});
}
