/**
 * Connected Workbench P0 contract.
 *
 * Remote browsing is read-only by default. Execution capabilities are declared here as
 * disabled so the renderer can show the boundary honestly; no execution IPC is added by
 * this slice. Local mode represents the existing local PiDeck workspace capabilities.
 */
export type ConnectedWorkbenchMode = "local" | "remote";

export type ConnectedWorkbenchCapability =
	| "browseDirectories"
	| "listProjects"
	| "readSessions"
	| "readHistory"
	| "sendMessage"
	| "runRuntime"
	| "terminal"
	| "writeFiles"
	| "git"
	| "deleteData";

export type ConnectedWorkbenchCapabilitySet = Readonly<Record<ConnectedWorkbenchCapability, boolean>>;

export const CONNECTED_WORKBENCH_CAPABILITY_ORDER: readonly ConnectedWorkbenchCapability[] = Object.freeze([
	"browseDirectories",
	"listProjects",
	"readSessions",
	"readHistory",
	"sendMessage",
	"runRuntime",
	"terminal",
	"writeFiles",
	"git",
	"deleteData",
]);

/** Remote P0: only browsing/project/session/history reads are enabled. */
export const CONNECTED_WORKBENCH_REMOTE_CAPABILITIES: ConnectedWorkbenchCapabilitySet = Object.freeze({
	browseDirectories: true,
	listProjects: true,
	readSessions: true,
	readHistory: true,
	sendMessage: false,
	runRuntime: false,
	terminal: false,
	writeFiles: false,
	git: false,
	deleteData: false,
});

/** Local mode uses the normal local workspace; the dialog itself still performs read-only browsing. */
export const CONNECTED_WORKBENCH_LOCAL_CAPABILITIES: ConnectedWorkbenchCapabilitySet = Object.freeze({
	browseDirectories: true,
	listProjects: true,
	readSessions: true,
	readHistory: true,
	sendMessage: true,
	runRuntime: true,
	terminal: true,
	writeFiles: true,
	git: true,
	deleteData: true,
});

export function connectedWorkbenchCapabilitiesFor(mode: ConnectedWorkbenchMode): ConnectedWorkbenchCapabilitySet {
	return mode === "remote" ? CONNECTED_WORKBENCH_REMOTE_CAPABILITIES : CONNECTED_WORKBENCH_LOCAL_CAPABILITIES;
}
