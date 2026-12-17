import { createMobileService } from "@renderer/mobile";
import { isPublicRelayBase, normalizeMobileServer, parseMobileInvitation } from "@renderer/mobile/mobileConnection";
import { androidRelayFetch, secureCredentials } from "./native";

export const savedOriginKey = "pideck.mobile.origin.v1";

export function desktopOrigin(input: string): string {
  const raw = input.trim();
  const target = normalizeMobileServer(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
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
  const target = desktopOrigin(origin);
  return createMobileService({
    origin: target,
    relayFetch: isPublicRelayBase(target) ? undefined : androidRelayFetch?.(target),
    storage: secureCredentials,
    nativeFetch: (input, init) => globalThis.fetch(input, init),
    onUnauthorized,
  });
}

export async function loadSavedOrigin(): Promise<string | null> {
  const saved = await secureCredentials.get(savedOriginKey);
  if (!saved) return null;
  try {
    return desktopOrigin(saved);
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
      // The desktop already issued a credential. Drop it locally as well so a failed origin write
      // cannot leave an orphaned device that blocks the next scan; forget() is the offline fallback.
      await service.revoke().catch(() => service.forget().catch(() => undefined));
      throw error;
    }
  } finally {
    service.dispose();
  }
}

export function clearSavedOrigin(): Promise<void> {
  return secureCredentials.remove(savedOriginKey);
}

export function scannedInvitation(input: string) {
  const { origin, code } = parseMobileInvitation(input);
  return { origin: desktopOrigin(origin), code };
}
