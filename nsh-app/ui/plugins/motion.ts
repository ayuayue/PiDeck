import { cleanup, computed, createAnimatedValue, Easing, effect, type TransformStep } from "nsh";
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

export interface CaretBox { x: number; y: number; h: number }

/** 极致打字动效：UI 线程原生 Spring 驱动平滑滑行主光标、击键缩放与柔和拖影。 */
export function smoothCaret(
  wb: Workbench,
  visible: () => boolean,
  initial: { x: number; y: number },
) {
  const active = computed(() => wb.plugins.level("typing") === "ultimate");
  const x = createAnimatedValue(initial.x);
  const y = createAnimatedValue(initial.y);
  const scaleX = createAnimatedValue(1);
  const scaleY = createAnimatedValue(1);
  const trailX = createAnimatedValue(initial.x);
  const trailY = createAnimatedValue(initial.y);
  const trailScaleX = createAnimatedValue(1);
  const trailScaleY = createAnimatedValue(1);
  const trailOpacity = createAnimatedValue(0);

  let positioned = false;
  let last: CaretBox | null = null;
  let latest: CaretBox | null = null;
  let stretchTimer: ReturnType<typeof setTimeout> | null = null;
  let trailFadeTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (stretchTimer) {
      clearTimeout(stretchTimer);
      stretchTimer = null;
    }
    if (trailFadeTimer) {
      clearTimeout(trailFadeTimer);
      trailFadeTimer = null;
    }
  };

  const snap = (box: CaretBox) => {
    const sy = Math.max(0.82, Math.min(1.25, (box.h - 2) / 20));
    const centeredY = box.y + (box.h - 20) / 2;
    positioned = true;
    last = { x: box.x, y: centeredY, h: box.h };
    x.set(box.x);
    y.set(centeredY);
    scaleY.set(sy);
    scaleX.set(1);
    trailX.set(box.x);
    trailY.set(centeredY);
    trailScaleY.set(sy);
    trailScaleX.set(1);
    trailOpacity.set(0);
  };

  const reset = () => {
    clearTimers();
    positioned = false;
    last = null;
    latest = null;
    scaleX.set(1);
    scaleY.set(1);
    trailScaleX.set(1);
    trailScaleY.set(1);
    trailOpacity.set(0);
  };

  effect(() => {
    if (!active()) {
      clearTimers();
      positioned = false;
      last = null;
      scaleX.set(1);
      scaleY.set(1);
      trailScaleX.set(1);
      trailScaleY.set(1);
      trailOpacity.set(0);
      return;
    }
    if (latest && !positioned) snap(latest);
  });

  effect(() => {
    if (!active()) return;
    if (!visible()) {
      void trailOpacity.timing(0, { duration: 100, easing });
    }
  });

  cleanup(clearTimers);

  function move(nextX: number, nextY: number, h: number) {
    const box = { x: nextX, y: nextY, h };
    latest = box;
    if (!active()) return;
    const sy = Math.max(0.82, Math.min(1.25, (h - 2) / 20));
    const centeredY = nextY + (h - 20) / 2;
    const prev = last;
    if (!positioned || !prev) {
      snap(box);
      return;
    }
    last = { x: nextX, y: centeredY, h };
    const dx = nextX - prev.x;
    const dy = centeredY - prev.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5) return;

    const isLineJump = Math.abs(dy) > 4;
    const isFarJump = Math.abs(dx) > 120 || Math.abs(dy) > 36;
    const mainSpring = isFarJump
      ? { stiffness: 340, damping: 32, mass: 0.95 }
      : { stiffness: 220, damping: 25, mass: 1.0 };

    // 主光标：UI 线程弹性滑行（连续击键保留速度动量，无停顿锯齿）
    void x.spring(nextX, mainSpring);
    void y.spring(centeredY, mainSpring);
    // 轻微击键弹性缩放，增强打字机触感
    const pulseX = !isLineJump && !isFarJump ? Math.min(1.5, 1.15 + Math.abs(dx) / 42) : 1.18;
    const pulseY = Math.min(1.3, sy * 1.06);
    void scaleX.timing(pulseX, { duration: 60, easing });
    void scaleY.timing(pulseY, { duration: 60, easing });

    // 柔和拖影：用更舒缓的弹簧紧随主光标，同输入行滑动时拉出微弱暖色尾迹；换行/远跳不横向拉扯
    const trailStretch = isLineJump || isFarJump ? 1 : Math.min(3.6, 1 + Math.min(Math.abs(dx), 64) / 12);
    const trailSpring = isFarJump
      ? { stiffness: 220, damping: 26, mass: 1.0 }
      : { stiffness: 115, damping: 19, mass: 1.0 };
    void trailX.spring(nextX, trailSpring);
    void trailY.spring(centeredY, trailSpring);
    void trailScaleX.spring(trailStretch, { stiffness: 220, damping: 20, mass: 0.85 });
    void trailScaleY.spring(sy, { stiffness: 220, damping: 24, mass: 0.9 });
    if (visible()) {
      void trailOpacity.timing(isLineJump || isFarJump ? 0.14 : 0.34, { duration: 50, easing });
    }

    if (stretchTimer) clearTimeout(stretchTimer);
    stretchTimer = setTimeout(() => {
      stretchTimer = null;
      if (!active()) return;
      void scaleX.spring(1, { stiffness: 280, damping: 23, mass: 0.85 });
      void scaleY.spring(sy, { stiffness: 280, damping: 24, mass: 0.85 });
      void trailScaleX.spring(1, { stiffness: 165, damping: 21, mass: 0.9 });
    }, 75);

    if (trailFadeTimer) clearTimeout(trailFadeTimer);
    trailFadeTimer = setTimeout(() => {
      trailFadeTimer = null;
      if (!active()) return;
      void trailOpacity.timing(0, { duration: 220, easing: Easing.out(Easing.cubic) });
    }, 125);
  }

  const caretTransform: TransformStep[] = [{ translateX: x }, { translateY: y }, { scaleX }, { scaleY }];
  const trailTransform: TransformStep[] = [
    { translateX: trailX },
    { translateY: trailY },
    { scaleX: trailScaleX },
    { scaleY: trailScaleY },
  ];

  return { active, move, reset, caretTransform, trailTransform, trailOpacity };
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
