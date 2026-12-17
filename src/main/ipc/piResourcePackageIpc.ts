import { ipcMain } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { isValidPackageResourceRelativePath } from "../config/piResourceRules";
import type { PiResourceConfigService } from "../config/PiResourceConfigService";
import type { PiResourceKind } from "../../shared/types/piResources";

type ParsedScope = { kind: "global" } | { kind: "project"; projectId: string };

/**
 * 包内单项资源（如某个 skill）开关的 IPC 域。
 * 独立成模块以守住 systemIpc.ts 的体量基线；校验全部在入口完成，写入仍由
 * PiResourceConfigService 负责（全局 packages 条目 / 项目 autoload:false delta）。
 */
export function registerPiResourcePackageIpc(deps: { getService: () => PiResourceConfigService; parseScope: (value: unknown) => ParsedScope; refreshExtensionProjection?: () => Promise<void>; appLogger: { info: (scope: string, message: string, detail?: unknown) => void } }): void {
	ipcMain.handle(ipcChannels.piResourcesSetPackageResource, async (_event, input: unknown) => {
		if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Invalid package resource input.");
		const record = input as Record<string, unknown>;
		const parsed = deps.parseScope(record.scope);
		const source = typeof record.source === "string" ? record.source.trim() : "";
		const kind = record.kind;
		const relativePath = record.relativePath;
		const enabled = record.enabled;
		if (!source || source.length > 2048 || /[\u0000-\u001f\u007f]/.test(source)) throw new Error("Invalid package source.");
		if (kind !== "extensions" && kind !== "skills" && kind !== "prompts" && kind !== "themes") throw new Error("Invalid package resource kind.");
		if (!isValidPackageResourceRelativePath(relativePath)) throw new Error("Invalid package resource path.");
		if (typeof enabled !== "boolean") throw new Error("Invalid package resource toggle input.");
		const result = await deps.getService().setPackageResourceEnabled(
			{
				scope: parsed.kind === "global" ? { scope: "global" } : { scope: "project", projectId: parsed.projectId },
				source,
				kind: kind as PiResourceKind,
				relativePath: relativePath.trim(),
				enabled,
			},
			{ expectedRevision: typeof record.expectedRevision === "string" ? record.expectedRevision : undefined },
		);
		if (result.ok && parsed.kind === "global") await deps.refreshExtensionProjection?.();
		deps.appLogger.info("config", "pi package resource toggled", { scope: parsed.kind, source, kind, relativePath, enabled, ok: result.ok });
		return result;
	});
}
