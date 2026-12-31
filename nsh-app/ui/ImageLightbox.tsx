import { tr } from "./i18n";
import { cleanup, Clipboard, effect, Image, keymap, linkedSignal, Overlay, Scroll, signal, Text, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import { Icon } from "./icon";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from "nsh-icon-lucide";
import { GAP, LAYOUT, SPACE, DARK, EASE_OUT, FONT_MONO, FONT_SANS, TYPE, RADIUS, type Palette } from "./theme";
import type { LightboxImageItem, Workbench } from "./workbench";
import { saveLightboxImage } from "./imageSave";
import { ClickImage } from "./ClickImage";
import { tip } from "./widgets";

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;
const imageBounds = { width: 720, height: 480, maxWidth: "100%", maxHeight: "100%" } as const;

function clampZoom(value: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(value * 100) / 100));
}

function onDarkIconColor(p: Palette): string {
  // Icon 颜色由 theme cssVars 决定：浅色主题下 p.paper 为纯白，暗色主题下 p.inkStrong 为近白，
  // 确保灯箱深色遮罩上的图标在全部主题下均具备高对比度。
  return p === DARK || p.paper === DARK.paper ? p.inkStrong : p.paper;
}

function LightboxToolButton(props: {
  p: Palette;
  icon: any;
  label: string;
  tipText: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <View
      role="button"
      focusable={!props.disabled}
      accessible
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: !!props.disabled }}
      tooltip={tip(props.p, props.tipText)}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        width: 30,
        height: 30,
        borderRadius: 7,
        alignItems: "center",
        justifyContent: "center",
        opacity: props.disabled ? 0.35 : 1,
        ...EASE_OUT,
      }}
      hoverStyle={props.disabled ? undefined : { backgroundColor: "rgba(255,255,255,0.14)" }}
      activeStyle={props.disabled ? undefined : { backgroundColor: "rgba(255,255,255,0.22)" }}
    >
      <Icon icon={props.icon} size={15} style={{ color: onDarkIconColor(props.p) }} />
    </View>
  );
}

/**
 * 独立可控的图片灯箱视图：支持缩放（25%–400%）、多图切换、ESC 关闭、复制、保存与打开原图。
 */
