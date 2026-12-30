export type MobileChannel = "cloudflare" | "cloudflareRelay" | "publicRelay" | "tailscale";

export type MobileDevice = { deviceId: string; deviceName: string; createdAt: number; channel: MobileChannel };

/** 手机扫码后等待电脑确认的一次请求。deviceName 只用于展示，不作为授权依据。 */
export interface MobilePairingApprovalRequest {
	requestId: string;
	deviceName: string;
	expiresAt: number;
}

const DEVICE_NAME_UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** 配对名称：去空白、1–100 字、拒绝控制字符。电脑改名与手机首次上报用同一条规则。 */
export function readMobileDeviceName(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const name = value.trim();
	if (!name || name.length > 100 || DEVICE_NAME_UNSAFE.test(name)) return null;
	return name;
}
export type MobileInvite = { baseURL: string; code: string; uri: string; expiresAt: number };

/** 自有 Cloudflare 固定隧道预置的本机端口；首次保存后以持久化配置为准。 */
export const MOBILE_RELAY_PORT = 18444;

/** 自有 Cloudflare 固定隧道配置；token 只留在主进程，状态里只报告是否已配置。 */
export type MobileRelayConfig = {
	origin: string;
	port: number;
	/** 缺省表示隧道由用户自己的外部进程运行，PiDeck 只监听本机端口。 */
	token?: string;
};

export type MobileRelayInfo = {
	configured: boolean;
	hasToken: boolean;
	source?: "saved" | "default";
	origin?: string;
	port?: number;
};

export type MobileRelaySaveInput = {
	origin?: unknown;
	port?: unknown;
	token?: unknown;
	/** 明确声明外部隧道，保存时丢弃旧 token。 */
	external?: unknown;
};

export type MobileAction = { action: "enable"; channel?: MobileChannel; retryLocalProxy?: boolean } | { action: "relay-save"; relay: MobileRelaySaveInput } | { action: "status" | "disable" | "invite" | "cancel" } | { action: "revoke"; deviceId: string } | { action: "rename"; deviceId: string; deviceName: string };

/** 手机安装包只从这条固定路径下载。查询参数只做缓存刷新，服务端不拿它当文件名。 */
export const MOBILE_APK_DOWNLOAD_PATH = "/download/pideck-mobile.apk";

export type MobileIosRoute = "app-store" | "test-flight";

export type MobileInstallCatalog = {
	android?: { version: string };
	ios?: { version: string; route: MobileIosRoute; url: string };
};

export type MobileApkAction = { action: "status" | "prepare" | "save" | "catalog" };

export type MobileApkInfo = {
	ready: boolean;
	version?: string;
	canceled?: boolean;
	savedPath?: string;
	catalog?: MobileInstallCatalog;
};

export type MobileStatus = {
	state: "disabled" | "unavailable" | "unconfigured" | "ready";
	channel?: MobileChannel;
	issue?:
		| "missing"
		| "offline"
		| "occupied"
		| "serve"
		| "serveDisabled"
		| "cloudMissing"
		| "cloudFailed"
		| "cloudLimited"
		| "cloudLimitedLocal"
		| "cloudProxyFailed"
		| "relayUnconfigured"
		| "relayInvalid"
		| "relayTokenRequired"
		| "relayMissing"
		| "relayAuth"
		| "relayFailed"
		| "relayPortBusy"
		| "publicRelayFailed"
		| "publicRelayAuth";
	/** `issue === "serveDisabled"` 时返回 tailnet 的 Tailscale 开启入口（仅 https://login.tailscale.com）。 */
	serveSetupUrl?: string;
	baseURL?: string;
	devices: MobileDevice[];
	invite?: MobileInvite;
	relay?: MobileRelayInfo;
};
