import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { sendError, sendJson } from "./WebHttpResponders";
import { serializeSseFrame, SSE_DONE } from "./WebEventStream";

type Subscribe = (write: (wire: string) => boolean, finish: () => void) => () => void;

/** Quick Tunnels buffer SSE. Keep the existing router subscription, but drain it in finite JSON responses. */
export class MobilePollStreams {
	private readonly streams = new Map<string, { device: string; read: (response: ServerResponse) => void; close: () => void }>();

	open(device: string, response: ServerResponse, subscribe: Subscribe) {
		const id = randomUUID();
		let wire = "";
		let done = false;
		let waiting: ServerResponse | undefined;
		let timer: ReturnType<typeof setTimeout>;
		let unsubscribe: (() => void) | undefined;
		const close = () => {
			if (!this.streams.delete(id)) return;
			clearTimeout(timer);
			waiting?.destroy();
			waiting = undefined;
			unsubscribe?.();
		};
		const flush = () => {
			if (!waiting) return;
			const target = waiting;
			waiting = undefined;
			clearTimeout(timer);
			sendJson(target, { wire: wire || ": ping\n\n", done });
			wire = "";
			if (done) close();
			else timer = setTimeout(close, 45_000);
		};
		const write = (frame: string) => {
			if (done || !this.streams.has(id)) return false;
			if (wire.length + frame.length > 8 * 1024 * 1024) {
				close();
				return false;
			}
			wire += frame;
			if (waiting && wire.length === frame.length) {
				clearTimeout(timer);
				timer = setTimeout(flush, 40);
			}
			return true;
		};
		const finish = () => {
			done = true;
			flush();
		};
		const read = (target: ServerResponse) => {
			if (waiting) return sendError(target, 409, "webError.invalidJson", "Poll already pending");
			waiting = target;
			target.once("close", () => {
				if (waiting === target) close();
			});
			clearTimeout(timer);
			if (wire || done) flush();
			else timer = setTimeout(flush, 12_000);
		};
		const owned = [...this.streams.values()].filter((stream) => stream.device === device);
		if (owned.length >= 8) owned[0].close();
		this.streams.set(id, { device, read, close });
		timer = setTimeout(close, 45_000);
		unsubscribe = subscribe(write, finish);
		sendJson(response, { stream: id });
		return (errorText: string) => {
			write(serializeSseFrame({ type: "error", errorText }) + serializeSseFrame({ type: "finish" }) + SSE_DONE);
			finish();
			unsubscribe?.();
		};
	}

	poll(device: string, id: string, response: ServerResponse) {
		const stream = this.streams.get(id);
		if (!stream || stream.device !== device) return sendError(response, 404, "webError.apiNotFound", "Stream unavailable");
		stream.read(response);
	}

	close(device?: string) {
		for (const stream of this.streams.values()) if (!device || stream.device === device) stream.close();
	}
}
