import { setTimeout } from "node:timers";
import { SUPPORTED_EXTERNAL_EDITORS, type ExternalEditor, type ExternalEditorSettings } from "../../shared/types";
import type { AppLogger } from "../logging/AppLogger";
import { ensureWindowsPathFresh } from "../process/windowsPathRefresh";
import type { SettingsStore } from "../settings/SettingsStore";
import { detectExternalEditors, mergeDetectedExternalEditors } from "./EditorDetector";

/**
 * 启动后后台异步探测外部编辑器的时间表（毫秒）。
 * 首轮立即跑且不阻塞界面；Windows 上注册表 PATH 可能刚被安装器改动、应用启动期
 * PATH 快照滞后，后续两轮错峰重刷 PATH 再探测，新装/新加入 PATH 的编辑器会被并入设置并落盘。
 */
export const EXTERNAL_EDITOR_AUTO_DETECT_DELAYS_MS: readonly number[] = [0, 6_000, 20_000];

export type ExternalEditorAutoDetectDeps = {
	settingsStore: Pick<SettingsStore, "update">;
	appLogger?: Pick<AppLogger, "info" | "warn">;
	/** 测试注入：默认 detectExternalEditors。 */
	detect?: () => Promise<ExternalEditor[]>;
	/** 测试注入：默认 ensureWindowsPathFresh（win32 刷注册表 PATH 差集，best effort）。 */
	refreshWindowsPath?: () => Promise<unknown>;
	delaysMs?: readonly number[];
	/** 测试注入：默认 unref 的 setTimeout，不拖住应用退出。 */
	wait?: (ms: number) => Promise<void>;
};

const waitMs = (ms: number) =>
	new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, ms);
		timer.unref?.();
	});

function settingsChanged(current: ExternalEditorSettings | undefined, next: ExternalEditorSettings): boolean {
	for (const { id } of SUPPORTED_EXTERNAL_EDITORS) {
		const before = current?.[id];
		const after = next[id];
		if (!before || !after) return true;
		if (before.enabled !== after.enabled || before.command !== after.command || before.detectedFrom !== after.detectedFrom || before.updatedAt !== after.updatedAt) return true;
	}
	return false;
}

/**
 * 后台多轮检测已安装的外部编辑器；发现新路径/变更才写设置（可重入：同一结果重复跑不再落盘）。
 * 单轮失败只记日志，不影响后续轮次；合并规则见 mergeDetectedExternalEditors
 * （保留手动路径与用户显式禁用状态）。
 */
export async function runExternalEditorAutoDetection(deps: ExternalEditorAutoDetectDeps): Promise<void> {
	const detect = deps.detect ?? detectExternalEditors;
	const refreshWindowsPath = deps.refreshWindowsPath ?? (() => ensureWindowsPathFresh());
	const delays = deps.delaysMs ?? EXTERNAL_EDITOR_AUTO_DETECT_DELAYS_MS;
	const wait = deps.wait ?? waitMs;
	for (const [index, delay] of delays.entries()) {
		const pass = index + 1;
		if (delay > 0) await wait(delay);
		try {
			await refreshWindowsPath().catch(() => undefined);
			const detected = await detect();
			if (detected.length === 0) continue;
			let changed = false;
			// 用回调把合并放进 SettingsStore 串行提交里，避免与用户同时保存设置互相覆盖。
			await deps.settingsStore.update((settings) => {
				const current = settings.externalEditors;
				const merged = mergeDetectedExternalEditors(current, detected);
				if (!settingsChanged(current, merged)) return undefined;
				changed = true;
				return { externalEditors: merged };
			});
			if (changed) deps.appLogger?.info("editor", "External editors auto-detected", { count: detected.length, pass });
		} catch (error) {
			deps.appLogger?.warn("editor", "External editor auto-detection pass failed", { pass, error: error instanceof Error ? error.message : String(error) });
		}
	}
}
