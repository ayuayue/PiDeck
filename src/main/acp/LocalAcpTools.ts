import { availableAcpTools, findAcpTool, LOCAL_ACP_PRESETS } from "../../shared/acpToolPresets";
import type { AcpToolConfig } from "../../shared/types/acp";
import type { PiLocator } from "../pi/PiLocator";
import { ensureWindowsPathFresh } from "../process/windowsPathRefresh";
import { findLocalAcpCommands } from "./findLocalAcpCommands";

type LocalToolDeps = {
	isEnabled(): boolean;
	getTools(): AcpToolConfig[];
	piLocator: Pick<PiLocator, "warmLoginShellPath" | "getSearchDirs">;
	logger?: { warn(channel: string, message: string): void };
};

export class LocalAcpTools {
	private local: AcpToolConfig[] = [];
	private pending?: Promise<AcpToolConfig[]>;

	constructor(private readonly deps: LocalToolDeps) {}

	available() {
		return this.deps.isEnabled() ? availableAcpTools(this.deps.getTools(), this.local) : [];
	}

	refresh(): Promise<AcpToolConfig[]> {
		if (!this.deps.isEnabled()) return Promise.resolve([]);
		this.pending ??= this.scan()
			.catch(() => {
				this.deps.logger?.warn("acp", "Local tool discovery failed");
				return this.local;
			})
			.finally(() => {
				this.pending = undefined;
			});
		return this.pending;
	}

	private async scan() {
		const { piLocator } = this.deps;
		await Promise.all([ensureWindowsPathFresh(), piLocator.warmLoginShellPath()]);
		if (!this.deps.isEnabled()) return [];
		const found = await findLocalAcpCommands(
			piLocator.getSearchDirs(),
			LOCAL_ACP_PRESETS.map((preset) => preset.command),
		);
		if (!this.deps.isEnabled()) return [];
		this.local = LOCAL_ACP_PRESETS.flatMap(({ id, name, command, args, protocol }) => {
			const path = found.get(command);
			return path ? [{ id, name, command: path, args, protocol, enabled: true }] : [];
		});
		return this.local;
	}

	async resolve(id: string): Promise<AcpToolConfig | undefined> {
		if (!this.deps.isEnabled()) return;
		if (LOCAL_ACP_PRESETS.some((preset) => preset.id === id) && !this.local.some((tool) => tool.id === id)) await this.refresh();
		const tool = findAcpTool(this.available(), id);
		return tool && tool.id !== id ? { ...tool, id } : tool;
	}
}
