import { safeStorage } from "electron";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hostname } from "node:os";
import { joinMobileApi, normalizeMobileServer } from "../../shared/publicMobileRelay";
import { readMobileDeviceName } from "../../shared/types/mobilePairing";
import type { RemoteComputerRecord } from "../../shared/types/remoteComputer";

export type { RemoteComputerRecord };

type StoredComputer = RemoteComputerRecord & { cipher: string };
type Envelope = { version: 1; computers: StoredComputer[] };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN = /^pdm_[\w-]{43}$/;

export class RemoteComputerStore {
	private readonly filePath: string;
	private writing: Promise<void> = Promise.resolve();

	constructor(userDataDir: string) {
		this.filePath = join(userDataDir, "remote-computers.json");
	}

	available(): boolean {
		try {
			return safeStorage.isEncryptionAvailable();
		} catch {
			return false;
		}
	}

	async list(): Promise<RemoteComputerRecord[]> {
		const envelope = await this.read();
		return envelope?.computers.map(({ cipher: _cipher, ...record }) => record) ?? [];
	}

	async pair(input: { invitation: string; code: string }, fetchImpl: typeof fetch, signal: AbortSignal): Promise<RemoteComputerRecord> {
		if (!this.available()) throw new Error("secure storage unavailable");
		const origin = normalizeMobileServer(input.invitation);
		if (!/^(?:[0-9]{8}|[A-Za-z0-9_-]{43})$/.test(input.code)) throw new Error("invalid pairing code");
		const deviceName = readMobileDeviceName(`${hostname() || "PiDeck"} · PiDeck`) ?? "PiDeck";
		const response = await fetchImpl(joinMobileApi(origin, "/api/pair/exchange"), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: input.code, deviceName }),
			signal,
		});
		if (!response.ok) throw new Error(`pairing failed (${response.status})`);
		const body = (await response.json()) as { deviceId?: unknown; token?: unknown; hostName?: unknown };
		if (typeof body.deviceId !== "string" || !body.deviceId.trim() || typeof body.token !== "string" || !TOKEN.test(body.token)) throw new Error("invalid pairing response");
		const hostName = typeof body.hostName === "string" ? body.hostName.trim().slice(0, 80) : "";
		const cipher = safeStorage.encryptString(body.token).toString("base64");
		const record: RemoteComputerRecord = { id: randomUUID(), label: hostName || new URL(origin).hostname, origin, hostName, pairedAt: Date.now() };
		const stored = { ...record, cipher };
		const saved = await this.mutate((envelope) => ({ version: 1, computers: [...(envelope?.computers ?? []).filter((item) => item.origin !== origin), stored] }));
		if (!saved) throw new Error("could not save pairing");
		return record;
	}

	async state(id: string, fetchImpl: typeof fetch, signal: AbortSignal): Promise<unknown> {
		const token = await this.requireToken(id);
		const response = await fetchImpl(joinMobileApi(token.origin, "/api/state"), { headers: { authorization: `Bearer ${token.token}` }, signal });
		this.assertOk(response, "remote state");
		return response.json();
	}

	async prompt(id: string, sessionId: string, message: string, fetchImpl: typeof fetch, signal: AbortSignal): Promise<unknown> {
		this.assertSessionId(sessionId);
		const text = message.trim();
		if (!text || text.length > 100_000) throw new Error("invalid remote prompt");
		const token = await this.requireToken(id);
		const get = (path: string) => fetchImpl(joinMobileApi(token.origin, path), { headers: { authorization: `Bearer ${token.token}` }, signal });
		const post = (path: string, body: unknown) =>
			fetchImpl(joinMobileApi(token.origin, path), {
				method: "POST",
				headers: { authorization: `Bearer ${token.token}`, "content-type": "application/json" },
				body: JSON.stringify(body),
				signal,
			});
		const stateResponse = await get("/api/state");
		this.assertOk(stateResponse, "remote state");
		const state = (await stateResponse.json()) as { runtimes?: Array<{ sessionId?: string; agentId?: string; runtimeGeneration?: number }> };
		let runtime = state.runtimes?.find((item) => item.sessionId === sessionId && item.agentId);
		if (!runtime) {
			const activated = await post(`/api/sessions/${encodeURIComponent(sessionId)}/runtime/activate`, {});
			this.assertOk(activated, "remote activate");
			const body = (await activated.json()) as { result?: { ok?: boolean; value?: { agentId?: string; runtimeGeneration?: number }; error?: { message?: string } } };
			if (!body.result?.ok || !body.result.value?.agentId) throw new Error(body.result?.error?.message || "remote activate failed");
			runtime = { sessionId, agentId: body.result.value.agentId, runtimeGeneration: body.result.value.runtimeGeneration ?? 0 };
		}
		const requestId = randomUUID();
		const sent = await post(`/api/sessions/${encodeURIComponent(sessionId)}/prompt`, { requestId, message: text });
		this.assertOk(sent, "remote prompt");
		const sentBody = (await sent.json()) as { result?: { accepted?: boolean; error?: string } };
		if (!sentBody.result?.accepted) throw new Error(sentBody.result?.error || "remote prompt rejected");
		return { requestId, agentId: runtime.agentId };
	}

	async messages(id: string, sessionId: string, fetchImpl: typeof fetch, signal: AbortSignal): Promise<unknown> {
		this.assertSessionId(sessionId);
		const token = await this.requireToken(id);
		const response = await fetchImpl(joinMobileApi(token.origin, `/api/sessions/${encodeURIComponent(sessionId)}/messages/page`), { headers: { authorization: `Bearer ${token.token}` }, signal });
		this.assertOk(response, "remote messages");
		return response.json();
	}

	private assertSessionId(sessionId: string): void {
		if (!/^[^/\\]{1,200}$/.test(sessionId)) throw new Error("invalid remote session");
	}

	private async requireToken(id: string): Promise<{ origin: string; token: string }> {
		const token = await this.token(id);
		if (!token) throw new Error("remote computer not paired");
		return token;
	}

	private assertOk(response: { ok: boolean; status: number }, label: string): void {
		if (response.status === 401) throw new Error("remote computer authorization expired");
		if (!response.ok) throw new Error(`${label} ${response.status}`);
	}

	async remove(id: string): Promise<boolean> {
		if (!ID.test(id)) return false;
		return this.mutate((envelope) => ({ version: 1, computers: (envelope?.computers ?? []).filter((item) => item.id !== id) }));
	}

	async streamCredentials(id: string, sessionId: string): Promise<{ origin: string; token: string }> {
		this.assertSessionId(sessionId);
		return this.requireToken(id);
	}

	private async token(id: string): Promise<{ origin: string; token: string } | undefined> {
		if (!ID.test(id) || !this.available()) return undefined;
		const stored = (await this.read())?.computers.find((item) => item.id === id);
		if (!stored) return undefined;
		try {
			const token = safeStorage.decryptString(Buffer.from(stored.cipher, "base64"));
			return TOKEN.test(token) ? { origin: stored.origin, token } : undefined;
		} catch {
			return undefined;
		}
	}

	private async read(): Promise<Envelope | undefined> {
		try {
			const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as Envelope;
			if (parsed?.version !== 1 || !Array.isArray(parsed.computers)) return undefined;
			const computers = parsed.computers.filter((item) => {
				try {
					return ID.test(item.id) && item.origin === normalizeMobileServer(item.origin) && typeof item.cipher === "string" && item.cipher.length > 0;
				} catch {
					return false;
				}
			});
			return { version: 1, computers };
		} catch {
			return undefined;
		}
	}

	private mutate(change: (envelope: Envelope | undefined) => Envelope): Promise<boolean> {
		const run = this.writing.then(async () => {
			const next = change(await this.read());
			const temporary = `${this.filePath}.tmp`;
			try {
				await mkdir(dirname(this.filePath), { recursive: true });
				await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
				await rename(temporary, this.filePath);
				return true;
			} catch {
				await rm(temporary, { force: true }).catch(() => undefined);
				return false;
			}
		});
		this.writing = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}
}
