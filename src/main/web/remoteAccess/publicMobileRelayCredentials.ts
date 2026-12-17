import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const HOST_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const HOST_ID_RE = /^[0-9a-f]{64}$/;

export type PublicRelayCredentials = { hostId: string; hostSecret: string };

export function createPublicRelayCredentials(): PublicRelayCredentials {
	const hostSecret = randomBytes(32).toString("base64url");
	return { hostSecret, hostId: hostIdForSecret(hostSecret) };
}

export function hostIdForSecret(secret: string): string {
	if (!HOST_SECRET_RE.test(secret)) throw new Error("Invalid host secret format");
	return createHash("sha256").update(secret, "ascii").digest("hex");
}

export function validatePublicRelayCredentials(value: unknown): PublicRelayCredentials {
	if (!value || typeof value !== "object") throw new Error("Invalid host credentials");
	const creds = value as { hostId?: unknown; hostSecret?: unknown; version?: unknown };
	if (creds.version !== undefined && creds.version !== 1) throw new Error("Unsupported credentials version");
	if (typeof creds.hostId !== "string" || !HOST_ID_RE.test(creds.hostId) || typeof creds.hostSecret !== "string") {
		throw new Error("Invalid host credentials format");
	}
	if (hostIdForSecret(creds.hostSecret) !== creds.hostId) throw new Error("Host credentials do not match");
	return { hostId: creds.hostId, hostSecret: creds.hostSecret };
}

/** Reuse one host identity so paired phones keep the same address. Never log the secret. */
export async function loadOrCreatePublicRelayCredentials(file: string): Promise<PublicRelayCredentials> {
	try {
		return validatePublicRelayCredentials(JSON.parse(await readFile(file, "utf8")));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const creds = createPublicRelayCredentials();
	await mkdir(dirname(file), { recursive: true });
	try {
		await writeFile(file, JSON.stringify({ version: 1, hostId: creds.hostId, hostSecret: creds.hostSecret }), { encoding: "utf8", mode: 0o600, flag: "wx" });
		return creds;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		return validatePublicRelayCredentials(JSON.parse(await readFile(file, "utf8")));
	}
}
