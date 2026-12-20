import { createMobileService, type MobileConnectionRoute, type MobileService } from "@renderer/mobile";
import { parseConnections, serializeConnections, upsertConnection, type SavedConnection } from "@renderer/mobile/connectionRecords";
import { isPublicRelayBase, normalizeMobileServer, parseMobileInvitation } from "@renderer/mobile/mobileConnection";
import { androidRelayFetch, nativeLanFetch, secureCredentials } from "./native";

export const savedOriginKey = "pideck.mobile.origin.v1";
export const connectionsKey = "pideck.mobile.connections.v1";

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
export function connectService(origin: string, onUnauthorized?: () => void, onConnectionRoute?: (route: MobileConnectionRoute) => void) {
  const target = desktopOrigin(origin);
  return createMobileService({
    origin: target,
    relayFetch: isPublicRelayBase(target) ? undefined : androidRelayFetch?.(target),
    lanFetch: nativeLanFetch?.(),
    storage: secureCredentials,
    nativeFetch: (input, init) => globalThis.fetch(input, init),
    onUnauthorized,
    onConnectionRoute,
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

export async function loadConnections(): Promise<SavedConnection[]> {
  return parseConnections(await secureCredentials.get(connectionsKey));
}

async function writeConnections(records: SavedConnection[]): Promise<void> {
  await secureCredentials.set(connectionsKey, serializeConnections(records));
}

export async function rememberConnection(origin: string, label: string): Promise<void> {
  const target = desktopOrigin(origin);
  const records = upsertConnection(await loadConnections(), { origin: target, label, lastUsedAt: Date.now() });
  await writeConnections(records);
  await secureCredentials.set(savedOriginKey, target);
}

export async function activateConnection(origin: string): Promise<void> {
  const target = desktopOrigin(origin);
  const current = (await loadConnections()).find((row) => row.origin === target);
  if (!current) throw new Error("Unknown saved connection");
  await rememberConnection(target, current.label);
}

export async function touchConnection(origin: string): Promise<void> {
  const target = desktopOrigin(origin);
  const current = (await loadConnections()).find((row) => row.origin === target);
  await rememberConnection(target, current?.label ?? "");
}

export async function forgetConnection(origin: string, service?: MobileService, localOnly = false): Promise<void> {
  const target = desktopOrigin(origin);
  const current = service ?? connectService(target);
  try {
    if (localOnly) await current.forget();
    else {
      try {
        if (!service && !(await current.restore())) await current.forget();
        else await current.revoke();
      } catch {
        await current.forget();
      }
    }
  } finally {
    if (!service) current.dispose();
  }
  await removeConnection(target);
}

export async function removeConnection(origin: string): Promise<void> {
  const target = desktopOrigin(origin);
  await writeConnections((await loadConnections()).filter((row) => row.origin !== target));
  if ((await loadSavedOrigin()) === target) await clearSavedOrigin();
}

export async function pairDesktop(origin: string, invitation: string, deviceName: string): Promise<void> {
  const target = desktopOrigin(origin);
  const service = connectService(target);
  try {
    const paired = await service.pair(invitation, deviceName);
    try {
      await rememberConnection(target, paired?.hostName ?? "");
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
