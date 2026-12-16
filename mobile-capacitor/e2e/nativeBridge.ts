export function nativeBridge(platform: "android" | "ios") {
  const storage = new Map<string, string>();
  const listeners = new Map<string, (event: object) => void>();
  const headers = (name: string, methods: string[]) => ({ name, methods: [
    ...methods.map((method) => ({ name: method, rtype: "promise" })),
    { name: "addListener", rtype: "callback" }, { name: "removeListener", rtype: "promise" },
  ] });
  Object.assign(window, {
    ...(platform === "android" ? {androidBridge: {}} : {webkit: {messageHandlers: {bridge: {}}}}),
    Capacitor: {
      PluginHeaders: [headers("AppUpdater", ["getInfo", "downloadAndInstall", "openStore"]), headers("CapacitorHttp", ["get"]), headers("App", ["minimizeApp"]), headers("BarcodeScanner", ["isSupported", "checkPermissions", "startScan", "stopScan"]),
        headers("SecureStorage", ["internalGetItem", "internalSetItem", "internalRemoveItem"])],
      nativeCallback(plugin: string, method: string, options: { eventName: string }, callback: (event: object) => void) {
        if (method !== "addListener") throw new Error(method);
        const id = `${plugin}:${options.eventName}:${crypto.randomUUID()}`;
        listeners.set(id, callback);
        return id;
      },
      async nativePromise(plugin: string, method: string, options: Record<string, string>) {
        if (method === "removeListener") return listeners.delete(options.callbackId);
        switch (`${plugin}.${method}`) {
          case "AppUpdater.getInfo": return { platform, appId: "com.pideck.mobile", versionName: "1.0.4", versionCode: 5, installPackagesAllowed: true };
          case "CapacitorHttp.get": {
            const feed = new URL(options.url);
            if (feed.protocol !== "https:" || JSON.stringify(options).toLowerCase().includes("authorization")) throw Error("Bad update request");
            const checks = Number(sessionStorage.getItem("checks") ?? 0) + 1;
            sessionStorage.setItem("checks", String(checks));
            if (feed.hostname === "github.com") return {status: 302, headers: { Location: "https://release-assets.githubusercontent.com/manifest" }};
            if (feed.hostname !== "release-assets.githubusercontent.com") throw Error("Wrong update host");
            return {status: 200, headers: {}, data: {schema: 1, appId: "com.pideck.mobile",
              android: { versionCode: 6, versionName: "1.0.5", sha256: "a".repeat(64), size: 1024, url: "https://github.com/ayuayue/PiDeck/releases/download/test/test.apk" },
              ios: { versionName: "1.0.5", route: "app-store", url: "https://apps.apple.com/app/id123456789" },
            }};
          }
          case "AppUpdater.openStore": sessionStorage.setItem("store", options.url); return {opened: true};
          case "AppUpdater.downloadAndInstall": sessionStorage.setItem("installer", JSON.stringify(options)); return {status: "installer-opened"};
          case "SecureStorage.internalGetItem": return { data: storage.get(options.prefixedKey) ?? null };
          case "SecureStorage.internalSetItem": storage.set(options.prefixedKey, options.data); return;
          case "SecureStorage.internalRemoveItem": return { success: storage.delete(options.prefixedKey) };
          case "BarcodeScanner.isSupported": return { supported: true };
          case "BarcodeScanner.checkPermissions": return { camera: "granted" };
          case "BarcodeScanner.startScan": document.body.dataset.camera = "on"; return;
          case "BarcodeScanner.stopScan": delete document.body.dataset.camera; return;
          case "App.minimizeApp": document.body.dataset.minimized = "yes"; return;
          default: throw new Error(`${plugin}.${method}`);
        }
      },
    },
  });
  window.addEventListener("mock-native", (event) => {
    const { name, data } = (event as CustomEvent).detail;
    const callbacks = [...listeners].filter(([id]) => id.startsWith(`${name}:`));
    document.body.dataset.delivered = String(callbacks.length);
    for (const [, callback] of callbacks) callback(data);
  });
}
