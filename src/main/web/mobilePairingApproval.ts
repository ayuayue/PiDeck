import { randomUUID } from "node:crypto";
import { mobilePairingIpc } from "../../shared/mobilePairingIpc";
import type { MobilePairingApprovalRequest } from "../../shared/types/mobilePairing";

/** 测试和主进程都能构造的窗口切片。生产环境传入的是真实 BrowserWindow。 */
export type PairingApprovalWindow = {
	isDestroyed(): boolean;
	isMinimized(): boolean;
	restore(): void;
	show(): void;
	focus(): void;
	webContents: {
		isLoading(): boolean;
		once(event: string, listener: () => void): void;
		send(channel: string, payload: unknown): void;
	};
};

type Reveal = (window: PairingApprovalWindow) => void;
type GetWindow = () => PairingApprovalWindow | null;

let revealWindow: Reveal | null = null;
let getWindow: GetWindow | null = null;

export function installMobilePairingWindowReveal(reveal: Reveal): void {
	revealWindow = reveal;
}

export function installMobilePairingApprovalWindow(getter: GetWindow): void {
	getWindow = getter;
}

type Pending = {
	request: MobilePairingApprovalRequest;
	resolve: (allowed: boolean) => void;
};

let pending: Pending | null = null;

export function currentMobilePairingApproval(): MobilePairingApprovalRequest | null {
	return pending?.request ?? null;
}

export function answerMobilePairingApproval(requestId: string, choice: "allow" | "deny"): boolean {
	if (!pending || pending.request.requestId !== requestId) return false;
	const current = pending;
	pending = null;
	current.resolve(choice === "allow");
	return true;
}

function dismiss(requestId: string): void {
	const window = getWindow?.() ?? null;
	if (!window || window.isDestroyed()) return;
	window.webContents.send(mobilePairingIpc.dismiss, { requestId });
}

function present(window: PairingApprovalWindow): void {
	if (revealWindow) {
		revealWindow(window);
		return;
	}
	if (window.isDestroyed()) return;
	if (window.isMinimized()) window.restore();
	window.show();
	window.focus();
}

/**
 * 手机扫码后的连接确认。没有窗口、超时或用户不回答都拒绝。
 * 新请求会拒绝仍挂着的旧请求，避免两台手机叠在同一个弹框上。
 */
export function approveMobilePairing(deviceName: string, signal: AbortSignal): Promise<boolean> {
	if (signal.aborted) return Promise.resolve(false);
	if (pending) {
		const previous = pending;
		pending = null;
		previous.resolve(false);
		dismiss(previous.request.requestId);
	}
	const request: MobilePairingApprovalRequest = {
		requestId: randomUUID(),
		deviceName,
		expiresAt: Date.now() + 60_000,
	};
	return new Promise((resolve) => {
		let settled = false;
		const finish = (allowed: boolean) => {
			if (settled) return;
			settled = true;
			signal.removeEventListener("abort", onAbort);
			if (pending?.request.requestId === request.requestId) pending = null;
			resolve(allowed);
		};
		const onAbort = () => {
			dismiss(request.requestId);
			finish(false);
		};
		pending = { request, resolve: finish };
		signal.addEventListener("abort", onAbort, { once: true });
		const window = getWindow?.() ?? null;
		if (!window || window.isDestroyed()) {
			finish(false);
			return;
		}
		present(window);
		const send = () => {
			if (settled || window.isDestroyed()) return;
			window.webContents.send(mobilePairingIpc.approval, request);
		};
		if (window.webContents.isLoading()) window.webContents.once("did-finish-load", send);
		else send();
	});
}
