import type { AcpConfigOption } from "../acp/acpProtocol";

export function isCodexRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function codexRecord(value: unknown): Record<string, unknown> {
	return isCodexRecord(value) ? value : {};
}
export function codexArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}
export function codexString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

type CodexModel = { model: string; name: string; efforts: string[]; defaultEffort?: string; isDefault: boolean };
type PermissionMode = "read-only" | "ask" | "bypass";
const permissionModes: readonly PermissionMode[] = ["read-only", "ask", "bypass"];

/** Runtime-owned choices only. No SDK dependency, hard-coded model catalogue or writes to CODEX_HOME. */
export class CodexAppServerConfig {
	private models: CodexModel[] = [];
	private model?: string;
	private effort?: string;
	private mode?: PermissionMode;
	private changedModel = false;
	private changedEffort = false;
	private changedMode = false;
	private cwd = "";

	addModels(value: unknown): void {
		for (const candidate of codexArray(value)) {
			const entry = codexRecord(candidate);
			const model = codexString(entry.model);
			if (!model || this.models.some((known) => known.model === model)) continue;
			this.models.push({
				model,
				name: codexString(entry.displayName) ?? model,
				efforts: codexArray(entry.supportedReasoningEfforts).flatMap((raw) => {
					const value = codexString(codexRecord(raw).reasoningEffort);
					return value ? [value] : [];
				}),
				defaultEffort: codexString(entry.defaultReasoningEffort),
				isDefault: entry.isDefault === true,
			});
		}
	}

	setSession(value: Record<string, unknown>, cwd: string): void {
		this.cwd = cwd;
		this.model = codexString(value.model) ?? this.models.find((model) => model.isDefault)?.model;
		this.effort = codexString(value.reasoningEffort) ?? this.selectedModel()?.defaultEffort;
		const sandbox = codexRecord(value.sandbox).type;
		this.mode = sandbox === "dangerFullAccess" && value.approvalPolicy === "never" ? "bypass" : sandbox === "readOnly" ? "read-only" : sandbox === "workspaceWrite" && value.approvalPolicy === "on-request" ? "ask" : undefined;
	}

	private selectedModel(): CodexModel | undefined {
		return this.models.find((model) => model.model === this.model);
	}

	options(): AcpConfigOption[] {
		const options: AcpConfigOption[] = [];
		if (this.models.length) options.push({ id: "model", name: "Model", category: "model", type: "select", currentValue: this.model, options: this.models.map((entry) => ({ value: entry.model, name: entry.name })) });
		const efforts = this.selectedModel()?.efforts ?? [];
		if (efforts.length) options.push({ id: "reasoning", name: "Reasoning effort", category: "thought_level", type: "select", currentValue: this.effort, options: efforts.map((effort) => ({ value: effort, name: effort })) });
		options.push({ id: "mode", name: "Permissions", category: "mode", type: "select", currentValue: this.mode, options: permissionModes.map((mode) => ({ value: mode, name: mode })) });
		return options;
	}

	set(id: unknown, value: unknown): { configOptions: AcpConfigOption[] } {
		if (typeof value !== "string") throw new Error("Codex config value must be a string");
		if (id === "model") {
			const model = this.models.find((entry) => entry.model === value);
			if (!model) throw new Error(`Unknown Codex model: ${value}`);
			this.model = value;
			this.changedModel = true;
			if (!this.effort || !model.efforts.includes(this.effort)) {
				this.effort = model.defaultEffort;
				this.changedEffort = true;
			}
		} else if (id === "reasoning") {
			if (!this.selectedModel()?.efforts.includes(value)) throw new Error(`Unsupported Codex reasoning effort: ${value}`);
			this.effort = value;
			this.changedEffort = true;
		} else if (id === "mode") {
			const mode = permissionModes.find((mode) => mode === value);
			if (!mode) throw new Error(`Unsupported Codex permission mode: ${value}`);
			this.mode = mode;
			this.changedMode = true;
		} else throw new Error(`Unsupported Codex config option: ${String(id)}`);
		return { configOptions: this.options() };
	}

	/** Absent overrides preserve the CLI's own model, approval and sandbox defaults. */
	turnOverrides(): Record<string, unknown> {
		const overrides: Record<string, unknown> = {};
		if (this.changedModel && this.model) overrides.model = this.model;
		if (this.changedEffort && this.effort) overrides.effort = this.effort;
		if (this.changedMode) {
			overrides.approvalPolicy = this.mode === "bypass" ? "never" : "on-request";
			overrides.sandboxPolicy = this.mode === "bypass" ? { type: "dangerFullAccess" } : this.mode === "read-only" ? { type: "readOnly", networkAccess: false } : { type: "workspaceWrite", writableRoots: [this.cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
		}
		return overrides;
	}
}
