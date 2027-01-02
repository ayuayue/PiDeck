import type { AgentTab } from "../../../shared/types";
import type { SessionAgentGateway, SessionCatalogGateway } from "./sessionRuntimeGateways";

type ActivationHost = {
	agents: SessionAgentGateway;
	generation: () => number;
	agent: () => string | undefined;
	session: (id: string) => string | undefined;
	reserved: (id: string) => boolean;
	cancelled: () => boolean;
};

// An activation can be overtaken by a catalog scan. Record the actual first
// binding event; observing a generation number after create cannot identify it.
export class RuntimeActivation {
	private static readonly checks = new WeakMap<AgentTab, () => void>();
	static checkReady(snapshot: AgentTab) {
		const check = this.checks.get(snapshot);
		if (!check) throw new Error("Missing activation target");
		check();
	}
	private binding?: { id: string; generation: number; instance: object | undefined };
	private instance?: object;
	private readonly initial: number;
	constructor(
		private readonly sessionId: string,
		private readonly host: ActivationHost,
	) {
		this.initial = host.generation();
	}
	private identity(tab: AgentTab) {
		return this.host.agents.runtimeIdentity ? this.host.agents.runtimeIdentity(tab) : tab;
	}
	observe(tab: AgentTab, generation: number) {
		this.binding ??= { id: tab.id, generation, instance: this.identity(tab) };
	}
	capture(tab: AgentTab) {
		this.instance ??= this.identity(tab);
	}
	owns(tab: AgentTab, current = this.host.agents.list().find((t) => t.id === tab.id)) {
		if (!current || !this.instance || this.instance !== this.identity(current) || this.host.reserved(tab.id)) return false;
		const agent = this.host.agent(),
			session = this.host.session(tab.id);
		if (this.binding) return this.binding.id === tab.id && this.binding.instance === this.instance && this.binding.generation === this.host.generation() && agent === tab.id && session === this.sessionId;
		return !agent && (!session || session === this.sessionId) && this.initial === this.host.generation();
	}
	check(tab: AgentTab) {
		if (this.cancelled()) throw new Error(`Session activation cancelled: ${this.sessionId}`);
		const current = this.host.agents.list().find((t) => t.id === tab.id);
		if (!current || current.status === "closed" || current.status === "error" || current.status === "starting" || !this.owns(tab, current)) throw new Error("Session runtime binding changed during activation");
	}
	cancelled() {
		return this.host.cancelled();
	}
	async cleanup(tab: AgentTab, created: boolean, catalog: SessionCatalogGateway, busy: () => boolean) {
		if (!created || !this.owns(tab) || busy()) return;
		// An ACP/DSH handshake may already have allocated a remote session.
		// Preserve its locator on preference failure, never after context cancellation.
		if (!this.cancelled() && tab.sessionId && tab.status !== "error" && tab.status !== "closed") {
			const sessionId = this.sessionId;
			if (tab.backend === "dsh") await catalog.attachRuntime({ sessionId, dshSessionId: tab.sessionId, ...(tab.agentPreset ? { agentPreset: tab.agentPreset } : {}) }).catch(() => undefined);
			if (tab.backend === "acp") await catalog.attachRuntime({ sessionId, acpSessionId: tab.sessionId }).catch(() => undefined);
		}
		if (this.owns(tab) && !busy()) await this.host.agents.stop(tab.id).catch(() => undefined);
	}
	ready(tab: AgentTab) {
		this.check(tab);
		if (!this.binding) throw new Error("Session runtime was not bound");
		const snapshot = Object.freeze({ ...tab, runtimeGeneration: this.binding.generation });
		RuntimeActivation.checks.set(snapshot, () => this.check(tab));
		return snapshot;
	}
	get generation() {
		return this.binding?.generation;
	}
}
