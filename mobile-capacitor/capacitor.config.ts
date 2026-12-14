import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.pideck.mobile",
  appName: "PiDeck Mobile",
  webDir: "dist",
  // Local assets keep the native bridge available. The app's HTTP/SSE adapter
  // targets the configured PiDeck Web service without loading remote UI code.
  server: { hostname: "localhost", androidScheme: "http", iosScheme: "capacitor" },
  // Never let the native bridge or WebView echo plugin arguments/results into
  // logcat. SecureStorage carries the pairing token, so the platform-level
  // values below are explicit guards against a platform config re-enabling it.
  loggingBehavior: "none",
  plugins: {
    // Do not patch fetch: CapacitorHttp buffers POST responses and breaks chat streaming.
    CapacitorHttp: { enabled: false },
    CapacitorCookies: { enabled: false },
    MLKitBarcodeScanning: {
      // Native QR scanning is initiated only after an explicit user action.
    },
  },
  ios: {
    contentInset: "never",
    preferredContentMode: "mobile",
    loggingBehavior: "none",
  },
  android: {
    backgroundColor: "#ffffff",
    allowMixedContent: false,
    loggingBehavior: "none",
  },
};

export default config;
