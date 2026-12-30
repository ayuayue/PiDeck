import { cleanup, createAnimatedValue, Easing, effect } from "nsh";
import { currentWindow } from "nsh/desktop";
import type { Workbench } from "../workbench";
import { durations, type MotionLevel } from "./registry";

const easing = Easing.out(Easing.quad);

/** A single UI-thread value per surface; rapid changes replace rather than queue animations. */
export function tabTransition(wb: Workbench, key: () => string | null) {
  const opacity = createAnimatedValue(1);
  let previous = key();
  effect(() => {
    const next = key();
    const level = wb.plugins.level("tab");
    const changed = next !== previous;
    previous = next;
    if (level === "off") opacity.set(1);
    else if (changed) {
      opacity.set(level === "ultimate" ? 0.32 : 0.74);
      void opacity.timing(1, { duration: durations[level].tab, easing });
    }
  });
  cleanup(() => opacity.set(1));
  return opacity;
}

export function typingFeedback(wb: Workbench) {
  const opacity = createAnimatedValue(0);
  effect(() => { if (wb.plugins.level("typing") === "off") opacity.set(0); });
  cleanup(() => opacity.set(0));
  function pulse() {
    const level = wb.plugins.level("typing");
    if (level === "off") return;
    opacity.set(level === "ultimate" ? 1 : 0.55);
    void opacity.timing(0, { duration: durations[level].typing, easing });
  }
  return { opacity, pulse };
}

export function dialogAnimation(wb: Workbench) {
  const level = wb.plugins.level("window");
  return level === "off" ? "none" : level === "ultimate" ? "slide" : "fade";
}

export interface WindowTransitionOptions {
  /** 返回 true 时拦截普通关闭按钮，改为隐藏窗口到托盘（系统退出不受影响）。 */
  shouldHideOnClose?: () => boolean;
  /** 拦截关闭后执行的隐藏回调，默认隐藏当前窗口。 */
  onHide?: () => void;
}

/** Never depend on animation completion to exit: a minimized window may stop drawing. */
export function windowTransition(wb: Workbench, options?: WindowTransitionOptions) {
  const win = currentWindow();
  const opacity = createAnimatedValue(1);
  let opened = false;
  let closing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    win.close();
  };
  effect(() => {
    if (!wb.plugins.ready() || closing) return;
    const level = wb.plugins.level("window");
    if (!opened && level !== "off") {
      opacity.set(level === "ultimate" ? 0.18 : 0.64);
      void opacity.timing(1, { duration: durations[level].window, easing });
    } else if (level === "off") opacity.set(1);
    opened = true;
  });
  cleanup(() => { if (timer !== undefined) clearTimeout(timer); });
  function requestClose(system: boolean) {
    if (!system && options?.shouldHideOnClose?.()) {
      if (options.onHide) options.onHide();
      else win.hide();
      return;
    }
    if (closing && !system) return;
    closing = true;
    const level: MotionLevel = system || !opened ? "off" : wb.plugins.level("window");
    if (level === "off") return finish();
    const duration = durations[level].window;
    timer = setTimeout(finish, duration);
    void opacity.timing(level === "ultimate" ? 0 : 0.24, { duration, easing });
  }
  cleanup(win.on("closePress", ({ reason }) => requestClose(reason === "system")));
  return opacity;
}
