import { advanceAgentActivity } from "../../shared/agentActivity";
import type { AgentActivityPhase, AgentTab } from "../../shared/types";
import type { ModelTraceInput } from "../../shared/types/modelTrace";
import type { AppLogger } from "../logging/AppLogger";
import { buildModelTraceLogEntry } from "../logging/ModelTrace";
import type { RpcLogger } from "../logging/RpcLogger";
import { getModelTraceServer } from "./modelTrace/ModelTraceServer";
import type { RpcLiveLogTap } from "./rpcLiveLogTap";

type LinkedSessionsHost = {
	unregisterAgent(agentId: string): void;
};

export type AgentActivityRuntimeHost = {
	agents: ReadonlyMap<string, { tab: AgentTab }>;
	isAgentStreamSealed(agentId: string): boolean;
	emitState(): void;
	rpcLiveTap: RpcLiveLogTap;
	rpcLogger?: RpcLogger;
	appLogger?: AppLogger;
	getLinkedSessionsHost(): LinkedSessionsHost | undefined;
	getAutomationHost?: () => LinkedSessionsHost | undefined;
};

/** Agent lifecycle activity phases and its paired model-trace endpoint. */
export class AgentActivityRuntime {
	private readonly activityTraceByAgent = new Map<string, { traceId: string; ts: number }>();

	constructor(private readonly host: AgentActivityRuntimeHost) {}

	registerModelTraceSession(agentId: string): Record<string, string> | undefined {
		try {
			const server = getModelTraceServer();
			if (!server.ready) return undefined;
			const { url, token } = server.registerAgent(agentId, (trace) => this.handleModelTrace(agentId, trace));
			return { PIDECK_MODEL_TRACE_URL: url, PIDECK_MODEL_TRACE_TOKEN: token };
		} catch (error) {
			void this.host.appLogger?.warn("agent", "Model trace session registration failed; tracing stays idle", {
				agentId,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	handleModelTrace(agentId: string, trace: ModelTraceInput): void {
		try {
			const runtime = this.host.agents.get(agentId);
			const activity = runtime?.tab.activity;
			// Trace arrives over async HTTP and can lag stdio deltas; only advance the current wait.
			if (runtime?.tab.status === "running" && activity && !this.host.isAgentStreamSealed(agentId) && trace.ts >= activity.phaseStartedAt) {
				if (trace.kind === "request" && (activity.phase === "processing_request" || activity.phase === "waiting_response")) {
					const currentTrace = this.activityTraceByAgent.get(agentId);
					if (!currentTrace || trace.ts >= currentTrace.ts) {
						this.activityTraceByAgent.set(agentId, { traceId: trace.traceId, ts: trace.ts });
						this.advanceActivity(agentId, "waiting_response");
					}
				} else if (trace.kind === "response" && trace.status >= 200 && trace.status < 300 && activity.phase === "waiting_response" && this.activityTraceByAgent.get(agentId)?.traceId === trace.traceId) {
					this.advanceActivity(agentId, "waiting_output");
				}
			}
			if (!this.host.rpcLiveTap.isLogging(agentId)) return;
			const entry = buildModelTraceLogEntry(agentId, trace);
			// Persist request bodies separately; response summaries stay compact in the RPC log.
			if (trace.kind === "request") {
				void this.host.rpcLogger?.writeModelTrace(agentId, trace).catch((error) => {
					void this.host.appLogger?.warn("agent", "Model trace write failed", {
						agentId,
						traceId: trace.traceId,
						error: error instanceof Error ? error.message : String(error),
					});
				});
			}
			this.host.rpcLiveTap.enqueue(this.host.rpcLogger?.push(entry) ?? entry);
		} catch (error) {
			// Logging faults must never affect the running session.
			void this.host.appLogger?.warn("agent", "model-trace handler failed", {
				agentId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	unregisterModelTraceSession(agentId: string): void {
		try {
			getModelTraceServer().unregisterAgent(agentId);
		} catch {
			// Endpoint shutdown also releases the token.
		}
		try {
			this.host.getLinkedSessionsHost()?.unregisterAgent(agentId);
		} catch {
			// Linked-session cleanup is best-effort, as before.
		}
		try {
			this.host.getAutomationHost?.()?.unregisterAgent(agentId);
		} catch {
			// Automation endpoint cleanup is best-effort.
		}
	}

	startProcess(agentId: string): void {
		const runtime = this.host.agents.get(agentId);
		if (!runtime) return;
		const currentPhase = runtime.tab.activity?.phase;
		const preserveActivation = currentPhase === "activating" || currentPhase === "starting_process" || currentPhase === "initializing";
		runtime.tab.activity = advanceAgentActivity(preserveActivation ? runtime.tab.activity : undefined, "starting_process", Date.now(), !preserveActivation);
		this.host.emitState();
	}

	advanceActivity(agentId: string, phase: AgentActivityPhase, startNewCycle = false): void {
		const runtime = this.host.agents.get(agentId);
		if (!runtime || (runtime.tab.status !== "starting" && runtime.tab.status !== "running")) return;
		// Startup/reattach may outlive a sealed stream; other phases must not revive it.
		const isStartup = phase === "activating" || phase === "starting_process" || phase === "initializing";
		if (!isStartup && !startNewCycle && this.host.isAgentStreamSealed(agentId)) return;
		if (startNewCycle || phase === "processing_request" || phase === "retrying") this.activityTraceByAgent.delete(agentId);
		const next = advanceAgentActivity(runtime.tab.activity, phase, Date.now(), startNewCycle);
		if (next === runtime.tab.activity) return;
		runtime.tab.activity = next;
		this.host.emitState();
	}

	clearActivity(agentId: string): void {
		this.activityTraceByAgent.delete(agentId);
		const runtime = this.host.agents.get(agentId);
		if (!runtime?.tab.activity) return;
		runtime.tab.activity = undefined;
		this.host.emitState();
	}

	clearNonActiveActivities(): void {
		for (const runtime of this.host.agents.values()) {
			if (runtime.tab.status !== "starting" && runtime.tab.status !== "running") {
				runtime.tab.activity = undefined;
				this.activityTraceByAgent.delete(runtime.tab.id);
			}
		}
	}
}
