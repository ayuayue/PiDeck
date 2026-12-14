import { createMobileService } from "@renderer/mobile";
import { normalizeSecureOrigin } from "@renderer/mobile/mobileConnection";
import { secureCredentials } from "./native";

export const savedOriginKey = "pideck.mobile.origin.v1";

/** Use the WebView's unpatched fetch so both GET SSE and POST chat stream bytes. */
export function connectService(origin: string, onUnauthorized: () => void) {
  return createMobileService({
    origin: normalizeSecureOrigin(origin.trim()),
    storage: secureCredentials,
    nativeFetch: (input, init) => globalThis.fetch(input, init),
    onUnauthorized,
  });
}

/** Parse the origin without trusting or persisting a QR credential. The service validates the full invite. */
export function invitationOrigin(invitation: string): string {
  const invite = new URL(invitation);
  if (invite.protocol !== "pideck:" || invite.host !== "pair") throw new Error("Invalid mobile invitation");
  return normalizeSecureOrigin(invite.searchParams.get("url") ?? "");
}
