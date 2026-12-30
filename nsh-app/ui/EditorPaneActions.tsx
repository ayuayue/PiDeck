import { signal, Text, View } from "nsh";
import { Button, Dialog } from "nsh/base";
import { X } from "nsh-icon-lucide";
import { isEditorTabDirty } from "./editorPaneState";
import { Icon } from "./icon";
import { dialogAnimation } from "./plugins/motion";
import { CONTROL, EASE_OUT, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import type { Workbench } from "./workbench";
import { IconButton, tip } from "./widgets";

export function EditorPaneActions(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const confirming = signal(false);
  const saving = () => wb.editorPane.tabs().some((tab) => tab.saving);
  const cancel = () => confirming.set(false);
  const closeAll = () => {
    if (!saving() && !wb.editorPane.closeAll()) confirming.set(true);
  };
  const discard = () => {
    if (wb.editorPane.closeAll(true)) cancel();
  };

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
      <Button
        accessibilityLabel="关闭全部编辑器标签"
        tooltip={tip(p, saving() ? "文件保存中，请稍后关闭" : "关闭全部编辑器标签并清空数量")}
        disabled={saving() || wb.editorPane.tabs().length === 0}
        onPress={closeAll}
        style={{ height: CONTROL.sm, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control,
          flexDirection: "row", alignItems: "center", gap: GAP.tight, ...EASE_OUT }}
        hoverStyle={{ backgroundColor: p.ashHover }}
        focusVisibleStyle={{ backgroundColor: p.ashHover }}
        disabledStyle={{ opacity: 0.4 }}
      >
        <Icon icon={X} size={12} style={{ color: p.graphite }} />
        <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.caption, color: p.slate }}>关闭全部</Text>
      </Button>
      <IconButton p={p} icon={X} size={24} iconSize={13}
        tooltip="收起分屏编辑器" accessibilityLabel="收起分屏编辑器" onPress={() => wb.closeEditorPane()} />
      <If when={confirming()}>
        {() => (
          <Dialog
            open animation={dialogAnimation(wb)} accessibilityLabel="确认关闭全部编辑器标签"
            backdropStyle={{ backgroundColor: p.overlay }}
            style={{ width: 420, maxWidth: "100%", alignSelf: "center", marginHorizontal: "auto", marginVertical: "auto",
              backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairlineStrong,
              borderRadius: RADIUS.card, borderCurve: "continuous", boxShadow: p.shadowModal, overflow: "hidden" }}
            onCancel={cancel} onOpenChange={({ open }) => { if (!open) cancel(); }}
          >
            <View style={{ padding: SPACE.lg, gap: GAP.group }}>
              <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.title, fontWeight: 600, color: p.inkStrong }}>
                关闭全部标签？
              </Text>
              <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.control, lineHeight: 20, color: p.graphite }}>
                {`有 ${wb.editorPane.tabs().filter(isEditorTabDirty).length} 个文件有未保存修改。关闭全部标签将放弃这些修改，磁盘上的文件不会被删除。`}
              </Text>
            </View>
            <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, flexDirection: "row",
              justifyContent: "flex-end", gap: GAP.related, backgroundColor: p.canvasRaised,
              borderTopWidth: 1, borderTopColor: p.hairline }}>
              <Button accessibilityLabel="取消关闭全部标签" onPress={cancel}
                style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, borderRadius: RADIUS.control,
                  borderWidth: 1, borderColor: p.hairlineStrong, backgroundColor: p.paper,
                  alignItems: "center", justifyContent: "center" }}
                hoverStyle={{ backgroundColor: p.ashHover }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.control, color: p.charcoal }}>取消</Text>
              </Button>
              <Button accessibilityLabel="放弃修改并关闭全部" disabled={saving()} onPress={discard}
                style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, borderRadius: RADIUS.control,
                  backgroundColor: p.dangerBg, alignItems: "center", justifyContent: "center" }}
                hoverStyle={{ opacity: 0.8 }} disabledStyle={{ opacity: 0.4 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.control, fontWeight: 600, color: p.danger }}>
                  放弃修改并关闭全部
                </Text>
              </Button>
            </View>
          </Dialog>
        )}
      </If>
    </View>
  );
}
