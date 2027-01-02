import { tr } from "./i18n";
import { computed, cleanup, effect, Image, keymap, Scroll, Text, View } from "nsh";
import { Editor, TextView, type EditorRef } from "nsh/base";
import {
  CircleAlert,
  Code,
  Copy,
  ExternalLink,
  Eye,
  FileDiff,
  FileText,
  RefreshCw,
  Save,
  WrapText,
  X,
} from "nsh-icon-lucide";
import { EditorPaneActions } from "./EditorPaneActions";
import { isEditorTabDirty as isDirty } from "./editorPaneState";
import { FileIcon } from "./FileIcon";
import { isLocalImageSrc } from "./fileLinks";
import { Icon } from "./icon";
import { parseManagedDocument } from "./markdownTable";
import { documentUrl, fileUrl, linkActions, linkMenu, ResourceMenu } from "./LinkActions";
import { GitDiffView } from "./GitPanel";
import { MarkdownImageNode, textViewStyles, TurnFileDiffView } from "./Timeline";
import { CONTROL, EASE_OUT, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, type Palette } from "./theme";
import { tabTransition } from "./plugins/motion";
import type { EditorPaneTab, Workbench } from "./workbench";
import { IconButton, Pill, Spinner, tip } from "./widgets";

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
}

function isDocumentFile(name: string): boolean {
  return /\.(?:md|markdown|mdx|html?)$/i.test(name);
}

function EditorCodeSurface(props: {
  wb: Workbench;
  p: Palette;
  tab: () => EditorPaneTab;
}) {
  const { wb, p, tab } = props;
  let editorRef: EditorRef | null = null;
  let lastJumpSeq = 0;

  effect(() => {
    const current = tab();
    if (!current || current.loading || current.error || current.previewMode) return;
    if (current.targetLine !== undefined && current.jumpSeq > 0 && current.jumpSeq !== lastJumpSeq && editorRef) {
      lastJumpSeq = current.jumpSeq;
      editorRef.goToLine(Math.max(0, current.targetLine - 1));
    }
  });

  return (
    <Editor
      ref={(node) => {
        editorRef = node;
        const current = tab();
        if (node && current && !current.loading && current.targetLine !== undefined && current.jumpSeq > 0 && current.jumpSeq !== lastJumpSeq) {
          lastJumpSeq = current.jumpSeq;
          node.goToLine(Math.max(0, current.targetLine - 1));
        }
      }}
      accessibilityLabel={tr("代码编辑器 %{name}", { name: tab().name })}
      value={tab().content}
      language={tab().binary ? "text" : tab().name}
      readOnly={!tab().writable}
      lineNumbers={!tab().binary}
      softWrap={tab().binary ? false : wb.editorPane.wordWrap()}
      folding={!tab().binary}
      activeLine={!tab().binary}
      fontSize={tab().binary ? 11.5 : 13}
      lineHeight={21}
      fontFamily={FONT_MONO}
      onChange={({ value }) => {
        const current = tab();
        if (current && current.writable && !current.loading) {
          wb.updateEditorTabContent(current.id, value);
        }
      }}
      style={{ flex: 1, minHeight: 0, backgroundColor: p.paper }}
    />
  );
}

function EditorDocumentPreview(props: {
  wb: Workbench;
  p: Palette;
  tab: () => EditorPaneTab;
}) {
  const { wb, p, tab } = props;
  const source = () => tab().relativePath || tab().absolutePath || tab().displayPath;
  const html = () => /\.html?$/i.test(tab().name);
  const links = linkActions(wb, p, source);
  const doc = computed(() => parseManagedDocument(tab().content, { html: html() }));
  const styles = textViewStyles(p);

  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ paddingHorizontal: SPACE.xl, paddingVertical: SPACE.lg, minWidth: 0 }}>
        <TextView
          selectable
          html={!doc() && html() ? tab().content : undefined}
          markdown={!doc() && !html() ? tab().content : undefined}
          document={doc()}
          renderCustom={links.render}
          onSelectionChange={links.selection}
          styles={{ ...styles, root: { ...styles.root, fontSize: 13.5, lineHeight: 22 } }}
          contextMenu={linkMenu}
          onLinkPress={links.press}
          onContextMenuSelect={links.select}
          renderImage={(image, context) => (
            <MarkdownImageNode
              wb={wb}
              p={p}
              context={context}
              image={{ ...image, src: documentUrl(image.src, source()) }}
              onOpen={(img) =>
                isLocalImageSrc(img.src)
                  ? void wb.openFileLink(img.src)
                  : wb.openImageLightbox([{ src: img.src, name: img.alt }])
              }
            />
          )}
        />
      </View>
    </Scroll>
  );
}

