import { createMobileService } from "@renderer/mobile";
import { normalizeSecureOrigin } from "@renderer/mobile/mobileConnection";
import { secureCredentials } from "./native";

export const savedOriginKey = "pideck.mobile.origin.v1";

/** Use the WebView's unpatched fetch so both GET SSE and POST chat stream bytes. */
export function connectService(origin: string, onUnauthorized?: () => void) {
  return createMobileService({
    origin: normalizeSecureOrigin(origin.trim()),
    storage: secureCredentials,
    nativeFetch: (input, init) => globalThis.fetch(input, init),
    onUnauthorized,
  });
}

export async function loadSavedOrigin(): Promise<string | null> {
  const saved = await secureCredentials.get(savedOriginKey);
  return saved ? normalizeSecureOrigin(saved) : null;
}

export async function pairDesktop(origin: string, invitation: string, deviceName: string): Promise<void> {
  const target = normalizeSecureOrigin(origin.trim());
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

/** Parse the origin without trusting or persisting a QR credential. The service validates the full invite. */
export function invitationOrigin(invitation: string): string {
  const invite = new URL(invitation);
  if (invite.protocol !== "pideck:" || invite.host !== "pair") throw new Error("Invalid mobile invitation");
  return normalizeSecureOrigin(invite.searchParams.get("url") ?? "");
}
