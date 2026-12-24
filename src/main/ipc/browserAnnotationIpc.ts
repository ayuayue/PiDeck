import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import type { BrowserAgentService } from "../browser/BrowserAgentService";
import { ipcChannels } from "../../shared/ipc";
import type { BrowserAnnotationCaptureInput, BrowserAnnotationFailure, BrowserAnnotationInspectInput, BrowserAnnotationScrollInput, BrowserAnnotationSetPinsInput } from "../../shared/types/browserAnnotation";

export type BrowserAnnotationIpcDeps = {
	getWindow: () => BrowserWindow | null;
	getBrowserAgentService: () => BrowserAgentService | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function forbidden(): BrowserAnnotationFailure {
	return { ok: false, code: "forbidden", message: "未授权的批注调用" };
}

function unavailable(): BrowserAnnotationFailure {
	return { ok: false, code: "browser_not_open", message: "内置浏览器批注服务尚未就绪" };
}

/** 内置浏览器批注 IPC：只做 sender/形状校验与委托；所有页面读取/截图编排在 BrowserAnnotationService。 */
export function registerBrowserAnnotationIpc(deps: BrowserAnnotationIpcDeps): void {
	const trusted = (event: IpcMainInvokeEvent): boolean => {
		const window = deps.getWindow();
		return Boolean(window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame);
	};
	const service = () => deps.getBrowserAgentService()?.annotations ?? null;

	ipcMain.handle(ipcChannels.browserAnnotationInspect, async (event, input: unknown) => {
		if (!trusted(event)) return forbidden();
		if (!isRecord(input) || (input.kind !== "point" && input.kind !== "selector")) return { ok: false, code: "invalid_input", message: "批注检查参数非法" };
		const target = service();
		if (!target) return unavailable();
		return target.inspect(input as BrowserAnnotationInspectInput);
	});

	ipcMain.handle(ipcChannels.browserAnnotationSetPins, async (event, input: unknown) => {
		if (!trusted(event)) return forbidden();
		if (!isRecord(input) || !Array.isArray(input.pins)) return { ok: false, code: "invalid_input", message: "批注标记列表非法" };
		const target = service();
		if (!target) return unavailable();
		return target.setPins(input as BrowserAnnotationSetPinsInput);
	});

	ipcMain.handle(ipcChannels.browserAnnotationScroll, async (event, input: unknown) => {
		if (!trusted(event)) return forbidden();
		if (!isRecord(input)) return { ok: false, code: "invalid_input", message: "滚动参数非法" };
		const target = service();
		if (!target) return unavailable();
		return target.scrollAt(input as BrowserAnnotationScrollInput);
	});

	ipcMain.handle(ipcChannels.browserAnnotationCapture, async (event, input: unknown) => {
		if (!trusted(event)) return forbidden();
		if (!isRecord(input) || !isRecord(input.rect)) return { ok: false, code: "invalid_input", message: "批注截图参数非法" };
		const target = service();
		if (!target) return unavailable();
		return target.captureRegion(input as BrowserAnnotationCaptureInput);
	});
}
