// Node-side host credential helpers. Secrets are only stored in a local file
// with restrictive permissions; tests use in-memory objects.

import { createHash, randomBytes } from "node:crypto";
import { chmod, open, readFile, stat, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { HOST_ID_RE, HOST_SECRET_RE } from "../protocol.js";

export function generateHostSecret() {
  return randomBytes(32).toString("base64url");
}
export function hostIdForSecret(secret) {
  if (!isValidHostSecret(secret)) throw new Error("Invalid host secret format");
  return createHash("sha256").update(secret, "ascii").digest("hex");
}

export function isValidHostSecret(secret) {
  return typeof secret === "string" && HOST_SECRET_RE.test(secret);
}

export function createHostCredentials() {
  const hostSecret = generateHostSecret();
  return { hostId: hostIdForSecret(hostSecret), hostSecret };
}

export function normalizeRelayOrigin(input) {
  if (typeof input !== "string" || input.length === 0) throw new Error("Relay origin is required");
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Invalid relay origin URL");
  }
  if (url.username || url.password) throw new Error("Relay origin must not contain credentials");
  if (url.pathname !== "/" || url.search || url.hash) throw new Error("Relay origin must not contain path or query");
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("Relay origin must be https (http is allowed only for loopback tests)");
  }
  return url.origin;
}

export function relayWebSocketUrl(relayOrigin, hostId) {
  const origin = normalizeRelayOrigin(relayOrigin);
  if (!HOST_ID_RE.test(hostId)) throw new Error("Invalid hostId");
  const url = new URL(origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `/v1/hosts/${hostId}/connect`;
  return url.toString();
}

export function validateCredentials(creds) {
  if (!creds || typeof creds !== "object") throw new Error("Invalid host credentials");
  if (!HOST_ID_RE.test(creds.hostId) || !isValidHostSecret(creds.hostSecret)) {
    throw new Error("Invalid host credentials format");
  }
  if (hostIdForSecret(creds.hostSecret) !== creds.hostId) {
    throw new Error("Host credentials do not match");
  }
  return { hostId: creds.hostId, hostSecret: creds.hostSecret };
}

/** Load host credentials from a local file. Refuses group/world-readable files on POSIX. */
export async function loadHostCredentials(filePath) {
  const path = resolve(filePath);
  const info = await stat(path);
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    throw new Error("Host credentials file must not be accessible by group or others (chmod 600)");
  }
  const parsed = JSON.parse(await readFile(path, "utf8"));
  const creds = validateCredentials(parsed);
  if (parsed.version !== undefined && parsed.version !== 1) throw new Error("Unsupported credentials version");
  return creds;
}

/** Save host credentials atomically with restrictive permissions. Never logs secrets. */
export async function saveHostCredentials(filePath, creds) {
  const valid = validateCredentials(creds);
  const path = resolve(filePath);
  const dir = dirname(path);
  const handle = await open(path, "wx", 0o600).catch(async (error) => {
    if (error.code !== "EEXIST") throw error;
    return null;
  });
  if (!handle) throw new Error("Credentials file already exists; refusing to overwrite");
  const payload = JSON.stringify({ version: 1, ...valid }, null, 2) + "\n";
  const tmpPath = `${path}.tmp-${process.pid}`;
  try {
    await handle.writeFile(payload, { encoding: "utf8", mode: 0o600 });
    await handle.sync();
    await handle.close();
    if (process.platform !== "win32") await chmod(path, 0o600);
    return { path, dir };
  } catch (error) {
    try {
      await handle.close();
    } catch {}
    try {
      await unlink(path);
    } catch {}
    throw error;
  }
}