export function ImageLightboxView(props: {
  p: Palette;
  images: () => LightboxImageItem[];
  index: () => number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
  onCopy?: (item: LightboxImageItem) => Promise<void>;
  onSave?: (item: LightboxImageItem) => Promise<string | null>;
  onOpenExternal?: (item: LightboxImageItem) => Promise<void>;
  onNotice?: (text: string, tone?: "info" | "danger" | "success") => void;
}) {
  const p = props.p;
  const saving = signal(false);
  const actionNotice = signal("");
  const notify = (text: string, tone?: "info" | "danger" | "success") => {
    actionNotice.set(text);
    props.onNotice?.(text, tone);
  };
  const zoom = linkedSignal(() => {
    void props.index();
    return 1;
  });
  const current = () => {
    const list = props.images();
    if (!list.length) return null;
    const idx = Math.max(0, Math.min(list.length - 1, props.index()));
    return list[idx] ?? null;
  };
  const count = () => props.images().length;
  const hasPrev = () => count() > 1 && props.index() > 0;
  const hasNext = () => count() > 1 && props.index() < count() - 1;

  const zoomIn = () => zoom.set(clampZoom(zoom() + ZOOM_STEP));
  const zoomOut = () => zoom.set(clampZoom(zoom() - ZOOM_STEP));
  const resetZoom = () => zoom.set(1);

  const stepImage = (delta: number) => {
    const total = count();
    if (total <= 1) return;
    const next = (props.index() + delta + total) % total;
    zoom.set(1);
    props.onIndexChange(next);
  };

  const handleCopy = async () => {
    const item = current();
    if (!item?.src) return;
    if (props.onCopy) {
      await props.onCopy(item);
      return;
    }
    try {
      if (item.src.startsWith("data:")) {
        await Clipboard.writeImage(item.src);
        notify(tr("已复制图片到剪贴板"), "success");
        return;
      }
      await Clipboard.writeText(item.path || item.rawSrc || item.src);
      notify(tr("已复制图片地址"), "success");
    } catch {
      try {
        await Clipboard.writeText(item.path || item.rawSrc || item.src);
        notify(tr("已复制图片地址"), "success");
      } catch {
        notify(tr("复制图片失败"), "danger");
      }
    }
  };

  const handleSave = async () => {
    const item = current();
    if (!item?.src || saving()) return;
    saving.set(true);
    actionNotice.set("");
    try {
      const path = await (props.onSave ?? saveLightboxImage)(item);
      if (path) notify(tr("已保存图片"), "success");
    } catch (error) {
      notify(tr("保存图片失败：%{error}", { error: error instanceof Error ? error.message : String(error) }), "danger");
    } finally {
      saving.set(false);
    }
  };

  // 灯箱挂载期间绑定键盘快捷键（Esc / 左右切图 / 缩放）
  const unbind = keymap.bind(
    {
      escape: () => props.onClose(),
      left: () => {
        if (count() > 1) stepImage(-1);
      },
      right: () => {
        if (count() > 1) stepImage(1);
      },
      "=": () => zoomIn(),
      "mod+=": () => zoomIn(),
      "-": () => zoomOut(),
      "mod+-": () => zoomOut(),
      "0": () => resetZoom(),
      "mod+0": () => resetZoom(),
    },
    { when: "always", overFocused: true },
  );
  cleanup(() => {
    unbind();
  });

  const titleText = () => {
    const item = current();
    if (!item) return tr("图片预览");
    return item.name || item.alt || item.path || tr("图片预览");
  };

  const zoomPercent = () => `${Math.round(zoom() * 100)}%`;

  return (
    <Overlay
      onCancel={props.onClose}
      onPressOutside={props.onClose}
      // 系统标题栏即使被 Overlay 遮住仍参与非客户区命中，工具栏必须在其下方。
      style={{ top: Math.max(LAYOUT.titleBarHeight, currentWindow().titleBar().height), bottom: 0, left: 0, right: 0 }}
    >
      <View
        style={{
          flex: 1,
          flexDirection: "column",
          backgroundColor: "rgba(9, 11, 16, 0.88)",
        }}
      >
        {/* 顶部悬浮工具栏 */}
        <View
          style={{
            height: 52,
            flexShrink: 0,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: SPACE.lg,
            gap: GAP.group,
            backgroundColor: "rgba(15, 17, 23, 0.72)",
            borderBottomWidth: 1,
            borderBottomColor: "rgba(255,255,255,0.08)",
          }}
        >
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.related }}>
            <Text
              style={{
                flexShrink: 1,
                fontSize: 13,
                lineHeight: 18,
                fontWeight: 500,
                color: "#f8fafc",
                fontFamily: FONT_SANS,
                numberOfLines: 1,
              }}
            >
              {titleText()}
            </Text>
            <If when={count() > 1}>
              <View
                style={{
                  paddingHorizontal: SPACE.sm,
                  paddingVertical: SPACE.xs,
                  borderRadius: 999,
                  backgroundColor: "rgba(255,255,255,0.12)",
                  flexShrink: 0,
                }}
              >
                <Text
                  style={{
                    fontSize: 11,
                    lineHeight: 15,
                    color: "#e2e8f0",
                    fontFamily: FONT_MONO,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`${props.index() + 1} / ${count()}`}
                </Text>
              </View>
            </If>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
            <LightboxToolButton
              p={p}
              icon={ZoomOut}
              label={tr("缩小图片")}
              tipText={tr("缩小 (-)")}
              disabled={zoom() <= MIN_ZOOM}
              onPress={zoomOut}
            />
            <View
              role="button"
              focusable
              accessible
              accessibilityLabel={tr("缩放比例 %{percent}", { percent: zoomPercent() })}
              tooltip={tip(p, tr("点击重置为 100% (0)"))}
              onPress={resetZoom}
              style={{
                minWidth: 48,
                height: 28,
                paddingHorizontal: SPACE.sm,
                borderRadius: 6,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "rgba(255,255,255,0.08)",
                ...EASE_OUT,
              }}
              hoverStyle={{ backgroundColor: "rgba(255,255,255,0.16)" }}
            >
              <Text
                style={{
                  fontSize: 11.5,
                  lineHeight: 16,
                  fontWeight: 600,
                  color: "#f8fafc",
                  fontFamily: FONT_MONO,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {zoomPercent()}
              </Text>
            </View>
            <LightboxToolButton
              p={p}
              icon={ZoomIn}
              label={tr("放大图片")}
              tipText={tr("放大 (+)")}
              disabled={zoom() >= MAX_ZOOM}
              onPress={zoomIn}
            />
            <LightboxToolButton
              p={p}
              icon={RotateCcw}
              label={tr("重置缩放")}
              tipText={tr("重置缩放 (0)")}
              disabled={zoom() === 1}
              onPress={resetZoom}
            />

            <View style={{ width: 1, height: 16, backgroundColor: "rgba(255,255,255,0.14)", marginHorizontal: SPACE.xs }} />

            <LightboxToolButton
              p={p}
              icon={Copy}
              label={tr("复制图片")}
              tipText={tr("复制图片")}
              disabled={!current()?.src}
              onPress={() => void handleCopy()}
            />
            <LightboxToolButton
              p={p}
              icon={Download}
              label={tr("保存图片")}
              tipText={saving() ? tr("正在保存图片…") : tr("保存图片…")}
              disabled={!current()?.src || saving()}
              onPress={() => void handleSave()}
            />
            <If when={!!props.onOpenExternal}>
              <LightboxToolButton
                p={p}
                icon={ExternalLink}
                label={tr("打开原图")}
                tipText={tr("用系统应用打开原图")}
                disabled={!current()?.src}
                onPress={() => {
                  const item = current();
                  if (item?.src) void props.onOpenExternal?.(item);
                }}
              />
            </If>

            <View style={{ width: 1, height: 16, backgroundColor: "rgba(255,255,255,0.14)", marginHorizontal: SPACE.xs }} />

            <LightboxToolButton
              p={p}
              icon={X}
              label={tr("关闭图片预览")}
              tipText={tr("关闭 (Esc)")}
              onPress={props.onClose}
            />
          </View>
        </View>

        {/* 中央大图区 */}
        <View style={{ flex: 1, minHeight: 0, position: "relative" }}>
          <Scroll style={{ flex: 1, minHeight: 0 }}>
            <View
              style={{
                flex: 1,
                minHeight: 460,
                padding: SPACE.gutter,
                alignItems: "center",
                justifyContent: "center",
                position: "relative",
              }}
            >
              {/* 独立背景遮罩层，避免点击图片本体因冒泡误触发关闭 */}
              <View
                onPress={props.onClose}
                style={{
                  position: "absolute",
                  top: 0,
                  right: 0,
                  bottom: 0,
                  left: 0,
                }}
              />
              <If
                when={current()?.src ? current() : null}
                else={
                  <Text style={{ color: DARK.inkStrong, fontSize: TYPE.control }}>
                    {current()?.pendingProject === undefined ? tr("无法加载图片") : tr("正在加载图片…")}
                  </Text>
                }
              >
                {(item) => (
                  <View
                    style={{
                      alignItems: "center",
                      justifyContent: "center",
                      transform: `scale(${zoom()})`,
                      ...EASE_OUT,
                    }}
                  >
                    <If when={item().marker} else={
                      <Image src={item().src} accessibilityLabel={item().alt || item().name || tr("图片预览")}
                        style={{ ...imageBounds, objectFit: "contain", borderRadius: RADIUS.control }} />
                    }>
                      {(marker) => <View style={imageBounds}>
                        <ClickImage src={item().src} marker={marker()} label={tr("点击落点预览")} />
                      </View>}
                    </If>
                  </View>
                )}
              </If>
            </View>
          </Scroll>

          <If when={!!actionNotice()}>
            <View style={{
              position: "absolute", bottom: SPACE.lg, alignSelf: "center", maxWidth: "90%",
              padding: SPACE.sm, borderRadius: RADIUS.control, backgroundColor: "rgba(15,17,23,0.92)",
            }}>
              <Text style={{ fontSize: TYPE.control, lineHeight: 18, color: "#f8fafc", fontFamily: FONT_SANS }}>
                {actionNotice()}
              </Text>
            </View>
          </If>

          {/* 左右切图按钮 */}
          <If when={count() > 1}>
            <>
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel={tr("上一张图片")}
                tooltip={tip(p, hasPrev() ? tr("上一张 (←)") : tr("循环到最后一张 (←)"))}
                onPress={() => stepImage(-1)}
                style={{
                  position: "absolute",
                  left: 16,
                  top: "50%",
                  marginTop: -SPACE.panel,
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: "rgba(15, 17, 23, 0.72)",
                  borderWidth: 1,
                  borderColor: "rgba(255,255,255,0.16)",
                  ...EASE_OUT,
                }}
                hoverStyle={{ backgroundColor: "rgba(255,255,255,0.18)" }}
              >
                <Icon icon={ChevronLeft} size={20} style={{ color: onDarkIconColor(p) }} />
              </View>
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel={tr("下一张图片")}
                tooltip={tip(p, hasNext() ? tr("下一张 (→)") : tr("循环到第一张 (→)"))}
                onPress={() => stepImage(1)}
                style={{
                  position: "absolute",
                  right: 16,
                  top: "50%",
                  marginTop: -SPACE.panel,
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: "rgba(15, 17, 23, 0.72)",
                  borderWidth: 1,
                  borderColor: "rgba(255,255,255,0.16)",
                  ...EASE_OUT,
                }}
                hoverStyle={{ backgroundColor: "rgba(255,255,255,0.18)" }}
              >
                <Icon icon={ChevronRight} size={20} style={{ color: onDarkIconColor(p) }} />
              </View>
            </>
          </If>
        </View>

        {/* 多图缩略图切换条 */}
        <If when={count() > 1}>
          <View
            style={{
              height: 68,
              flexShrink: 0,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: GAP.related,
              paddingHorizontal: SPACE.lg,
              backgroundColor: "rgba(15, 17, 23, 0.72)",
              borderTopWidth: 1,
              borderTopColor: "rgba(255,255,255,0.08)",
            }}
          >
            <Each of={props.images()} key={(item, idx) => `${idx}-${item.rawSrc ?? item.name ?? item.src.slice(0, 32)}`}>
              {(getItem, idx) => {
                const active = () => props.index() === idx();
                return (
                  <View
                    role="button"
                    focusable
                    accessible
                    accessibilityLabel={tr("切换到第 %{count} 张图片", { count: idx() + 1 })}
                    onPress={() => props.onIndexChange(idx())}
                    style={{
                      width: 52,
                      height: 44,
                      borderRadius: 7,
                      overflow: "hidden",
                      borderWidth: active() ? 2 : 1,
                      alignItems: "center",
                      justifyContent: "center",
                      borderColor: active() ? "#60a5fa" : "rgba(255,255,255,0.18)",
                      opacity: active() ? 1 : 0.65,
                      ...EASE_OUT,
                    }}
                    hoverStyle={{ opacity: 1 }}
                  >
                    <If when={!!getItem().src} else={<Text style={{ color: DARK.inkStrong, fontSize: TYPE.caption }}>{String(idx() + 1)}</Text>}>
                      <Image src={getItem().src} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>
    </Overlay>
  );
}

/** 绑定到全局 Workbench 的图片灯箱浮层。 */
export function ImageLightbox(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const unregister = wb.registerLightboxHost();
  cleanup(() => unregister());
  const loading = new WeakSet<LightboxImageItem>();
  effect(() => {
    const images = wb.lightbox.images();
    const index = wb.lightbox.index();
    const count = images.length;
    if (!count) return;
    for (const i of [index, (index + 1) % count, (index + count - 1) % count]) {
      const item = images[i];
      if (item?.pendingProject === undefined || !item.rawSrc || loading.has(item)) continue;
      loading.add(item);
      const project = item.pendingProject;
      const request = project === wb.selectedProjectId() ? wb.readLocalImage(item.rawSrc) : Promise.resolve(null);
      void request.then(data => {
        // 关闭、重开或切换项目后，旧请求不能替换新灯箱中的同序号图片。
        const latest = wb.lightbox.images();
        if (latest[i] !== item) return;
        const next = latest.slice();
        next[i] = data && project === wb.selectedProjectId()
          ? { ...item, pendingProject: undefined, src: data.dataUrl, path: data.path, name: item.name || data.name }
          : { ...item, pendingProject: undefined };
        wb.lightbox.images.set(next);
      });
    }
  });
  return (
    <If when={wb.lightbox.images().length > 0}>
      {() => (
        <ImageLightboxView
          p={props.p}
          images={wb.lightbox.images}
          index={wb.lightbox.index}
          onIndexChange={(next) => wb.lightbox.index.set(next)}
          onClose={() => wb.closeImageLightbox()}
          onOpenExternal={(item) => wb.openImageExternal(item)}
          onNotice={(text, tone) => wb.showToast(text, tone)}
        />
      )}
    </If>
  );
}
