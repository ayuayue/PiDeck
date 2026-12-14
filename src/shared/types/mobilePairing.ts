export type MobileDevice = { deviceId: string; deviceName: string; createdAt: number };
export type MobileInvite = { baseURL: string; code: string; uri: string; expiresAt: number };
export type MobileAction = { action: "status" | "enable" | "disable" | "invite" | "cancel" } | { action: "revoke"; deviceId: string };
export type MobileStatus = {
	state: "disabled" | "unavailable" | "unconfigured" | "ready";
	issue?: "missing" | "offline" | "occupied" | "serve";
	baseURL?: string;
	devices: MobileDevice[];
	invite?: MobileInvite;
};
