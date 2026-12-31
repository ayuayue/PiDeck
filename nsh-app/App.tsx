import { mount, View } from "nsh";
import { windowTransition } from "./ui/plugins/motion";
import { currentWindow, Window } from "nsh/desktop";
import { installDesktopNotifications } from "./ui/desktopNotifications";
import { installDesktopTray } from "./ui/desktopTray";
import { LAYOUT } from "./ui/spacing";
import { AppShell } from "./ui/AppShell";
import { createWorkbench } from "./ui/workbench";

function App() {
  const wb = createWorkbench();
  const tray = installDesktopTray(wb);
  const opacity = windowTransition(wb, {
    shouldHideOnClose: () => tray.shouldHideOnClose(),
    onHide: () => tray.hideMainWindow(),
  });
  installDesktopNotifications(wb);
  wb.refresh();
  // 启动刷新已包含发现；只在回到窗口时更新 ACP，避免重置其他偏好或编辑中的草稿。
  let lastScan = Date.now();
  currentWindow().on("focusChange", async ({ focused }) => {
    const current = wb.settings();
    if (!focused || !current?.settings.acpEnabled || Date.now() - lastScan < 15_000) return;
    lastScan = Date.now();
    const next = await wb.api.settingsGet().catch(() => null);
    if (next && wb.settings() === current) {
      wb.settings.set({
        ...current, acp: next.acp, presets: next.presets,
        settings: { ...current.settings, acpToolCount: next.settings.acpToolCount,
          defaultBackend: next.settings.defaultBackend, defaultAcpToolId: next.settings.defaultAcpToolId },
      });
    }
  });
  return <View style={{ flex: 1, opacity }}><AppShell wb={wb} /></View>;
}

mount(() => (
  <Window
    id="main"
    closeOnPress={false}
    defaultSize={{ width: 1440, height: 900 }}
    minSize={{ width: 1040, height: 640 }}
    titleBar={{ style: "hidden", height: LAYOUT.titleBarHeight }}
  >
    <App />
  </Window>
));