import { createMobileService } from "@renderer/mobile";
import { normalizeSecureOrigin } from "@renderer/mobile/mobileConnection";
import { secureCredentials } from "./native";

export const savedOriginKey = "pideck.mobile.origin.v1";

export function desktopOrigin(input: string): string {
  const raw = input.trim();
  const target = normalizeSecureOrigin(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  const hostname = new URL(target).hostname.replace(/\.+$/, "");
  if (
    hostname === "localhost" || hostname.endsWith(".localhost") ||
    hostname === "[::1]" || hostname === "[::]" || hostname === "0.0.0.0" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname) || /^\[::ffff:(?:7f[\da-f]{2}:[\da-f]{1,4}|0:0)\]$/.test(hostname)
  ) {
    throw new Error("Mobile pairing requires a non-loopback desktop HTTPS address");
  }
  return target;
}

/** Use the WebView's unpatched fetch so both GET SSE and POST chat stream bytes. */
export function connectService(origin: string, onUnauthorized?: () => void) {
  return createMobileService({
    origin: desktopOrigin(origin),
    storage: secureCredentials,
    nativeFetch: (input, init) => globalThis.fetch(input, init),
    onUnauthorized,
  });
}

export async function loadSavedOrigin(): Promise<string | null> {
  const saved = await secureCredentials.get(savedOriginKey);
  if (!saved) return null;
  try {
    return desktopOrigin(normalizeSecureOrigin(saved));
  } catch {
    return null;
  }
}

export async function pairDesktop(origin: string, invitation: string, deviceName: string): Promise<void> {
  const target = desktopOrigin(origin);
  const service = connectService(target);
  try {
    await service.pair(invitation, deviceName);
    try {
      await secureCredentials.set(savedOriginKey, target);
    } catch (error) {
      await service.revoke();
      throw error;
    }
  } finally {
    service.dispose();
  }
}

export function clearSavedOrigin(): Promise<void> {
  return secureCredentials.remove(savedOriginKey);
}

function invitationUrl(invitation: string): URL {
  const invite = new URL(invitation);
  if (invite.protocol !== "pideck:" || invite.host !== "pair" || invite.username || invite.password || invite.pathname || invite.hash) throw new Error("Invalid mobile invitation");
  return invite;
}

/** Parse the origin without trusting or persisting a QR credential. The service validates the full invite. */
export function invitationOrigin(invitation: string): string {
  return desktopOrigin(normalizeSecureOrigin(invitationUrl(invitation).searchParams.get("url") ?? ""));
}

/** The eight-digit code a scanned invitation carries, validated before it reaches the form as a candidate. */
export function invitationCode(invitation: string): string {
  const params = invitationUrl(invitation).searchParams;
  const code = params.get("code") ?? "";
  if (params.size !== 2 || !params.get("url") || !/^\d{8}$/.test(code)) throw new Error("Invalid mobile invitation");
  return code;
}
