export type RemoteStreamEvent = {
	subscriptionId: string;
	computerId: string;
	sessionId: string;
	kind: "frame" | "done" | "error";
	frame?: unknown;
	message?: string;
};
