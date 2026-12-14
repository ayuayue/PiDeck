import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { BarcodeFormat, BarcodeScanner } from "@capacitor-mlkit/barcode-scanning";
import { KeychainAccess, SecureStorage } from "@aparajita/capacitor-secure-storage";
import type { MobileService } from "@renderer/mobile";

/** Native-only storage: never fall back to localStorage or the plugin's web implementation. */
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

/** Camera use is user-initiated; a cancelled scan is not a successful pairing. */
export async function scanPairingQr(): Promise<string | undefined> {
  requireNative();
  if (Capacitor.getPlatform() === "android") {
    const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
    if (!available) throw new Error("The Google barcode scanner module is unavailable on this device.");
  }
  const { barcodes } = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode] });
  return barcodes[0]?.rawValue;
}

/** The shared service owns stream restarts; WebChat keeps its existing overlay/back stack. */
export async function installNativeLifecycleBridge(service: MobileService, onError: (error: unknown) => void): Promise<() => void> {
  requireNative();
  const appState = await App.addListener("appStateChange", ({ isActive }) => {
    if (!isActive) return;
    void service.resume().catch(onError);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  try {
    const back = await App.addListener("backButton", ({ canGoBack }) => {
      if (canGoBack) history.back();
      else void App.minimizeApp().catch(onError);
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
