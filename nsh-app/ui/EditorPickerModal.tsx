import { tr } from "./i18n";
import { dialogAnimation } from "./plugins/motion";
import { Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { Icon } from "./icon";
import {
  Check,
  Code,
  Columns2,
  ExternalLink,
  Eye,
  FolderOpen,
  RefreshCw,
  X,
} from "nsh-icon-lucide";
import type { Palette } from "./theme";
import { GAP, SPACE, EASE_OUT, FONT_MONO, FONT_SANS } from "./theme";
import type { EditorPickerRequest, Workbench } from "./workbench";
import { IconButton, tip } from "./widgets";

/**
 * 外部编辑器选择弹窗：
 * 当偏好为「每次打开时选择」或主动唤起时展示本机探测到的编辑器列表，
 * 同时支持在右侧文件抽屉预览（当目标位于当前项目内）与设为默认编辑器。
 */
export function EditorPickerModal(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const request = () => wb.editors.pickerRequest();
  const close = () => wb.closeEditorPicker();

  const openWith = (editorId: string) => {
    const req = request();
    if (!req) return;
    close();
    void wb.openTargetInEditor(req.target, { editorId });
  };

  const openAndRemember = (editorId: string) => {
    const req = request();
    if (!req) return;
    close();
    void wb.setDefaultEditorId(editorId);
    void wb.setEditorOpenMode("default");
    void wb.openTargetInEditor(req.target, { editorId });
  };

  const previewInDrawer = () => {
    const req = request();
    if (!req?.target.relativePath) return;
    close();
    wb.openFileInDrawer(req.target.relativePath);
  };

  const openInSplitEditor = () => {
    const req = request();
    if (!req || req.target.kind === "directory") return;
    close();
    void wb.openInEditorPane({
      path: req.target.path,
      rawPath: req.target.rawPath,
      relativePath: req.target.relativePath,
      label: req.target.label,
      line: req.target.line,
      column: req.target.column,
    });
  };

  const targetSummary = (req: EditorPickerRequest) => {
    const loc =
      req.target.line !== undefined
        ? `:${req.target.line}${req.target.column !== undefined ? `:${req.target.column}` : ""}`
        : "";
    return `${req.target.path}${loc}`;
  };

  return (
    <Dialog
      open={request() !== null}
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("选择打开方式")}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
      backdropStyle={{ backgroundColor: p.overlay }}
      style={{
        width: 448,
        maxHeight: 520,
        alignSelf: "center",
        marginHorizontal: "auto",
        marginVertical: "auto",
        backgroundColor: p.paper,
        borderWidth: 1,
        borderColor: p.hairlineStrong,
        borderRadius: 16,
        borderCurve: "continuous",
        overflow: "hidden",
        boxShadow: p.shadowModal,
      }}
    >
      <If when={request() !== null}>
        {() => {
          const req = request() as EditorPickerRequest;
          const preferredId = () => wb.editors.preferredEditor()?.id ?? "";
          return (
            <View style={{ flexDirection: "column", maxHeight: 520 }}>
              {/* 头部 */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.group,
                  paddingHorizontal: SPACE.lg,
                  paddingVertical: SPACE.md,
                  borderBottomWidth: 1,
                  borderBottomColor: p.hairline,
                }}
              >
                <View
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 8,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: p.brandSoft,
                    borderWidth: 1,
                    borderColor: p.brandBorder,
                    flexShrink: 0,
                  }}
                >
                  <Icon icon={ExternalLink} size={14} style={{ color: p.brand }} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                  <Text
                    style={{
                      fontSize: 13.5,
                      lineHeight: 18,
                      fontWeight: 600,
                      color: p.inkStrong,
                      fontFamily: FONT_SANS,
                    }}
                  >
                    {tr("选择打开方式")}
                  </Text>
                  <Text
                    tooltip={tip(p, targetSummary(req))}
                    style={{
                      fontSize: 11,
                      lineHeight: 15,
                      color: p.graphite,
                      fontFamily: FONT_MONO,
                      numberOfLines: 1,
                    }}
                  >
                    {targetSummary(req)}
                  </Text>
                </View>
                <IconButton
                  p={p}
                  icon={RefreshCw}
                  size={26}
                  iconSize={13}
                  tooltip={tr("重新检测编辑器")}
                  accessibilityLabel={tr("重新检测编辑器")}
                  onPress={() => void wb.refreshEditors()}
                />
                <IconButton
                  p={p}
                  icon={X}
                  size={26}
                  iconSize={14}
                  tooltip={tr("关闭 (Esc)")}
                  accessibilityLabel={tr("关闭编辑器选择器")}
                  onPress={close}
                />
              </View>

              {/* 编辑器列表 */}
              <Scroll style={{ maxHeight: 340 }}>
                <View style={{ padding: SPACE.sm, gap: GAP.tight }}>
                  <If when={req.target.kind !== "directory"}>
                    <View
                      role="button"
                      focusable
                      accessible
                      accessibilityLabel={tr("在内置分屏编辑器中打开")}
                      onPress={openInSplitEditor}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.group,
                        paddingHorizontal: SPACE.md,
                        paddingVertical: SPACE.sm,
                        borderRadius: 9,
                        backgroundColor: p.brandSoft,
                        borderWidth: 1,
                        borderColor: p.brandBorder,
                        marginBottom: SPACE.xs,
                        ...EASE_OUT,
                      }}
                      hoverStyle={{ backgroundColor: p.ash, borderColor: p.brand }}
                    >
                      <Icon icon={Columns2} size={14} style={{ color: p.brand, flexShrink: 0 }} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.inkStrong }}>
                          {tr("在内置分屏编辑器中打开")}
                        </Text>
                        <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite, fontFamily: FONT_MONO, numberOfLines: 1 }}>
                          {req.target.relativePath || req.target.path}
                        </Text>
                      </View>
                    </View>
                  </If>

                  <If when={req.canPreviewInDrawer && !!req.target.relativePath}>
                    <View
                      role="button"
                      focusable
                      accessible
                      accessibilityLabel={tr("在右侧文件抽屉预览")}
                      onPress={previewInDrawer}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.group,
                        paddingHorizontal: SPACE.md,
                        paddingVertical: SPACE.sm,
                        borderRadius: 9,
                        backgroundColor: p.canvasRaised,
                        borderWidth: 1,
                        borderColor: p.hairline,
                        marginBottom: SPACE.xs,
                        ...EASE_OUT,
                      }}
                      hoverStyle={{ backgroundColor: p.ash, borderColor: p.hairlineBold }}
                    >
                      <Icon icon={Eye} size={14} style={{ color: p.brand, flexShrink: 0 }} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 500, color: p.inkStrong }}>
                          {tr("在右侧文件抽屉中预览")}
                        </Text>
                        <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite, fontFamily: FONT_MONO, numberOfLines: 1 }}>
                          {req.target.relativePath}
                        </Text>
                      </View>
                    </View>
                  </If>

                  <Each of={wb.editors.list()} key={(item) => item.id}>
                    {(getEditor) => {
                      const editor = getEditor();
                      const isDefault = () => preferredId() === editor.id;
                      return (
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: GAP.group,
                            paddingHorizontal: SPACE.md,
                            paddingVertical: SPACE.sm,
                            borderRadius: 9,
                            backgroundColor: isDefault() ? p.brandSoft : "transparent",
                            borderWidth: 1,
                            borderColor: isDefault() ? p.brandBorder : "transparent",
                            ...EASE_OUT,
                          }}
                          hoverStyle={{
                            backgroundColor: isDefault() ? p.brandSoft : p.ash,
                          }}
                        >
                          <View
                            role="button"
                            focusable
                            accessible
                            accessibilityLabel={tr("使用 %{name} 打开", { name: editor.name })}
                            onPress={() => openWith(editor.id)}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: GAP.related,
                            }}
                          >
                            <Icon
                              icon={editor.isSystem ? FolderOpen : Code}
                              size={14}
                              style={{ color: isDefault() ? p.brand : p.graphite, flexShrink: 0 }}
                            />
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                <Text
                                  style={{
                                    fontSize: 12.5,
                                    lineHeight: 17,
                                    fontWeight: isDefault() ? 600 : 500,
                                    color: p.inkStrong,
                                  }}
                                >
                                  {editor.name}
                                </Text>
                                <If when={isDefault()}>
                                  <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.brand, fontWeight: 500 }}>
                                    {tr("默认")}
                                  </Text>
                                </If>
                              </View>
                              <If when={!!editor.command}>
                                <Text
                                  style={{
                                    fontSize: 10.5,
                                    lineHeight: 14,
                                    color: p.mist,
                                    fontFamily: FONT_MONO,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {editor.command}
                                </Text>
                              </If>
                            </View>
                          </View>

                          <View
                            role="button"
                            focusable
                            accessible
                            accessibilityLabel={tr("设为默认并用 %{name} 打开", { name: editor.name })}
                            tooltip={tip(p, tr("设为默认编辑器并以后直接打开"))}
                            onPress={() => openAndRemember(editor.id)}
                            style={{
                              height: 24,
                              paddingHorizontal: SPACE.sm,
                              borderRadius: 6,
                              alignItems: "center",
                              justifyContent: "center",
                              borderWidth: 1,
                              borderColor: p.hairlineStrong,
                              backgroundColor: p.paper,
                              flexShrink: 0,
                              ...EASE_OUT,
                            }}
                            hoverStyle={{ backgroundColor: p.ashHover, borderColor: p.hairlineBold }}
                          >
                            <Text style={{ fontSize: 11, lineHeight: 15, color: p.slate }}>
                              {tr("始终使用")}
                            </Text>
                          </View>
                        </View>
                      );
                    }}
                  </Each>

                  <If when={wb.editors.list().length === 0 && !wb.editors.loading()}>
                    <Text style={{ fontSize: 12, lineHeight: 18, color: p.mist, textAlign: "center", paddingVertical: SPACE.lg }}>
                      {tr("暂未检测到可用编辑器")}
                    </Text>
                  </If>
                </View>
              </Scroll>

              {/* 底部模式快捷切换 */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: GAP.group,
                  paddingHorizontal: SPACE.md,
                  paddingVertical: SPACE.sm,
                  borderTopWidth: 1,
                  borderTopColor: p.hairline,
                  backgroundColor: p.canvasRaised,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                  <Icon icon={Check} size={12} style={{ color: p.graphite }} />
                  <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                    {wb.editors.openMode() === "builtin"
                      ? tr("当前：内置分屏编辑器")
                      : wb.editors.openMode() === "ask"
                        ? tr("当前：每次打开时选择")
                        : tr("当前：默认编辑器直接打开")}
                  </Text>
                </View>
                <View
                  role="button"
                  focusable
                  accessible
                  accessibilityLabel={tr("切换打开方式偏好")}
                  onPress={() =>
                    void wb.setEditorOpenMode(
                      wb.editors.openMode() === "ask"
                        ? "builtin"
                        : wb.editors.openMode() === "builtin"
                          ? "default"
                          : "ask",
                    )
                  }
                  style={{
                    paddingHorizontal: SPACE.sm,
                    paddingVertical: SPACE.xs,
                    borderRadius: 6,
                    ...EASE_OUT,
                  }}
                  hoverStyle={{ backgroundColor: p.ash }}
                >
                  <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 500, color: p.brand }}>
                    {wb.editors.openMode() === "ask"
                      ? tr("改为分屏打开")
                      : wb.editors.openMode() === "builtin"
                        ? tr("改为外部直开")
                        : tr("改为每次询问")}
                  </Text>
                </View>
              </View>
            </View>
          );
        }}
      </If>
    </Dialog>
  );
}
