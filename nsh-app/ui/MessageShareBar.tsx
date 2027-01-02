import { cleanup, Clipboard, Image, keymap, linkedSignal, Scroll, signal, Text, View } from "nsh";
import { Dialog, Menu, MenuItem, MenuSeparator } from "nsh/base";
import { ChevronLeft, ChevronRight, Copy, Download, FileText, Image as ImageIcon, Share2, Square, SquareCheck, X } from "nsh-icon-lucide";
import { tr } from "./i18n";
import { Icon } from "./icon";
import { saveLightboxImage } from "./imageSave";
import { shareImages, shareMessages, shareText, type ShareImage } from "./messageShare";
import { dialogAnimation } from "./plugins/motion";
import { Btn } from "./SettingsControls";
import { CONTROL, GAP, LAYOUT, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import type { TimelineEntry } from "./timelineModel";
import { IconButton, tip } from "./widgets";
import type { Workbench } from "./workbench";

const formats = ["图片", "Markdown", "纯文本"] as const;
type Format = typeof formats[number];
const formatLabel = (format: Format) => format === "图片" ? tr("生成分享图片") : tr("复制%{format}", { format: tr(format) });

export function createShareSelection(context: () => string, entries: () => TimelineEntry[], wb: Workbench, p: Palette) {
  // 单条分享不进入勾选模式；多选取消最后一条时仍可继续勾选。
  const keys = linkedSignal<Set<string> | null>(() => { void context(); return null; });
  const preview = linkedSignal<ShareImage[] | null>(() => { void context(); return null; });
  const busy = signal(false);
  let disposed = false;
  cleanup(() => { disposed = true; });
  const clear = () => keys.set(null);
  const send = async (format: Format, key?: string) => {
    const selection = keys();
    const selected = key === undefined ? selection : new Set([key]);
    if (busy() || !selected?.size) return;
    const messages = shareMessages(entries(), selected);
    if (messages.length !== selected.size) {
      wb.showToast(tr("所选消息已变化，请重新选择"), "danger");
      clear();
      return;
    }
    const session = context();
    const current = () => !disposed && session === context() && selection === keys();
    busy.set(true);
    try {
      if (format === "图片") {
        const images = await shareImages(messages, p);
        if (current()) preview.set(images);
      } else if (!await wb.copyText(shareText(messages, format === "Markdown"), tr("已复制%{format}", { format: tr(format) }))) return;
      if (current()) clear();
    } catch (error) {
      if (current()) wb.showToast(tr("分享失败：%{error}", { error: error instanceof Error ? error.message : String(error) }), "danger");
    } finally {
      if (!disposed) busy.set(false);
    }
  };
  return {
    keys, clear, busy, send, preview,
    toggle(key: string) {
      const next = new Set(keys());
      if (!next.delete(key)) next.add(key);
      keys.set(next);
    },
  };
}

type Selection = ReturnType<typeof createShareSelection>;

export function ShareAction(props: { p: Palette; selection: Selection; entry: TimelineEntry; index: number }) {
  const { p, selection } = props;
  const menuOpen = signal(false);
  const key = () => props.entry.renderKey;
  const checked = () => selection.keys()?.has(key()) ?? false;
  const title = () => checked() ? tr("取消选择") : tr("加入分享");
  const button = { width: CONTROL.sm, height: CONTROL.sm, borderRadius: RADIUS.xs, alignItems: "center", justifyContent: "center" } as const;
  const option = (label: string, icon: string, onSelect: () => void) => (
    <MenuItem accessibilityLabel={label} onSelect={onSelect}
      style={{ minHeight: CONTROL.md, flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }}
      hoverStyle={{ backgroundColor: p.ashHover }} focusStyle={{ backgroundColor: p.ashHover }}>
      <Icon icon={icon} size={TYPE.body} style={{ color: p.slate }} />
      <Text style={{ fontSize: TYPE.control, color: p.charcoal }}>{label}</Text>
    </MenuItem>
  );
  const multiple = () => selection.keys() !== null;
  const trigger = (onPress?: () => void) => (
    <View role="button" accessible focusable
      accessibilityLabel={`${multiple() ? title() : tr("分享消息")} ${props.index + 1}`}
      accessibilityState={{ selected: checked() }} tooltip={tip(p, multiple() ? title() : tr("分享当前消息"))} onPress={onPress}
      style={{ ...button, backgroundColor: checked() ? p.ashActive : "transparent" }} hoverStyle={{ backgroundColor: p.ashHover }}
      focusVisibleStyle={{ backgroundColor: p.ashHover }}>
      <Icon icon={multiple() ? (checked() ? SquareCheck : Square) : Share2} size={multiple() ? TYPE.title : TYPE.control}
        style={{ color: checked() ? p.ink : p.graphite }} />
    </View>
  );
  // 只给点开的那条消息挂载原生菜单，避免长会话首屏为每行创建弹层。
  return (
    <If when={menuOpen()} else={() => trigger(() => multiple() ? selection.toggle(key()) : menuOpen.set(true))}>
      {() => (
        <Menu open placement="bottom" align={props.entry.kind === "user" ? "end" : "start"}
          onOpenChange={({ open }) => menuOpen.set(open)} trigger={trigger()}
          popupStyle={{ width: 184, padding: SPACE.xs, backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairlineStrong,
            borderRadius: RADIUS.panel, boxShadow: p.shadowPopover }}>
          {formats.map(format => option(formatLabel(format), format === "图片" ? ImageIcon : format === "Markdown" ? FileText : Copy,
            () => void selection.send(format, key())))}
          <MenuSeparator style={{ height: 1, marginVertical: SPACE.xs, backgroundColor: p.hairline }} />
          {option(tr("多选分享"), SquareCheck, () => selection.toggle(key()))}
        </Menu>
      )}
    </If>
  );
}

export function MessageShareBar(props: { p: Palette; selection: Selection }) {
  const { p, selection } = props;
  const count = () => selection.keys()?.size ?? 0;
  const disabled = () => selection.busy() || !count();
  cleanup(keymap.bind("escape", selection.clear, { when: "always", overFocused: true }));
  return (
    <View style={{ paddingHorizontal: LAYOUT.gutter, paddingTop: SPACE.xs, flexShrink: 0 }}>
      <View style={{ width: "100%", maxWidth: LAYOUT.contentMax, alignSelf: "center", flexDirection: "row", flexWrap: "wrap",
        alignItems: "center", gap: GAP.tight, padding: SPACE.xs, paddingLeft: SPACE.md, backgroundColor: p.ash, borderRadius: RADIUS.panel }}>
        <Text style={{ flexGrow: 1, fontSize: TYPE.caption, color: p.slate }}>{selection.busy() ? tr("处理中…") : tr("已选 %{count} 条", { count: count() })}</Text>
        {formats.map(format => (
          <View role="button" accessible focusable={!disabled()} accessibilityState={{ disabled: disabled() }}
            accessibilityLabel={formatLabel(format)} tooltip={tip(p, format === "图片" ? tr("预览图片，可复制或保存") : tr("复制为%{format}", { format: tr(format) }))}
            onPress={() => void selection.send(format)} hoverStyle={{ backgroundColor: p.ashActive }}
            style={{ height: CONTROL.sm, justifyContent: "center", paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control, opacity: disabled() ? 0.5 : 1 }}>
            <Text style={{ color: p.ink, fontSize: TYPE.control, fontWeight: 500 }}>{tr(format)}</Text>
          </View>
        ))}
        <IconButton p={p} icon={X} tooltip={tr("取消分享")} onPress={selection.clear} />
      </View>
    </View>
  );
}

export function SharePreview(props: { p: Palette; wb: Workbench; images: ShareImage[]; close: () => void }) {
  const { p, wb, images, close } = props;
  const index = signal(0);
  const item = () => images[index()];
  const busy = signal(false);
  const width = 480;
  const height = () => Math.round(width * item().height / LAYOUT.contentMax);
  const exportImage = async (save: boolean) => {
    if (busy()) return;
    busy.set(true);
    try {
      if (save) {
        if (!await saveLightboxImage(item())) return;
      } else await Clipboard.writeImage(item().src);
      wb.showToast(save ? tr("已保存图片") : tr("已复制图片到剪贴板"), "success");
    } catch (error) {
      wb.showToast(save ? tr("保存图片失败：%{error}", { error: error instanceof Error ? error.message : String(error) }) : tr("复制图片失败"), "danger");
    } finally {
      busy.set(false);
    }
  };
  return (
    <Dialog open animation={dialogAnimation(wb)} accessibilityLabel={tr("分享图片预览")}
      closeOnEscape closeOnBackdropPress backdropTestID="share-preview-backdrop"
      onOpenChange={({ open }) => { if (!open) close(); }} backdropStyle={{ backgroundColor: p.overlay }}
      style={{ width: width + 2 * SPACE.lg + 2, marginHorizontal: "auto", marginVertical: "auto", padding: SPACE.lg, gap: GAP.group,
        backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairlineStrong, borderRadius: RADIUS.card, boxShadow: p.shadowModal }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
        <Text style={{ flexGrow: 1, fontSize: TYPE.body, fontWeight: 600, color: p.ink }}>{tr("分享图片预览")}</Text>
        <If when={images.length > 1}>
          <IconButton p={p} icon={ChevronLeft} tooltip={tr("上一张图片")} disabled={index() === 0} onPress={() => index.set(index() - 1)} />
          <Text style={{ fontSize: TYPE.caption, color: p.slate }}>{index() + 1} / {images.length}</Text>
          <IconButton p={p} icon={ChevronRight} tooltip={tr("下一张图片")} disabled={index() === images.length - 1} onPress={() => index.set(index() + 1)} />
        </If>
        <IconButton p={p} icon={X} tooltip={tr("关闭图片预览")} onPress={close} />
      </View>
      <View style={{ borderWidth: 1, borderColor: p.hairline, borderRadius: RADIUS.control, overflow: "hidden" }}>
        <Scroll style={{ height: Math.min(320, height()) }}>
          <View role="button" accessible focusable accessibilityLabel={tr("点击图片关闭预览")} tooltip={tip(p, tr("点击图片关闭预览"))} onPress={close}>
            <Image src={item().src} style={{ width: "100%", height: height(), objectFit: "contain" }} />
          </View>
        </Scroll>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: GAP.related }}>
        <Btn p={p} label="保存图片" icon={Download} disabled={busy()} onPress={() => void exportImage(true)} />
        <Btn p={p} label="复制图片" icon={Copy} tone="primary" disabled={busy()} onPress={() => void exportImage(false)} />
      </View>
    </Dialog>
  );
}
