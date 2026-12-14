import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { BarcodeFormat, BarcodeScanner } from "@capacitor-mlkit/barcode-scanning";
import { KeychainAccess, SecureStorage } from "@aparajita/capacitor-secure-storage";
import type { MobilePairingService } from "./pairing";

/** Native-only storage: fail closed rather than using the plugin's web fallback. */
export const secureCredentials = {
  async get(key: string): Promise<string | null> {
    requireNative();
    const value = await SecureStorage.get(key);
    if (value === null || typeof value === "string") return value;
    throw new Error("Unexpected secure credential value.");
  },
  async set(key: string, value: string): Promise<void> {
    requireNative();
    await SecureStorage.set(key, value, true, false, KeychainAccess.whenUnlockedThisDeviceOnly);
  },
  async remove(key: string): Promise<void> {
    requireNative();
    await SecureStorage.remove(key);
  },
};

function requireNative(): void {
  if (!Capacitor.isNativePlatform()) throw new Error("This operation requires a native platform.");
}

/** Scan only an invitation for the configured host; exchange belongs to the shared service. */
export async function scanPairingQr(service: MobilePairingService, origin: string, deviceName: string): Promise<void> {
  requireNative();
  if (Capacitor.getPlatform() === "android") {
    const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
    if (!available) throw new Error("The Google barcode scanner module is unavailable on this device.");
  }
  const { barcodes } = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode] });
  const rawValue = barcodes[0]?.rawValue;
  if (!rawValue) return;
  const invite = new URL(rawValue);
  const host = new URL(invite.searchParams.get("url") ?? "");
  if (invite.protocol !== "pideck:" || invite.hostname !== "pair" || !/^\d{8}$/.test(invite.searchParams.get("code") ?? "") || host.origin !== new URL(origin).origin || host.protocol !== "https:" || host.username || host.password) {
    throw new Error("The invitation does not match the configured HTTPS service.");
  }
  await service.pair(rawValue, deviceName);
}

/** Reuse WebChat's history stack; shared service owns actual stream reconciliation. */
export async function installNativeLifecycleBridge(service?: MobilePairingService, onError: (error: unknown) => void = () => undefined): Promise<() => void> {
  if (!Capacitor.isNativePlatform()) return () => undefined;
  const appState = await App.addListener("appStateChange", ({ isActive }) => {
    if (!isActive) return;
    if (service) void service.resume().catch(onError);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  try {
    const back = await App.addListener("backButton", ({ canGoBack }) => {
      if (canGoBack) history.back();
    });
    return () => {
      void appState.remove().catch(onError);
      void back.remove().catch(onError);
    };
  } catch (error) {
    await appState.remove();
    throw error;
  }
}
