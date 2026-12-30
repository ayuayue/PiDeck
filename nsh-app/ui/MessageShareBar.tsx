import { cleanup, keymap, linkedSignal, signal, Text, View } from "nsh";
import { Share2, Square, SquareCheck, X } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { shareImages, shareMessages, shareText } from "./messageShare";
import { CONTROL, GAP, LAYOUT, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import type { TimelineEntry } from "./timelineModel";
import { IconButton, tip } from "./widgets";
import type { Workbench } from "./workbench";

export function createShareSelection(context: () => string) {
  const keys = linkedSignal(() => {
    void context();
    return new Set<string>();
  });
  return {
    keys,
    clear: () => keys.set(new Set()),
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
  const checked = () => selection.keys().has(props.entry.renderKey);
  const selecting = () => selection.keys().size > 0;
  const title = () => checked() ? "取消选择" : selecting() ? "加入分享" : "分享消息";
  return (
    <View role="button" accessible focusable accessibilityLabel={`${title()} ${props.index + 1}`}
      accessibilityState={{ selected: checked() }} tooltip={tip(p, selecting() ? title() : "分享消息（可多选）")}
      onPress={() => selection.toggle(props.entry.renderKey)}
      style={{ width: SPACE.xl, height: SPACE.xl, borderRadius: RADIUS.xs, alignItems: "center", justifyContent: "center",
        backgroundColor: checked() ? p.ashActive : "transparent" }} hoverStyle={{ backgroundColor: p.ashHover }}>
      <Icon icon={checked() ? SquareCheck : selecting() ? Square : Share2} size={TYPE.control} style={{ color: checked() ? p.ink : p.graphite }} />
    </View>
  );
}

export function MessageShareBar(props: { p: Palette; wb: Workbench; selection: Selection; entries: () => TimelineEntry[] }) {
  const { p, wb, selection } = props;
  const busy = signal(false);
  let disposed = false;
  const unbind = keymap.bind("escape", selection.clear, { when: "always", overFocused: true });
  cleanup(() => { disposed = true; unbind(); });
  const send = async (format: string) => {
    if (busy()) return;
    const selected = selection.keys();
    const messages = shareMessages(props.entries(), selected);
    if (!messages.length || messages.length !== selected.size) {
      wb.showToast("所选消息已变化，请重新选择", "danger");
      selection.clear();
      return;
    }
    busy.set(true);
    try {
      if (format === "图片") {
        const images = await shareImages(messages, p);
        if (disposed || selected !== selection.keys()) return;
        wb.openImageLightbox(images);
      } else if (!await wb.copyText(shareText(messages, format === "Markdown"), `已复制${format}`)) return;
      if (!disposed && selected === selection.keys()) selection.clear();
    } catch (error) {
      if (!disposed) wb.showToast(`分享失败：${error instanceof Error ? error.message : String(error)}`, "danger");
    } finally {
      if (!disposed) busy.set(false);
    }
  };
  return (
    <View style={{ paddingHorizontal: LAYOUT.gutter, paddingTop: SPACE.xs, flexShrink: 0 }}>
      <View style={{ width: "100%", maxWidth: LAYOUT.contentMax, alignSelf: "center", flexDirection: "row", flexWrap: "wrap",
        alignItems: "center", gap: GAP.tight, padding: SPACE.xs, paddingLeft: SPACE.md, backgroundColor: p.ash, borderRadius: RADIUS.panel }}>
        <Text style={{ flexGrow: 1, fontSize: TYPE.caption, color: p.slate }}>{busy() ? "处理中…" : `已选 ${selection.keys().size} 条`}</Text>
        <Each of={["Markdown", "纯文本", "图片"]}>
          {(format) => (
            <View role="button" accessible focusable={!busy()} accessibilityState={{ disabled: busy() }}
              accessibilityLabel={format() === "图片" ? "生成分享图片" : `复制${format()}`}
              tooltip={tip(p, format() === "图片" ? "预览图片，可复制或保存" : `复制为${format()}`)}
              onPress={() => void send(format())} hoverStyle={{ backgroundColor: p.ashActive }}
              style={{ height: CONTROL.sm, justifyContent: "center", paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control, opacity: busy() ? 0.5 : 1 }}>
              <Text style={{ color: p.ink, fontSize: TYPE.control, fontWeight: 500 }}>{format()}</Text>
            </View>
          )}
        </Each>
        <IconButton p={p} icon={X} tooltip="取消分享" onPress={selection.clear} />
      </View>
    </View>
  );
}
