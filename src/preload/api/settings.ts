/**
 * preload settings 域：设置面：外部编辑器、应用设置、安全配置。
 *
 * 组装口 `src/preload/index.ts` 只做 spread；方法体 / 参数名 / 通道引用与拆分前逐字一致。
 */
import { ipcRenderer } from "electron";
import { ipcChannels } from "../../shared/ipc";
import { remoteComputerIpc } from "../../shared/remoteComputerIpc";
import { mobilePairingIpc } from "../../shared/mobilePairingIpc";
import { subscribe } from "./ipcHelpers";
import type { AppSettings, ExternalEditor, ExternalEditorId, ExternalEditorSetting, PiProxyTestResult, SecurityConfig, WebServiceStatusInfo } from "../../shared/types";

export const settingsApi = {
	editors: {
		list: () => ipcRenderer.invoke(ipcChannels.editorsList) as Promise<ExternalEditor[]>,
		redetect: () => ipcRenderer.invoke(ipcChannels.editorsRedetect) as Promise<AppSettings>,
		update: (editorId: ExternalEditorId, patch: Partial<ExternalEditorSetting>) => ipcRenderer.invoke(ipcChannels.editorsUpdate, editorId, patch) as Promise<AppSettings>,
		chooseExecutable: () => ipcRenderer.invoke(ipcChannels.editorsChooseExecutable) as Promise<string | null>,
		openProject: (editor: ExternalEditor, projectPath: string) => ipcRenderer.invoke(ipcChannels.editorsOpenProject, editor, projectPath) as Promise<void>,
	},
	settings: {
		get: () => ipcRenderer.invoke(ipcChannels.settingsGet) as Promise<AppSettings>,
		getRaw: () => ipcRenderer.invoke(ipcChannels.settingsGet, true) as Promise<AppSettings>,
		update: (patch: Partial<AppSettings>) => ipcRenderer.invoke(ipcChannels.settingsUpdate, patch) as Promise<AppSettings>,
		restartWebService: () => ipcRenderer.invoke(ipcChannels.settingsRestartWebService) as Promise<void>,
		webServiceStatus: () => ipcRenderer.invoke(ipcChannels.webServiceStatus) as Promise<WebServiceStatusInfo>,
		mobilePairing: (input: import("../../shared/types/mobilePairing").MobileAction) => ipcRenderer.invoke(ipcChannels.webMobilePairing, input) as Promise<import("../../shared/types/mobilePairing").MobileStatus>,
		remoteComputers: () => ipcRenderer.invoke(remoteComputerIpc.list) as Promise<import("../../shared/types/remoteComputer").RemoteComputerRecord[]>,
		pairRemoteComputer: (input: { invitation: string; code: string }) => ipcRenderer.invoke(remoteComputerIpc.pair, input) as Promise<import("../../shared/types/remoteComputer").RemoteComputerRecord>,
		removeRemoteComputer: (id: string) => ipcRenderer.invoke(remoteComputerIpc.remove, id) as Promise<boolean>,
		remoteComputerState: (id: string) => ipcRenderer.invoke(remoteComputerIpc.state, id) as Promise<import("../../renderer/src/web/webTypes").WebState>,
		remoteComputerMessages: (id: string, sessionId: string) => ipcRenderer.invoke(remoteComputerIpc.messages, id, sessionId) as Promise<import("../../shared/types").SessionMessagePage>,
		remoteComputerPrompt: (id: string, sessionId: string, message: string) => ipcRenderer.invoke(remoteComputerIpc.prompt, id, sessionId, message) as Promise<{ requestId: string; agentId?: string }>,
		openRemoteComputerStream: (id: string, sessionId: string) => ipcRenderer.invoke(remoteComputerIpc.streamOpen, id, sessionId) as Promise<{ subscriptionId: string }>,
		closeRemoteComputerStream: (subscriptionId: string) => ipcRenderer.invoke(remoteComputerIpc.streamClose, subscriptionId) as Promise<boolean>,
		onRemoteComputerStream: (listener: (event: import("../../shared/types/remoteComputerStream").RemoteStreamEvent) => void) => subscribe(remoteComputerIpc.streamEvent, listener),
		mobileApk: (input: import("../../shared/types/mobilePairing").MobileApkAction) => ipcRenderer.invoke(ipcChannels.webMobileApk, input) as Promise<import("../../shared/types/mobilePairing").MobileApkInfo>,
		pendingMobilePairingApproval: () => ipcRenderer.invoke(mobilePairingIpc.pending) as Promise<import("../../shared/types/mobilePairing").MobilePairingApprovalRequest | null>,
		answerMobilePairingApproval: (requestId: string, choice: "allow" | "deny") => ipcRenderer.invoke(mobilePairingIpc.answer, requestId, choice) as Promise<boolean>,
		onMobilePairingApproval: (listener: (request: import("../../shared/types/mobilePairing").MobilePairingApprovalRequest) => void) => subscribe(mobilePairingIpc.approval, listener),
		onMobilePairingApprovalDismiss: (listener: (payload: { requestId: string }) => void) => subscribe(mobilePairingIpc.dismiss, listener),
		rotateWebToken: () => ipcRenderer.invoke(ipcChannels.webServiceRotateToken) as Promise<WebServiceStatusInfo>,
		setWebToken: (input: { token?: string; expiresIn?: number }) => ipcRenderer.invoke(ipcChannels.webServiceSetToken, input) as Promise<WebServiceStatusInfo>,
		/** 外网访问：聚合状态（cloudflare 隧道 + tailscale + EasyTier 只读渠道） */
		webRemoteAccessState: () => ipcRenderer.invoke(ipcChannels.webRemoteAccessState) as Promise<import("../../shared/types/remoteAccess").RemoteAccessState>,
		/** 启动外网访问渠道；EasyTier 可附带「当前草稿配置」以便未保存也能直接启动 */
		webRemoteAccessStart: (channel: import("../../shared/types/remoteAccess").RemoteAccessChannelId, easyTierConfig?: { networkName: string; networkSecret: string; peers: string[]; bindIpv4: string }) =>
			ipcRenderer.invoke(ipcChannels.webRemoteAccessStart, channel, easyTierConfig) as Promise<{ ok: true; state: import("../../shared/types/remoteAccess").RemoteAccessState } | { ok: false; error: string }>,
		/** 停用外网访问渠道 */
		webRemoteAccessStop: (channel: import("../../shared/types/remoteAccess").RemoteAccessChannelId) => ipcRenderer.invoke(ipcChannels.webRemoteAccessStop, channel) as Promise<{ ok: true; state: import("../../shared/types/remoteAccess").RemoteAccessState } | { ok: false; error: string }>,
		/** 重新探测外网访问环境（二进制/登录态/serve 指向） */
		webRemoteAccessRefresh: () => ipcRenderer.invoke(ipcChannels.webRemoteAccessRefresh) as Promise<import("../../shared/types/remoteAccess").RemoteAccessState>,
		/** 外网访问状态变化推送；返回退订函数 */
		onWebRemoteAccessChanged: (callback: (state: import("../../shared/types/remoteAccess").RemoteAccessState) => void) => subscribe(ipcChannels.webRemoteAccessChanged, callback),
		testPiProxy: () => ipcRenderer.invoke(ipcChannels.settingsTestPiProxy) as Promise<PiProxyTestResult>,
		onApplyWindow: (callback: (settings: AppSettings) => void) => subscribe(ipcChannels.settingsApplyWindow, callback),
	},
	security: {
		getConfig: () => ipcRenderer.invoke(ipcChannels.securityGetConfig) as Promise<SecurityConfig>,
		updateConfig: (patch: Partial<SecurityConfig>) => ipcRenderer.invoke(ipcChannels.securityUpdateConfig, patch) as Promise<{ ok: true; config: SecurityConfig } | { ok: false; error: string }>,
		setSessionLevel: (sessionId: string, levelId: string | null) => ipcRenderer.invoke(ipcChannels.securitySetSessionLevel, sessionId, levelId) as Promise<{ ok: true; config: SecurityConfig } | { ok: false; error: string }>,
		/** 安全配置变更（任一端修改）：接收方重拉 getConfig 刷新菜单；返回退订函数。 */
		onConfigChanged: (callback: () => void) => subscribe(ipcChannels.securityConfigChanged, callback),
	},
};
