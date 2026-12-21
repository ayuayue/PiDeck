import { app, ipcMain, net, type IpcMainInvokeEvent } from "electron";
import { randomUUID } from "node:crypto";
import { remoteComputerIpc } from "../../shared/remoteComputerIpc";
import { RemoteComputerStore } from "../remote/RemoteComputerStore";
import { openRemoteComputerStream } from "../remote/RemoteComputerStream";

/** 远程电脑 IPC。令牌留在主进程，渲染层只拿连接记录和会话帧。 */
export function registerRemoteComputerIpc(): void {
	const store = new RemoteComputerStore(app.getPath("userData"));
	const streams = new Map<string, AbortController>();
	const fetchImpl: typeof fetch = (url, init) => net.fetch(String(url), init);

	ipcMain.handle(remoteComputerIpc.list, () => store.list());
	ipcMain.handle(remoteComputerIpc.pair, (_event, input: { invitation?: unknown; code?: unknown }) => {
		if (typeof input?.invitation !== "string" || typeof input.code !== "string") throw new Error("invalid pairing input");
		return store.pair({ invitation: input.invitation, code: input.code.trim() }, fetchImpl, AbortSignal.timeout(75_000));
	});
	ipcMain.handle(remoteComputerIpc.state, (_event, id: unknown) => {
		if (typeof id !== "string") throw new Error("invalid remote computer");
		return store.state(id, fetchImpl, AbortSignal.timeout(15_000));
	});
	ipcMain.handle(remoteComputerIpc.messages, (_event, id: unknown, sessionId: unknown) => {
		if (typeof id !== "string" || typeof sessionId !== "string") throw new Error("invalid remote session");
		return store.messages(id, sessionId, fetchImpl, AbortSignal.timeout(20_000));
	});
	ipcMain.handle(remoteComputerIpc.prompt, (_event, id: unknown, sessionId: unknown, message: unknown) => {
		if (typeof id !== "string" || typeof sessionId !== "string" || typeof message !== "string") throw new Error("invalid remote prompt");
		return store.prompt(id, sessionId, message, fetchImpl, AbortSignal.timeout(60_000));
	});
	ipcMain.handle(remoteComputerIpc.streamOpen, (event, id: unknown, sessionId: unknown) => openStream(store, streams, event, id, sessionId, fetchImpl));
	ipcMain.handle(remoteComputerIpc.streamClose, (_event, subscriptionId: unknown) => closeStream(streams, subscriptionId));
	ipcMain.handle(remoteComputerIpc.remove, (_event, id: unknown) => {
		if (typeof id !== "string") return false;
		return store.remove(id);
	});
}

async function openStream(store: RemoteComputerStore, streams: Map<string, AbortController>, event: IpcMainInvokeEvent, id: unknown, sessionId: unknown, fetchImpl: typeof fetch): Promise<{ subscriptionId: string }> {
	if (typeof id !== "string" || typeof sessionId !== "string") throw new Error("invalid remote session");
	const credentials = await store.streamCredentials(id, sessionId);
	const subscriptionId = randomUUID();
	const controller = new AbortController();
	streams.set(subscriptionId, controller);
	const sender = event.sender;
	const timeout = setTimeout(() => controller.abort(), 30 * 60_000);
	void openRemoteComputerStream({
		computerId: id,
		sessionId,
		origin: credentials.origin,
		token: credentials.token,
		signal: controller.signal,
		fetchImpl,
		onEvent: (streamEvent) => {
			if (sender.isDestroyed()) return;
			sender.send(remoteComputerIpc.streamEvent, { ...streamEvent, subscriptionId });
		},
	})
		.catch((cause: unknown) => {
			if (controller.signal.aborted || sender.isDestroyed()) return;
			sender.send(remoteComputerIpc.streamEvent, {
				subscriptionId,
				computerId: id,
				sessionId,
				kind: "error",
				message: cause instanceof Error ? cause.message : "remote stream failed",
			});
		})
		.finally(() => {
			clearTimeout(timeout);
			streams.delete(subscriptionId);
		});
	return { subscriptionId };
}

function closeStream(streams: Map<string, AbortController>, subscriptionId: unknown): boolean {
	if (typeof subscriptionId !== "string") return false;
	const controller = streams.get(subscriptionId);
	if (!controller) return false;
	controller.abort();
	streams.delete(subscriptionId);
	return true;
}
