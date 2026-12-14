import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.pideck.mobile",
  appName: "PiDeck Mobile",
  webDir: "dist",
  // Local assets keep the native bridge available. The app's HTTP/SSE adapter
  // targets the configured PiDeck Web service without loading remote UI code.
  plugins: {
    MLKitBarcodeScanning: {
      // Native QR scanning is initiated only after an explicit user action.
    },
  },
  ios: {
    contentInset: "never",
    preferredContentMode: "mobile",
  },
  android: {
    backgroundColor: "#ffffff",
    allowMixedContent: false,
  },
};

export default config;