function EditorImageSurface(props: {
  wb: Workbench;
  p: Palette;
  tab: () => EditorPaneTab;
}) {
  const { wb, p, tab } = props;
  const openLightbox = () => {
    const data = tab().imageData;
    if (!data) return;
    wb.openImageLightbox([{ src: data.dataUrl, path: data.path, name: data.name }]);
  };

  return (
    <View style={{ flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", padding: SPACE.xl }}>
      <If when={!!tab().imageData}>
        {() => {
          const data = tab().imageData!;
          return (
            <ResourceMenu
              wb={wb}
              p={p}
              url={fileUrl(data.path || tab().absolutePath)}
              trigger={
                <View
                  role="button"
                  focusable
                  accessible
                  accessibilityLabel={tr("放大预览图片 %{name}", { name: tab().name })}
                  tooltip={tip(p, tr("点击全屏预览"))}
                  onPress={openLightbox}
                  style={{
                    maxWidth: "100%",
                    maxHeight: "100%",
                    width: 560,
                    height: 420,
                    padding: SPACE.md,
                    borderRadius: RADIUS.card,
                    borderWidth: 1,
                    borderColor: p.hairline,
                    backgroundColor: p.canvasRaised,
                    alignItems: "center",
                    justifyContent: "center",
                    ...EASE_OUT,
                  }}
                  hoverStyle={{ borderColor: p.brandBorder }}
                >
                  <Image
                    src={data.dataUrl}
                    style={{ width: "100%", height: "100%", objectFit: "contain" }}
                  />
                </View>
              }
            />
          );
        }}
      </If>
    </View>
  );
}

/** 独立分屏文件查看与编辑器面板（基于 nsh Editor）。 */
export function EditorPane(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const tabs = wb.editorPane.tabs;
  const activeTab = wb.editorPane.activeTab;
  const activeFile = () => {
    const tab = activeTab();
    return tab?.kind ? null : tab;
  };
  const activeDiff = () => {
    const tab = activeTab();
    return tab?.kind ? [tab] : [];
  };
  const tabOpacity = tabTransition(wb, () => activeTab()?.id ?? null);

  const unbind = keymap.bind(
    {
      "mod+s": () => {
        if (wb.editorPane.open() && activeFile()?.writable) {
          void wb.saveEditorTab();
        }
      },
    },
    { when: "always" },
  );
  cleanup(() => unbind());

  return (
    <View
      testID="split-editor-pane"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        flexDirection: "column",
        backgroundColor: p.paper,
      }}
    >
      {/* 顶部标签栏 */}
      <View
        style={{
          height: 40,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: p.canvasRaised,
          borderBottomWidth: 1,
          borderBottomColor: p.hairline,
          paddingLeft: SPACE.xs,
          paddingRight: SPACE.sm,
          gap: GAP.tight,
        }}
      >
        <Scroll horizontal style={{ flex: 1, minWidth: 0, height: 40 }}>
          <View
            style={{
              height: 40,
              flexDirection: "row",
              alignItems: "center",
              gap: 2,
              paddingRight: SPACE.sm,
            }}
          >
            <Each of={tabs()} key={(tab) => tab.id}>
              {(getTab) => {
                const active = () => activeTab()?.id === getTab().id;
                const dirty = () => isDirty(getTab());
                return (
                  <View
                    style={{
                      height: 32,
                      maxWidth: 210,
                      flexShrink: 0,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: GAP.tight,
                      paddingLeft: SPACE.sm,
                      paddingRight: SPACE.xs,
                      borderRadius: RADIUS.control,
                      borderCurve: "continuous",
                      backgroundColor: active() ? p.paper : "transparent",
                      borderWidth: 1,
                      borderColor: active() ? p.hairlineStrong : "transparent",
                      ...EASE_OUT,
                    }}
                    hoverStyle={{ backgroundColor: active() ? p.paper : p.ash }}
                  >
                    <View
                      role="button"
                      focusable
                      accessible
                      accessibilityLabel={tr("切换编辑器标签 %{name}", { name: getTab().name })}
                      tooltip={tip(p, getTab().displayPath)}
                      onPress={() => wb.selectEditorTab(getTab().id)}
                      focusVisibleStyle={{ backgroundColor: p.ash }}
                      style={{
                        flexShrink: 1,
                        minWidth: 0,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.tight,
                      }}
                    >
                      <If when={!!getTab().kind} else={<FileIcon p={p} path={getTab().name} size={13} />}>
                        <Icon icon={FileDiff} size={13} style={{ color: p.slate, flexShrink: 0 }} />
                      </If>
                      <Text
                        style={{
                          fontSize: 12,
                          lineHeight: 16,
                          fontWeight: active() ? 600 : 400,
                          color: active() ? p.inkStrong : p.slate,
                          fontFamily: FONT_SANS,
                          numberOfLines: 1,
                          flexShrink: 1,
                          minWidth: 0,
                          textOverflow: "ellipsis",
                        }}
                      >
                        {getTab().name}
                      </Text>
                      <If when={dirty()}>
                        <View
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 3,
                            backgroundColor: p.brand,
                            flexShrink: 0,
                          }}
                        />
                      </If>
                    </View>
                    <IconButton
                      p={p}
                      icon={X}
                      size={22}
                      iconSize={11}
                      tooltip={tr("关闭标签")}
                      accessibilityLabel={tr("关闭编辑器标签 %{name}", { name: getTab().name })}
                      onPress={() => wb.closeEditorTab(getTab().id)}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>

        <EditorPaneActions wb={wb} p={p} />
      </View>

      <Each of={activeDiff()} key={(tab) => tab.id}>
        {(item) => {
          const tab = item();
          if (tab.kind === "git") return <GitDiffView wb={wb} p={p} path={tab.path} hash={tab.hash} />;
          const state = () => {
            const current = item();
            return current.kind === "turn" ? current : null;
          };
          return <TurnFileDiffView wb={wb} p={p} state={state}
            onSelectIndex={(index) => wb.editorPane.openTurnDiff(tab.id, tab.files, index)} />;
        }}
      </Each>
      <If when={activeTab() === null}>
          <View
            style={{
              flex: 1,
              minHeight: 0,
              alignItems: "center",
              justifyContent: "center",
              padding: SPACE.xl,
              gap: GAP.related,
            }}
          >
            <Icon icon={FileText} size={24} style={{ color: p.mist }} />
            <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: 500, color: p.slate }}>
              {tr("分屏编辑器已就绪")}
            </Text>
            <Text style={{ fontSize: 12, lineHeight: 18, color: p.mist, textAlign: "center" }}>
              {tr("点击消息中的文件路径或右侧文件树里的文件，即可在此处直接查看与编辑。")}
            </Text>
          </View>
      </If>
      <If when={activeFile() !== null}>
        {() => {
          const tab = () => activeFile()!;
          const dirty = () => isDirty(tab());
          const canTogglePreview = () => !tab().binary && !tab().imageData && isDocumentFile(tab().name);

          return (
            <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
              {/* 次级文件工具栏 */}
              <View
                style={{
                  height: 40,
                  flexShrink: 0,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: GAP.related,
                  paddingHorizontal: SPACE.md,
                  borderBottomWidth: 1,
                  borderBottomColor: p.hairline,
                  backgroundColor: p.paper,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                  <Text
                    style={{
                      flexShrink: 1,
                      fontSize: 11.5,
                      lineHeight: 16,
                      color: p.graphite,
                      fontFamily: FONT_MONO,
                      numberOfLines: 1,
                    }}
                  >
                    {tab().displayPath}
                  </Text>
                  <If when={tab().targetLine !== undefined}>
                    <Text
                      style={{
                        fontSize: 11,
                        lineHeight: 15,
                        color: p.brand,
                        fontFamily: FONT_MONO,
                        fontVariant: ["tabular-nums"],
                        flexShrink: 0,
                      }}
                    >
                      {`:${tab().targetLine}${tab().targetColumn !== undefined ? `:${tab().targetColumn}` : ""}`}
                    </Text>
                  </If>
                  <If when={tab().size > 0 && !tab().loading}>
                    <Text
                      style={{
                        fontSize: 11,
                        lineHeight: 15,
                        color: p.mist,
                        fontVariant: ["tabular-nums"],
                        flexShrink: 0,
                      }}
                    >
                      {formatBytes(tab().size)}
                    </Text>
                  </If>
                  <If when={tab().truncated && !tab().imageData}>
                    <Pill p={p} tone="warning">
                      {tr("已截断")}
                    </Pill>
                  </If>
                  <If when={!tab().loading && !tab().error && !tab().writable && !tab().imageData && !tab().truncated}>
                    <Pill p={p} tone="neutral">
                      {tr("只读")}
                    </Pill>
                  </If>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
                  <If when={canTogglePreview()}>
                    <View
                      role="button"
                      focusable
                      accessible
                      accessibilityLabel={tab().previewMode ? tr("切换到源码编辑") : tr("切换到文档预览")}
                      tooltip={tip(p, tab().previewMode ? tr("切换到源码编辑") : tr("切换到文档预览"))}
                      onPress={() => wb.setEditorTabPreviewMode(tab().id, !tab().previewMode)}
                      focusVisibleStyle={{ backgroundColor: p.ashHover }}
                      style={{
                        height: CONTROL.sm,
                        paddingHorizontal: SPACE.sm,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: p.hairline,
                        backgroundColor: p.ash,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.tight,
                        ...EASE_OUT,
                      }}
                      hoverStyle={{ backgroundColor: p.ashHover, borderColor: p.hairlineStrong }}
                    >
                      <Icon icon={tab().previewMode ? Code : Eye} size={12} style={{ color: p.slate }} />
                      <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 500, color: p.charcoal }}>
                        {tab().previewMode ? tr("编辑源码") : tr("预览")}
                      </Text>
                    </View>
                  </If>

                  <If when={tab().writable && !tab().previewMode}>
                    <View
                      role="button"
                      focusable
                      accessible
                      accessibilityLabel={tr("保存文件")}
                      tooltip={tip(p, dirty() ? tr("保存修改 (Ctrl+S)") : tr("当前无未保存修改"))}
                      onPress={() => {
                        if (dirty() && !tab().saving) void wb.saveEditorTab(tab().id);
                      }}
                      focusVisibleStyle={{ borderColor: p.inkStrong }}
                      style={{
                        height: CONTROL.sm,
                        paddingHorizontal: SPACE.sm,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: dirty() ? p.brandBorder : p.hairline,
                        backgroundColor: dirty() ? p.brandSoft : p.ash,
                        opacity: dirty() ? 1 : 0.55,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.tight,
                        ...EASE_OUT,
                      }}
                      hoverStyle={{ backgroundColor: dirty() ? p.brandSoft : p.ashHover }}
                    >
                      <Icon icon={Save} size={12} style={{ color: dirty() ? p.brand : p.slate }} />
                      <Text
                        style={{
                          fontSize: 11.5,
                          lineHeight: 15,
                          fontWeight: dirty() ? 600 : 500,
                          color: dirty() ? p.inkStrong : p.charcoal,
                        }}
                      >
                        {tab().saving ? tr("保存中…") : tr("保存")}
                      </Text>
                    </View>
                  </If>

                  <If when={!tab().binary && !tab().imageData && !tab().previewMode}>
                    <IconButton
                      p={p}
                      icon={WrapText}
                      size={24}
                      iconSize={13}
                      active={wb.editorPane.wordWrap()}
                      tooltip={wb.editorPane.wordWrap() ? tr("关闭自动换行") : tr("开启自动换行")}
                      accessibilityLabel={tr("切换自动换行")}
                      onPress={() => wb.editorPane.wordWrap.set(!wb.editorPane.wordWrap())}
                    />
                  </If>

                  <IconButton
                    p={p}
                    icon={RefreshCw}
                    size={24}
                    iconSize={12.5}
                    tooltip={tr("重新从磁盘加载")}
                    accessibilityLabel={tr("重新加载文件")}
                    onPress={() => void wb.reloadEditorTab(tab().id)}
                  />

                  <IconButton
                    p={p}
                    icon={Copy}
                    size={24}
                    iconSize={12.5}
                    tooltip={tr("复制文件路径")}
                    accessibilityLabel={tr("复制编辑器文件路径")}
                    onPress={() => void wb.copyText(tab().absolutePath || tab().displayPath, tr("已复制文件路径"))}
                  />

                  <IconButton
                    p={p}
                    icon={ExternalLink}
                    size={24}
                    iconSize={12.5}
                    tooltip={tr("用外部编辑器打开")}
                    accessibilityLabel={tr("用外部编辑器打开当前文件")}
                    onPress={() =>
                      void wb.openTargetInEditor(
                        {
                          path: tab().absolutePath || tab().requestPath,
                          rawPath: tab().requestPath,
                          relativePath: tab().relativePath,
                          line: tab().targetLine,
                          column: tab().targetColumn,
                          label: tab().name,
                          kind: "file",
                        },
                        { forceAsk: wb.editors.openMode() === "ask" },
                      )
                    }
                  />
                </View>
              </View>

              {/* 主内容区 */}
              <View style={{ flex: 1, minHeight: 0, backgroundColor: p.paper, opacity: tabOpacity }}>
                <If
                  when={tab().loading}
                  else={
                    <If
                      when={!!tab().error}
                      else={
                        <If
                          when={!!tab().imageData}
                          else={
                            <If
                              when={tab().previewMode && canTogglePreview()}
                              else={<EditorCodeSurface wb={wb} p={p} tab={tab} />}
                            >
                              {() => <EditorDocumentPreview wb={wb} p={p} tab={tab} />}
                            </If>
                          }
                        >
                          {() => <EditorImageSurface wb={wb} p={p} tab={tab} />}
                        </If>
                      }
                    >
                      {() => (
                        <View
                          style={{
                            flex: 1,
                            minHeight: 0,
                            padding: SPACE.xl,
                            alignItems: "center",
                            justifyContent: "center",
                            gap: GAP.group,
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                            <Icon icon={CircleAlert} size={16} style={{ color: p.danger }} />
                            <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: 500, color: p.danger }}>
                              {tr("无法打开文件")}
                            </Text>
                          </View>
                          <Text
                            style={{
                              fontSize: 12,
                              lineHeight: 18,
                              color: p.graphite,
                              textAlign: "center",
                              fontFamily: FONT_MONO,
                            }}
                          >
                            {tab().error}
                          </Text>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                            <View
                              role="button"
                              focusable
                              accessible
                              accessibilityLabel={tr("重试打开文件")}
                              onPress={() => void wb.reloadEditorTab(tab().id)}
                              style={{
                                height: CONTROL.sm,
                                paddingHorizontal: SPACE.md,
                                borderRadius: RADIUS.control,
                                borderWidth: 1,
                                borderColor: p.hairlineStrong,
                                backgroundColor: p.canvasRaised,
                                alignItems: "center",
                                justifyContent: "center",
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ backgroundColor: p.ashHover }}
                            >
                              <Text style={{ fontSize: 12, lineHeight: 16, color: p.charcoal }}>{tr("重试")}</Text>
                            </View>
                            <View
                              role="button"
                              focusable
                              accessible
                              accessibilityLabel={tr("用外部应用打开")}
                              onPress={() =>
                                void wb.openTargetInEditor(
                                  {
                                    path: tab().absolutePath || tab().requestPath,
                                    rawPath: tab().requestPath,
                                    relativePath: tab().relativePath,
                                    label: tab().name,
                                    kind: "file",
                                  },
                                  { editorId: "system" },
                                )
                              }
                              style={{
                                height: CONTROL.sm,
                                paddingHorizontal: SPACE.md,
                                borderRadius: RADIUS.control,
                                borderWidth: 1,
                                borderColor: p.hairlineStrong,
                                backgroundColor: p.paper,
                                alignItems: "center",
                                justifyContent: "center",
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ backgroundColor: p.ash }}
                            >
                              <Text style={{ fontSize: 12, lineHeight: 16, color: p.slate }}>{tr("用系统应用打开")}</Text>
                            </View>
                          </View>
                        </View>
                      )}
                    </If>
                  }
                >
                  {() => (
                    <View
                      style={{
                        flex: 1,
                        minHeight: 0,
                        alignItems: "center",
                        justifyContent: "center",
                        flexDirection: "row",
                        gap: GAP.related,
                      }}
                    >
                      <Spinner p={p} />
                      <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite }}>{tr("正在读取文件…")}</Text>
                    </View>
                  )}
                </If>
              </View>
            </View>
          );
        }}
      </If>
    </View>
  );
}
