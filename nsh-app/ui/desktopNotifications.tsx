import { cleanup, effect, Notifications, platform } from "nsh";
import { currentWindow, Window, type WindowRef } from "nsh/desktop";
import { CARD_HEIGHT, CARD_WIDTH, NotificationCard } from "./NotificationCards";
import type { Destination, ToastItem } from "./notifications";
import { GAP, SPACE } from "./theme";
import type { Workbench } from "./workbench";

const PREFIX = "pideck:chat:";

/** 原生通知可能冷启动应用，ID 仅携带定位信息，绝不把通知正文解释为路径或指令。 */
export function notificationId(target: Destination) {
  return PREFIX + JSON.stringify([target.projectId, target.sessionId]);
}
export function notificationTarget(id: string): Destination | null {
  if (!id.startsWith(PREFIX)) return null;
  try {
    const pair: unknown = JSON.parse(id.slice(PREFIX.length));
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [projectId, sessionId] = pair;
    if (typeof projectId !== "string" || !projectId || !(sessionId === null || (typeof sessionId === "string" && sessionId))) return null;
    return { projectId, sessionId };
  } catch {
    return null;
  }
}

type SystemNotifications = Pick<typeof Notifications, "on" | "permission" | "requestPermission" | "show" | "close">;

/** 浮窗不能以主窗为父，否则 Windows 会一起最小化。 */
export function installDesktopNotifications(wb: Workbench, system: SystemNotifications = Notifications) {
  const main = currentWindow();
  const center = wb.notifications;
  const windows = new Map<number, WindowRef>();
  const native = new Map<number, string>();
  let pending: Destination | null = null;
  const activate = (target: Destination) => {
    main.show();
    main.focus();
    if (wb.status() === "ready") void wb.openNotification(target);
    else pending = target;
  };
  effect(() => {
    if (wb.status() !== "ready" || !pending) return;
    const target = pending;
    pending = null;
    void Promise.resolve().then(() => wb.openNotification(target));
  });
  const background = () => {
    const state = main.state();
    return !!state && (!state.focused || !state.visible || state.minimized);
  };
  function position(index: number) {
    const area = main.state()?.display?.visibleBounds;
    if (!area) return null;
    return {
      x: area.origin.x + area.size.width - CARD_WIDTH - SPACE.lg,
      y: area.origin.y + area.size.height - CARD_HEIGHT - SPACE.lg - index * (CARD_HEIGHT + GAP.related),
    };
  }
  function remove(id: number) {
    const popup = windows.get(id);
    if (popup) {
      windows.delete(id);
      popup.close();
      let index = 0;
      for (const other of windows.values()) {
        const origin = position(index++);
        if (origin) other.setBounds({ origin });
      }
    }
    const key = native.get(id);
    if (key) {
      native.delete(id);
      void system.close(key).catch(() => undefined);
    }
  }
  function closeAll() {
    for (const id of [...windows.keys(), ...native.keys()]) remove(id);
  }
  function popup(item: ToastItem, target: Destination) {
    const origin = position(windows.size);
    if (!origin || platform.os !== "windows") return false;
    try {
      const p = wb.plugins.active().palette;
      const ref = Window.open(() => <NotificationCard wb={wb} item={item} p={p} desktop activate={() => {
        activate(target);
        center.opened(item.id);
      }} />, {
        id: `notification-${item.id}`, title: "PiDeck", kind: "overlay", frame: "none", level: "floating",
        defaultSize: { width: CARD_WIDTH, height: CARD_HEIGHT }, defaultPosition: origin,
        focusable: false, activate: false, taskbar: false, resizable: false, movable: false,
        closeOnBlur: false, transparent: true, shadow: true, pointerEvents: "auto",
      });
      windows.set(item.id, ref);
      return true;
    } catch {
      return false;
    }
  }
  let listening = false;
  try {
    const stop = system.on("press", ({ id }) => {
      const target = notificationTarget(id);
      if (!target) return;
      for (const [serial, key] of native) if (key === id) center.opened(serial);
      activate(target);
    });
    listening = true;
    cleanup(stop);
  } catch {
    // 旧基座没有通知权限，仍可使用 Windows 浮窗。
  }
  function fallback(item: ToastItem, target: Destination) {
    if (item.preferSystem && popup(item, target)) return;
    main.requestAttention();
  }
  async function showNative(item: ToastItem, target: Destination) {
    const id = notificationId(target);
    native.set(item.id, id);
    try {
      const permission = await system.permission();
      if (!native.has(item.id) || !background()) return;
      const allowed = permission === "default" ? await system.requestPermission() : permission;
      if (!native.has(item.id) || !background()) return;
      if (allowed === "granted" && await system.show({ id, title: item.title, body: item.name || "PiDeck" })) {
        if (!native.has(item.id) && ![...native.values()].includes(id)) await system.close(id);
        return;
      }
    } catch {
      // 权限查询或发送异常时，和系统拒绝发送走同一回退路径。
    }
    if (native.delete(item.id) && background()) fallback(item, target);
  }
  center.connect({
    show(item) {
      if (!item.target || !background()) return;
      // 计划确认和授权仍优先使用 Windows 浮窗，避免重复弹出两种提醒。
      if (!item.preferSystem && popup(item, item.target)) return;
      if (listening) void showNative(item, item.target);
      else fallback(item, item.target);
    },
    remove,
  });
  cleanup(main.on("focusChange", ({ focused }) => { if (focused) closeAll(); }));
  cleanup(main.on("modeChange", ({ minimized }) => { if (!minimized && !background()) closeAll(); }));
  cleanup(main.on("close", closeAll));
  cleanup(() => { closeAll(); center.clear(); });
}
