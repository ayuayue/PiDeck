import { effect, Scroll, signal, Text, View } from "nsh";
import { isImageFilePath } from "./fileLinks";
import { FilePreview } from "./FilePreview";
import { fileUrl, ResourceMenu } from "./LinkActions";
import { Input, Menu, MenuItem, MenuSeparator, Tab, Tabs } from "nsh/base";
import { Icon } from "./icon";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Code,
  Copy,
  Eraser,
  ExternalLink,
  FileCode,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Info,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Square,
  Terminal,
  X,
} from "nsh-icon-lucide";
import type { FileEntry } from "./api";
import { GitTab } from "./GitPanel";
import type { Palette } from "./theme";
import { GAP, SPACE, EASE_OUT, FONT_MONO, FONT_SANS, tailPath, themeOption } from "./theme";
import { fileManagerAction, type DrawerTab, type Workbench } from "./workbench";
import { IconButton, IconTile, Pill, Spinner, tip } from "./widgets";

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
}

function joinProjectPath(root: string, rel: string): string {
  if (!root) return rel;
  if (!rel) return root;
  const sep = root.includes("\\") ? "\\" : "/";
  const tail = rel.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep);
  return `${root.replace(/[\\/]+$/, "")}${sep}${tail}`;
}

function fileIconColor(name: string, p: Palette): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".json") || lower.endsWith(".jsonl")) return p.warning;
  if ([".ts", ".tsx", ".js", ".jsx"].some((ext) => lower.endsWith(ext))) return p.info;
  if (
    [".rs", ".go", ".py", ".css", ".html", ".toml", ".yaml", ".yml", ".sh", ".mjs", ".cjs"].some(
      (ext) => lower.endsWith(ext),
    )
  ) {
    return p.thinking;
  }
  return p.graphite;
}

function fileIcon(name: string): any {
  const lower = name.toLowerCase();
  if (lower.endsWith(".json") || lower.endsWith(".jsonl")) return FileJson;
  if (
    [".ts", ".tsx", ".js", ".jsx", ".rs", ".go", ".py", ".css", ".html", ".toml", ".yaml", ".yml", ".sh", ".mjs", ".cjs"].some(
      (ext) => lower.endsWith(ext),
    )
  ) {
    return FileCode;
  }
  return FileText;
}

function TreeLevel(props: { wb: Workbench; p: Palette; path: string; depth: number }) {
  const wb = props.wb;
  const p = props.p;
  const path = props.path;
  const depth = props.depth;
  const entries = () => wb.files.tree()[path] ?? [];

  return (
    <Each of={entries()} key={(entry) => entry.path}>
      {(entry) => {
        const value = entry();
        const expanded = () => !!wb.files.expanded()[value.path];
        const selected = () => wb.files.previewPath() === value.path;
        const pad = SPACE.sm + depth * GAP.block;
        if (value.isDir) {
          return (
            <View style={{ gap: 0 }}>
              <View
                role="button"
                accessible
                accessibilityLabel={`目录 ${value.name}`}
                onPress={() => wb.toggleDir(value.path)}
                style={{
                  height: 29,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.tight,
                  paddingLeft: pad,
                  paddingRight: SPACE.sm,
                  borderRadius: 7,
                  borderCurve: "continuous",
                  backgroundColor: expanded() ? p.ash : "transparent",
                  ...EASE_OUT,
                }}
                hoverStyle={{ backgroundColor: p.ashHover }}
                activeStyle={{ backgroundColor: p.ashActive }}
              >
                <Icon
                  icon={ChevronRight}
                  size={12}
                  style={{
                    color: expanded() ? p.slate : p.mist,
                    flexShrink: 0,
                    transform: expanded() ? "rotate(90deg)" : "rotate(0deg)",
                    transitionProperty: "transform",
                    transitionDuration: 160,
                    transitionTimingFunction: "ease-out",
                  }}
                />
                <Icon
                  icon={expanded() ? FolderOpen : Folder}
                  size={14}
                  style={{ color: expanded() ? p.inkStrong : p.graphite, flexShrink: 0 }}
                />
                <Text
                  style={{
                    flex: 1,
                    fontSize: 12.5,
                    lineHeight: 17,
                    fontWeight: expanded() ? 600 : 500,
                    color: expanded() ? p.inkStrong : p.charcoal,
                    numberOfLines: 1,
                  }}
                >
                  {value.name}
                </Text>
              </View>
              <If when={expanded()}>
                {() => (
                  <View style={{ gap: 0 }}>
                    <If
                      when={wb.files.loadingDir() === value.path}
                      else={
                        <If when={wb.files.tree()[value.path] !== undefined}>
                          {() => (
                            <TreeLevel wb={wb} p={p} path={value.path} depth={depth + 1} />
                          )}
                        </If>
                      }
                    >
                      {() => (
                        <View
                          style={{
                            height: 26,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: GAP.tight,
                            paddingLeft: pad + GAP.block,
                          }}
                        >
                          <Spinner p={p} size={11} />
                          <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.mist }}>加载中…</Text>
                        </View>
                      )}
                    </If>
                  </View>
                )}
              </If>
            </View>
          );
        }
        const row = (
          <View
            role="button"
            accessible
            accessibilityLabel={`文件 ${value.name}`}
            dragValue={{ projectId: wb.selectedProjectId(), filePath: value.path }}
            tooltip={tip(p, `${value.path} · 拖到输入框引用`)}
            onPress={() => void wb.openFile(value.path)}
            style={{
              height: 29,
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.tight,
              paddingLeft: pad + GAP.block,
              paddingRight: SPACE.sm,
              borderRadius: 7,
              borderCurve: "continuous",
              borderWidth: 1,
              borderColor: selected() ? p.hairline : "transparent",
              backgroundColor: selected() ? p.paper : "transparent",
              boxShadow: selected() ? p.shadowCard : undefined,
              ...EASE_OUT,
            }}
            hoverStyle={{ backgroundColor: selected() ? p.paper : p.ashHover }}
            activeStyle={{ backgroundColor: p.ashActive }}
          >
            <Icon
              icon={fileIcon(value.name)}
              size={13}
              style={{ color: selected() ? p.inkStrong : fileIconColor(value.name, p), flexShrink: 0 }}
            />
            <Text
              style={{
                flex: 1,
                fontSize: 12.5,
                lineHeight: 17,
                fontWeight: selected() ? 600 : 400,
                color: selected() ? p.inkStrong : p.charcoal,
                numberOfLines: 1,
              }}
            >
              {value.name}
            </Text>
          </View>
        );
        const url = fileUrl(joinProjectPath(wb.selectedProject()?.path ?? "", value.path));
        return <ResourceMenu wb={wb} p={p} url={url} trigger={row} />;
      }}
    </Each>
  );
}

function OpenWithEditorMenuItem(props: {
  p: Palette;
  icon: any;
  label: string;
  badge?: string;
  checked?: boolean;
  onSelect: () => void;
}) {
  const p = props.p;
  return (
    <MenuItem
      onSelect={props.onSelect}
      style={{
        minHeight: 28,
        borderRadius: 6,
        paddingHorizontal: SPACE.sm,
        paddingVertical: SPACE.xs,
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.related,
      }}
      hoverStyle={{ backgroundColor: p.ash }}
    >
      <Icon
        icon={props.checked ? Check : props.icon}
        size={13}
        style={{ color: props.checked ? p.brand : p.graphite, flexShrink: 0 }}
      />
      <Text
        style={{
          flex: 1,
          fontSize: 12,
          lineHeight: 16,
          fontWeight: props.checked ? 600 : 400,
          color: props.checked ? p.inkStrong : p.charcoal,
          fontFamily: FONT_SANS,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
      <If when={!!props.badge}>
        <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.brand, fontWeight: 500, flexShrink: 0 }}>
          {props.badge}
        </Text>
      </If>
    </MenuItem>
  );
}

function OpenWithEditorButton(props: {
  wb: Workbench;
  p: Palette;
  targetPath: () => string;
  relativePath?: () => string | undefined;
  label: () => string;
  kind: "directory" | "file";
}) {
  const wb = props.wb;
  const p = props.p;

  const ensureLoaded = () => {
    if (!wb.editors.loaded() && !wb.editors.loading()) {
      void wb.refreshEditors({ silent: true });
    }
  };

  const openDefault = () => {
    const target = props.targetPath();
    if (!target) return;
    void wb.openTargetInEditor({
      path: target,
      relativePath: props.relativePath?.(),
      label: props.label(),
      kind: props.kind,
    });
  };

  const openWithSpecific = (editorId: string) => {
    const target = props.targetPath();
    if (!target) return;
    void wb.openTargetInEditor(
      {
        path: target,
        relativePath: props.relativePath?.(),
        label: props.label(),
        kind: props.kind,
      },
      { editorId },
    );
  };

  const preferredName = () => wb.editors.preferredEditor()?.name ?? "系统默认";
  const mainTip = () =>
    wb.editors.openMode() === "ask"
      ? `打开${props.kind === "directory" ? "项目" : "文件"}（每次打开时选择编辑器）`
      : `用 ${preferredName()} 打开${props.kind === "directory" ? "项目" : "文件"}`;

  return (
    <View
      style={{
        height: 24,
        flexDirection: "row",
        alignItems: "center",
        borderRadius: 6,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: p.hairline,
        backgroundColor: p.ash,
        overflow: "hidden",
        flexShrink: 0,
      }}
    >
      <View
        role="button"
        focusable
        accessible
        accessibilityLabel="以默认编辑器打开"
        tooltip={tip(p, mainTip())}
        onPress={openDefault}
        style={{
          height: 22,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.tight,
          paddingLeft: SPACE.sm,
          paddingRight: SPACE.xs,
          ...EASE_OUT,
        }}
        hoverStyle={{ backgroundColor: p.ashHover }}
        activeStyle={{ backgroundColor: p.ashActive }}
      >
        <Icon icon={ExternalLink} size={11.5} style={{ color: p.slate, flexShrink: 0 }} />
        <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 500, color: p.charcoal }}>
          打开
        </Text>
      </View>
      <View style={{ width: 1, height: 12, backgroundColor: p.hairlineStrong }} />
      <Menu
        placement="bottom"
        align="end"
        onOpenChange={({ open }) => {
          if (open) ensureLoaded();
        }}
        trigger={
          <View
            role="button"
            focusable
            accessible
            accessibilityLabel="选择编辑器打开"
            tooltip={tip(p, "选择打开方式与默认编辑器")}
            style={{
              width: 20,
              height: 22,
              alignItems: "center",
              justifyContent: "center",
              ...EASE_OUT,
            }}
            hoverStyle={{ backgroundColor: p.ashHover }}
            activeStyle={{ backgroundColor: p.ashActive }}
          >
            <Icon icon={ChevronDown} size={11} style={{ color: p.graphite }} />
          </View>
        }
        popupStyle={{
          width: 232,
          padding: SPACE.xs,
          backgroundColor: p.paper,
          borderWidth: 1,
          borderColor: p.hairlineStrong,
          borderRadius: 10,
          boxShadow: p.shadowModal,
        }}
      >
        <OpenWithEditorMenuItem
          p={p}
          icon={FolderOpen}
          label={fileManagerAction(props.kind)}
          onSelect={() => openWithSpecific("file-manager")}
        />
        <MenuSeparator style={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }} />
        <Text
          style={{
            fontSize: 10.5,
            lineHeight: 14,
            fontWeight: 600,
            color: p.mist,
            paddingHorizontal: SPACE.sm,
            paddingTop: SPACE.xs,
            paddingBottom: SPACE.xs,
          }}
        >
          {props.kind === "directory" ? "用编辑器打开当前项目" : "用编辑器打开当前文件"}
        </Text>
        <If
          when={wb.editors.list().length > 0}
          else={
            <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.mist, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs }}>
              {wb.editors.loading() ? "正在检测本机编辑器…" : "未检测到外部编辑器"}
            </Text>
          }
        >
          <Each of={wb.editors.list()} key={(item) => item.id}>
            {(getEditor) => {
              const editor = getEditor();
              const isPreferred = () => wb.editors.preferredEditor()?.id === editor.id;
              return (
                <OpenWithEditorMenuItem
                  p={p}
                  icon={editor.isSystem ? FolderOpen : Code}
                  label={editor.name}
                  badge={isPreferred() ? "默认" : undefined}
                  onSelect={() => openWithSpecific(editor.id)}
                />
              );
            }}
          </Each>
        </If>

        <MenuSeparator style={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }} />

        <Text
          style={{
            fontSize: 10.5,
            lineHeight: 14,
            fontWeight: 600,
            color: p.mist,
            paddingHorizontal: SPACE.sm,
            paddingTop: SPACE.sm,
            paddingBottom: SPACE.xs,
          }}
        >
          打开偏好
        </Text>
        <OpenWithEditorMenuItem
          p={p}
          icon={ExternalLink}
          label="使用默认编辑器直接打开"
          checked={wb.editors.openMode() === "default"}
          onSelect={() => void wb.setEditorOpenMode("default")}
        />
        <OpenWithEditorMenuItem
          p={p}
          icon={ExternalLink}
          label="每次打开时选择"
          checked={wb.editors.openMode() === "ask"}
          onSelect={() => void wb.setEditorOpenMode("ask")}
        />

        <MenuSeparator style={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }} />

        <OpenWithEditorMenuItem
          p={p}
          icon={RefreshCw}
          label="重新检测已安装编辑器"
          onSelect={() => void wb.refreshEditors()}
        />
        <OpenWithEditorMenuItem
          p={p}
          icon={Settings}
          label="默认编辑器设置…"
          onSelect={() => {
            wb.settingsCategory.set("general");
            wb.settingsOpen.set(true);
          }}
        />
      </Menu>
    </View>
  );
}

function FilesTab(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const project = wb.selectedProject;
  const previewPath = wb.files.previewPath;
  const preview = wb.files.preview;

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
      <If
        when={previewPath() !== null}
        else={
          <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
            <View
              style={{
                height: 38,
                flexShrink: 0,
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.related,
                paddingHorizontal: SPACE.md,
                borderBottomWidth: 1,
                borderBottomColor: p.hairline,
              }}
            >
              <Icon icon={FolderOpen} size={13} style={{ color: p.graphite, flexShrink: 0 }} />
              <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.slate, fontFamily: FONT_SANS, numberOfLines: 1 }} tooltip={tip(p, project()?.path ?? "")}>
                {!project() ? "未归属项目" : project()?.exists || project()?.kind === "chat" ? "项目文件" : "目录不存在"}
              </Text>
              <If when={!!project()?.path && (project()?.exists || project()?.kind === "chat")}>
                {() => (
                  <OpenWithEditorButton
                    wb={wb}
                    p={p}
                    targetPath={() => project()?.path ?? ""}
                    label={() => project()?.name ?? "当前项目"}
                    kind="directory"
                  />
                )}
              </If>
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel={wb.watch.enabled() ? "自动刷新已开启" : "自动刷新已关闭"}
                tooltip={tip(p, wb.watch.enabled() ? "自动刷新已开启：每 3 秒检查项目文件、Git 与会话变化" : "自动刷新已关闭，点击开启")}
                onPress={() => {
                  const next = !wb.watch.enabled();
                  wb.watch.enabled.set(next);
                  wb.showToast(next ? "已开启自动刷新" : "已关闭自动刷新");
                }}
                style={{
                  height: 22,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.tight,
                  paddingHorizontal: SPACE.sm,
                  borderRadius: 6,
                  borderCurve: "continuous",
                  borderWidth: 1,
                  borderColor: wb.watch.enabled() ? p.hairline : "transparent",
                  backgroundColor: wb.watch.enabled() ? p.ash : "transparent",
                  ...EASE_OUT,
                }}
                hoverStyle={{ backgroundColor: p.ashHover }}
                activeStyle={{ backgroundColor: p.ashActive }}
              >
                <View
                  style={{
                    width: 5.5,
                    height: 5.5,
                    borderRadius: 3,
                    backgroundColor: wb.watch.enabled() ? p.success : p.mist,
                  }}
                />
                <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 500, color: wb.watch.enabled() ? p.slate : p.mist }}>
                  {wb.watch.enabled() ? "自动" : "手动"}
                </Text>
              </View>
              <IconButton
                p={p}
                icon={RefreshCw}
                size={24}
                iconSize={12}
                tooltip="刷新文件树"
                onPress={() => wb.refreshFiles()}
              />
            </View>

            <If when={!!wb.files.error()}>
              {() => (
                <View
                  style={{
                    marginHorizontal: SPACE.md,
                    marginBottom: SPACE.sm,
                    flexDirection: "row",
                    alignItems: "flex-start",
                    gap: GAP.tight,
                    backgroundColor: p.dangerBg,
                    borderRadius: 7,
                    paddingHorizontal: SPACE.sm,
                    paddingVertical: SPACE.xs,
                  }}
                >
                  <Icon icon={CircleAlert} size={13} style={{ color: p.danger }} />
                  <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>{wb.files.error()}</Text>
                </View>
              )}
            </If>

            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <View style={{ paddingHorizontal: SPACE.sm, paddingTop: SPACE.xs, paddingBottom: SPACE.lg }}>
                <If
                  when={wb.files.tree()[""] !== undefined}
                  else={
                    <If when={wb.files.loadingDir() === "" && !!project() && (project()?.exists || project()?.kind === "chat")}>
                      {() => (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.md }}>
                          <Spinner p={p} size={13} />
                          <Text style={{ fontSize: 12, lineHeight: 17, color: p.graphite }}>正在读取目录…</Text>
                        </View>
                      )}
                    </If>
                  }
                >
                  {() => <TreeLevel wb={wb} p={p} path="" depth={0} />}
                </If>
                <If when={(wb.files.tree()[""]?.length ?? 0) === 0 && wb.files.tree()[""] !== undefined}>
                  <View style={{ alignItems: "center", paddingVertical: SPACE.xl, gap: GAP.related }}>
                    <View
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 10,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: p.ash,
                      }}
                    >
                      <Icon icon={FolderOpen} size={15} style={{ color: p.mist }} />
                    </View>
                    <Text style={{ fontSize: 12, lineHeight: 18, color: p.mist }}>目录为空。</Text>
                  </View>
                </If>
                <If when={!project() || (project()?.exists === false && project()?.kind !== "chat")}>
                  <View style={{ alignItems: "center", paddingVertical: SPACE.xl, paddingHorizontal: SPACE.panel, gap: GAP.related }}>
                    <View
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 10,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: p.ash,
                      }}
                    >
                      <Icon icon={FolderOpen} size={15} style={{ color: p.mist }} />
                    </View>
                    <Text style={{ fontSize: 12, lineHeight: 18, fontWeight: 500, color: p.charcoal, textAlign: "center" }}>
                      {!project() ? "未归属项目" : "目录不存在"}
                    </Text>
                    <Text style={{ fontSize: 11.5, lineHeight: 17, color: p.mist, textAlign: "center" }}>
                      {!project() ? "所属项目已不在当前工作区，无法浏览文件。" : "项目目录不在本机，无法浏览文件。"}
                    </Text>
                  </View>
                </If>
              </View>
            </Scroll>
          </View>
        }
      >
        {() => (
          <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
            {/* 预览头部 */}
            <View
              style={{
                height: 42,
                flexShrink: 0,
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.related,
                paddingHorizontal: SPACE.md,
                borderBottomWidth: 1,
                borderBottomColor: p.hairline,
              }}
            >
              <IconButton
                p={p}
                icon={ArrowLeft}
                size={24}
                iconSize={13}
                tooltip="返回文件树"
                onPress={() => wb.closePreview()}
              />
              <IconTile
                p={p}
                icon={fileIcon(preview()?.name ?? previewPath() ?? "")}
                tone="brand"
                size={27}
                iconSize={13}
                radius={8}
              />
              <View style={{ flex: 1, minWidth: 0, gap: 0 }}>
                <Text style={{ fontSize: 12.5, lineHeight: 16, fontWeight: 600, color: p.inkStrong, numberOfLines: 1 }}>
                  {preview()?.name ?? tailPath(previewPath() ?? "", 1)}
                </Text>
                <Text style={{ fontSize: 10.5, lineHeight: 13, color: p.mist, numberOfLines: 1 }}>
                  {preview() ? formatBytes(preview()?.size ?? 0) : ""}
                </Text>
              </View>
              <If when={!!preview()?.truncated && !isImageFilePath(preview()?.name ?? "")}>
                <Pill p={p} tone="warning">
                  已截断
                </Pill>
              </If>
              <If when={!!project()?.path && !!previewPath()}>
                {() => (
                  <OpenWithEditorButton
                    wb={wb}
                    p={p}
                    targetPath={() => joinProjectPath(project()?.path ?? "", previewPath() ?? "")}
                    relativePath={() => previewPath() ?? undefined}
                    label={() => preview()?.name ?? tailPath(previewPath() ?? "", 1)}
                    kind="file"
                  />
                )}
              </If>
              <IconButton
                p={p}
                icon={Copy}
                size={24}
                iconSize={12}
                tooltip="复制文件路径"
                accessibilityLabel="复制文件路径"
                onPress={() =>
                  void wb.copyText(
                    joinProjectPath(project()?.path ?? "", previewPath() ?? ""),
                    "已复制文件路径",
                  )
                }
              />
            </View>

            <View style={{ flex: 1, minHeight: 0, backgroundColor: p.paper }}>
              <If
                when={wb.files.loadingFile()}
                else={
                  <If when={!!wb.files.fileError()}>
                    {() => (
                      <View style={{ padding: SPACE.lg, flexDirection: "row", gap: GAP.related, alignItems: "flex-start" }}>
                        <Icon icon={CircleAlert} size={15} style={{ color: p.danger }} />
                        <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 19, color: p.danger }}>
                          {wb.files.fileError()}
                        </Text>
                      </View>
                    )}
                  </If>
                }
              >
                {() => (
                  <View style={{ flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: GAP.related }}>
                    <Spinner p={p} />
                    <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite }}>正在读取文件…</Text>
                  </View>
                )}
              </If>
              <If when={!wb.files.loadingFile() && !wb.files.fileError() && preview() !== null}>
                {() => <FilePreview wb={wb} p={p} />}
              </If>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

function ChevronRight_(props: { size: number; color: string }) {
  return <Icon icon={ChevronRight} size={props.size} style={{ color: props.color }} />;
}

function InfoRow(props: { p: Palette; label: string; value: string; mono?: boolean; lines?: number }) {
  const p = props.p;
  const text = props.value || "—";
  return (
    <View style={{ gap: GAP.tight, paddingVertical: SPACE.sm, borderTopWidth: 1, borderTopColor: p.hairline }}>
      <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 600, letterSpacing: 0.5, color: p.mist }}>
        {props.label}
      </Text>
      <Text
        tooltip={props.lines ? tip(p, text, { placement: "left", offset: SPACE.sm }) : undefined}
        style={{
          fontSize: 12,
          lineHeight: 18,
          color: p.charcoal,
          fontFamily: props.mono ? FONT_MONO : FONT_SANS,
          numberOfLines: props.lines,
        }}
      >
        {text}
      </Text>
    </View>
  );
}

function ContextTab(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const project = wb.selectedProject;
  const session = wb.selectedSession;
  const model = wb.chat.model;
  const pi = wb.pi;
  const engineState = wb.chat.status;
  const engineSession = wb.chat.sessionFile;

  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ paddingHorizontal: SPACE.md, paddingTop: SPACE.md, paddingBottom: SPACE.panel, gap: GAP.section }}>
        <View style={{ gap: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, marginBottom: SPACE.sm }}>
            <View style={{ width: 3, height: 10, borderRadius: 2, backgroundColor: p.brand }} />
            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
              当前上下文
            </Text>
          </View>
          <View style={{ backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairline, borderRadius: 10, paddingHorizontal: SPACE.md, boxShadow: "0 1px 2px rgba(9,9,11,0.03)" }}>
            <InfoRow p={p} label="项目" value={project()?.name ?? ""} />
            <InfoRow p={p} label="工作目录" value={project()?.path ?? ""} mono />
            <InfoRow p={p} label="会话" lines={2} value={session()?.title ?? (wb.view() === "new" ? "新会话（尚未发送）" : "未选择会话")} />
            <InfoRow p={p} label="会话文件" value={session()?.filePath ?? engineSession() ?? ""} mono />
            <InfoRow p={p} label="模型" value={model() ? `${model()?.provider} / ${model()?.name}` : session()?.model ?? ""} />
            <InfoRow p={p} label="思考强度" value={wb.chat.thinkingLevel() ?? ""} />
            <InfoRow p={p} label="引擎状态" value={engineState() || "idle"} />
          </View>
        </View>

        <View style={{ gap: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, marginBottom: SPACE.sm }}>
            <View style={{ width: 3, height: 10, borderRadius: 2, backgroundColor: p.thinking }} />
            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
              pi 运行时
            </Text>
          </View>
          <View style={{ backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairline, borderRadius: 10, paddingHorizontal: SPACE.md, boxShadow: "0 1px 2px rgba(9,9,11,0.03)" }}>
            <InfoRow p={p} label="状态" value={pi() ? (pi()?.available ? `可用 · ${pi()?.version}` : "未找到 pi CLI") : "检测中"} />
            <InfoRow p={p} label="命令" value={pi()?.command ?? ""} mono />
            <InfoRow p={p} label="Agent 目录" value={pi()?.agentDir ?? ""} mono />
          </View>
        </View>

        <View style={{ gap: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, marginBottom: SPACE.sm }}>
            <View style={{ width: 3, height: 10, borderRadius: 2, backgroundColor: p.brand }} />
            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
              应用
            </Text>
          </View>
          <View style={{ backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairline, borderRadius: 10, paddingHorizontal: SPACE.md, boxShadow: "0 1px 2px rgba(9,9,11,0.03)" }}>
            <InfoRow p={p} label="应用" value={wb.info()?.name ? `${wb.info()?.name} ${wb.info()?.version ?? ""}` : "PiDeck"} />
            <InfoRow p={p} label="外壳" value="NSH（Native Shell）· Ink Workbench" />
            <InfoRow p={p} label="主题" value={themeOption(wb.theme()).label} />
            <InfoRow p={p} label="数据目录" value={wb.info()?.dataDir ?? ""} mono />
          </View>
        </View>
      </View>
    </Scroll>
  );
}

function terminalVisibleOutput(text: string): string {
  return text.length > 60_000 ? `…（仅显示末尾 60000 字符）\n${text.slice(-60_000)}` : text;
}

function TerminalTab(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const tabs = wb.terminal.tabs;
  const active = wb.activeTerminal;
  const activeId = wb.terminal.activeId;
  let scrollRef: { scrollToEnd?: (options?: { animated?: boolean }) => void } | null = null;

  effect(() => {
    const tab = active();
    const key = `${tab?.id ?? ""}:${tab?.output.length ?? 0}:${tab?.running ? 1 : 0}`;
    void key;
    requestAnimationFrame(() => {
      scrollRef?.scrollToEnd?.({ animated: false });
    });
  });

  const submit = () => {
    const tab = active();
    if (!tab) return;
    if (!tab.running) {
      wb.showToast("终端进程已退出，请重启终端", "danger");
      return;
    }
    const text = wb.terminal.draft();
    wb.terminal.draft.set("");
    void wb.sendTerminal(text);
  };

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
      {/* 终端标签栏 */}
      <View
        style={{
          height: 34,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.group,
          paddingHorizontal: SPACE.xs,
          borderBottomWidth: 1,
          borderBottomColor: p.hairline,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.related }}>
          <Each of={tabs()} key={(tab) => tab.id}>
            {(item) => {
              const tab = item();
              const selected = () => activeId() === tab.id;
              return (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    height: 24,
                    maxWidth: 106,
                    flexShrink: 1,
                    minWidth: 0,
                    borderRadius: 6,
                    backgroundColor: selected() ? p.paper : "transparent",
                    borderWidth: 1,
                    borderColor: selected() ? p.hairlineStrong : "transparent",
                  }}
                >
                  <View
                    role="button"
                    focusable
                    accessible
                    accessibilityLabel={`终端标签 ${tab.title}`}
                    onPress={() => wb.selectTerminal(tab.id)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: GAP.tight,
                      paddingLeft: SPACE.sm,
                      paddingVertical: SPACE.xs,
                    }}
                    hoverStyle={{ opacity: 0.78 }}
                  >
                    <View
                      style={{
                        width: 5,
                        height: 5,
                        borderRadius: 3,
                        flexShrink: 0,
                        backgroundColor: tab.running ? p.success : p.mist,
                      }}
                    />
                    <Text
                      style={{
                        flexShrink: 1,
                        fontSize: 11,
                        lineHeight: 15,
                        fontWeight: selected() ? 600 : 500,
                        color: selected() ? p.inkStrong : p.graphite,
                        numberOfLines: 1,
                      }}
                    >
                      {tab.title}
                    </Text>
                  </View>
                  <View
                    role="button"
                    focusable
                    accessible
                    accessibilityLabel={`关闭终端 ${tab.title}`}
                    onPress={() => void wb.closeTerminal(tab.id)}
                    style={{ width: 18, height: 18, borderRadius: 4, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
                    hoverStyle={{ backgroundColor: p.ashHover }}
                    activeStyle={{ backgroundColor: p.ashActive }}
                  >
                    <Icon icon={X} size={10} style={{ color: p.mist }} />
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
        <IconButton
          p={p}
          icon={Plus}
          size={22}
          iconSize={13}
          tooltip="新建终端"
          accessibilityLabel="新建终端"
          disabled={wb.terminal.loading()}
          onPress={() => void wb.newTerminal()}
        />
        <IconButton
          p={p}
          icon={ChevronDown}
          size={22}
          iconSize={11}
          tooltip="选择终端类型"
          accessibilityLabel="选择终端类型"
          active={wb.terminal.shellPickerOpen()}
          onPress={() => wb.toggleTerminalShellPicker()}
        />
      </View>

      {/* 终端类型选择 */}
      <If when={wb.terminal.shellPickerOpen()}>
        {() => (
          <View
            style={{
              flexShrink: 0,
              paddingVertical: SPACE.xs,
              borderBottomWidth: 1,
              borderBottomColor: p.hairline,
              backgroundColor: p.paper,
            }}
          >
            <Each of={wb.terminal.shells()} key={(shell) => shell.id}>
              {(item) => {
                const shell = item();
                return (
                  <View
                    role="button"
                    focusable
                    accessible
                    accessibilityLabel={`新建 ${shell.label} 终端`}
                    onPress={() => {
                      if (shell.available) void wb.newTerminal(shell.id);
                    }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: GAP.related,
                      paddingHorizontal: SPACE.md,
                      paddingVertical: SPACE.xs,
                      opacity: shell.available ? 1 : 0.4,
                    }}
                    hoverStyle={{ backgroundColor: shell.available ? p.ashHover : "transparent" }}
                  >
                    <Icon icon={Terminal} size={12} style={{ color: p.graphite }} />
                    <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 15, color: p.inkStrong }}>{shell.label}</Text>
                    <If when={!!shell.default}>
                      {() => (
                        <Pill p={p} tone="neutral">
                          默认
                        </Pill>
                      )}
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        )}
      </If>

      <If when={!!wb.terminal.error()}>
        {() => (
          <View
            style={{
              marginHorizontal: SPACE.md,
              marginTop: SPACE.sm,
              flexDirection: "row",
              alignItems: "flex-start",
              gap: GAP.tight,
              backgroundColor: p.dangerBg,
              borderRadius: 7,
              paddingHorizontal: SPACE.sm,
              paddingVertical: SPACE.xs,
            }}
          >
            <Icon icon={CircleAlert} size={13} style={{ color: p.danger }} />
            <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>{wb.terminal.error()}</Text>
          </View>
        )}
      </If>

      {/* 无标签 / 加载中 */}
      <If when={tabs().length === 0}>
        {() => (
          <View style={{ flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", padding: SPACE.panel, gap: GAP.group }}>
            <If
              when={wb.terminal.loading()}
              else={
                <>
                  <View
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 9,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: p.ash,
                    }}
                  >
                    <Icon icon={Terminal} size={16} style={{ color: p.graphite }} />
                  </View>
                  <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite, textAlign: "center" }}>
                    当前项目还没有终端标签
                  </Text>
                  <View
                    role="button"
                    focusable
                    accessible
                    accessibilityLabel="打开第一个终端"
                    onPress={() => void wb.newTerminal()}
                    style={{
                      paddingHorizontal: SPACE.sm,
                      paddingVertical: SPACE.xs,
                      borderRadius: 7,
                      backgroundColor: p.ink,
                    }}
                    hoverStyle={{ opacity: 0.86 }}
                  >
                    <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.paper }}>新建终端</Text>
                  </View>
                </>
              }
            >
              {() => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                  <Spinner p={p} size={13} />
                  <Text style={{ fontSize: 12, lineHeight: 17, color: p.graphite }}>正在启动终端…</Text>
                </View>
              )}
            </If>
          </View>
        )}
      </If>

      {/* 当前终端 */}
      <If when={!!active()}>
        {() => {
          const tab = () => active()!;
          return (
            <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
              <View
                style={{
                  height: 30,
                  flexShrink: 0,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.tight,
                  paddingLeft: SPACE.md,
                  paddingRight: SPACE.sm,
                  backgroundColor: p.canvas,
                  borderBottomWidth: 1,
                  borderBottomColor: p.hairline,
                }}
              >
                <Icon icon={Terminal} size={11} style={{ color: tab().running ? p.success : p.mist }} />
                <Text
                  style={{ flex: 1, minWidth: 0, fontSize: 10.5, lineHeight: 14, color: p.graphite, numberOfLines: 1 }}
                  tooltip={tip(p, `${tab().shellLabel} · ${tab().cwd}`)}
                >
                  {tab().shellLabel} · {tab().cwd}
                </Text>
                <IconButton
                  p={p}
                  icon={Eraser}
                  size={22}
                  iconSize={12}
                  tooltip="清空终端输出"
                  accessibilityLabel="清空终端输出"
                  onPress={() => wb.clearTerminal(tab().id)}
                />
                <If when={tab().running}>
                  {() => (
                    <IconButton
                      p={p}
                      icon={Square}
                      size={22}
                      iconSize={11}
                      tooltip="停止终端进程"
                      accessibilityLabel="停止终端进程"
                      onPress={() => void wb.stopTerminal(tab().id)}
                    />
                  )}
                </If>
                <IconButton
                  p={p}
                  icon={RotateCcw}
                  size={22}
                  iconSize={12}
                  tooltip="重启终端"
                  accessibilityLabel="重启终端"
                  onPress={() => void wb.restartTerminal(tab().id)}
                />
              </View>

              <Scroll
                ref={(ref) => {
                  scrollRef = ref;
                }}
                style={{ flex: 1, minHeight: 0, backgroundColor: p.paper }}
              >
                <View style={{ paddingHorizontal: SPACE.md, paddingTop: SPACE.sm, paddingBottom: SPACE.lg }}>
                  <Text
                    style={{
                      fontSize: 11.5,
                      lineHeight: 17,
                      fontFamily: FONT_MONO,
                      color: tab().running ? p.charcoal : p.graphite,
                    }}
                  >
                    {terminalVisibleOutput(tab().output)}
                  </Text>
                </View>
              </Scroll>

              <View
                style={{
                  flexShrink: 0,
                  paddingHorizontal: SPACE.sm,
                  paddingTop: SPACE.sm,
                  paddingBottom: SPACE.sm,
                  borderTopWidth: 1,
                  borderTopColor: p.hairline,
                  backgroundColor: p.canvasRaised,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.tight,
                    paddingHorizontal: SPACE.sm,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: tab().running ? p.hairlineStrong : p.hairline,
                    backgroundColor: p.paper,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: 12,
                      lineHeight: 16,
                      color: tab().running ? p.accent : p.mist,
                    }}
                  >
                    ❯
                  </Text>
                  <Input
                    autoFocus
                    value={wb.terminal.draft()}
                    onChange={({ value }) => wb.terminal.draft.set(value)}
                    onSubmit={() => submit()}
                    submitBehavior="submit"
                    accessibilityLabel="终端命令输入"
                    placeholder={tab().running ? "输入命令，Enter 执行" : "进程已退出，点击重启后继续输入"}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      height: 32,
                      paddingHorizontal: 0,
                      borderWidth: 0,
                      backgroundColor: "transparent",
                      color: p.charcoal,
                      fontSize: 12,
                      lineHeight: 17,
                      fontFamily: FONT_MONO,
                      placeholderColor: p.mist,
                      caretColor: p.ink,
                    }}
                  />
                </View>
              </View>
            </View>
          );
        }}
      </If>
    </View>
  );
}

export function Drawer(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const tab = wb.drawerTab;
  const tabs: { id: DrawerTab; label: string; icon: any }[] = [
    { id: "context", label: "上下文", icon: Info },
    { id: "files", label: "文件", icon: FolderOpen },
    { id: "git", label: "Git", icon: GitBranch },
    { id: "terminal", label: "终端", icon: Terminal },
  ];

  return (
    <View
      style={{
        width: "100%",
        height: "100%",
        minHeight: 0,
        flexDirection: "column",
        backgroundColor: p.canvasRaised,
      }}
    >
      <View
        style={{
          height: 48,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
          paddingLeft: SPACE.xs,
          paddingRight: SPACE.sm,
          borderBottomWidth: 1,
          borderBottomColor: p.hairline,
        }}
      >
        <Tabs
          orientation="horizontal"
          accessibilityLabel="抽屉标签"
          indicatorStyle={{ height: 1.5, backgroundColor: p.inkStrong, bottom: 0, borderRadius: 999 }}
          style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "stretch", height: 48 }}
        >
          <Each of={tabs} key={(item) => item.id}>
            {(item) => {
              const selected = () => tab() === item().id;
              return (
                <Tab
                  selected={selected()}
                  onPress={() => wb.setDrawerTab(item().id)}
                  style={{
                    height: 48,
                    flexGrow: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: SPACE.xs,
                    justifyContent: "center",
                    ...EASE_OUT,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                    <Icon
                      icon={item().icon}
                      size={12}
                      style={{ color: selected() ? p.inkStrong : p.graphite, flexShrink: 0 }}
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        lineHeight: 16,
                        fontWeight: selected() ? 600 : 500,
                        color: selected() ? p.inkStrong : p.graphite,
                        fontFamily: FONT_SANS,
                        numberOfLines: 1,
                      }}
                    >
                      {item().label}
                    </Text>
                  </View>
                </Tab>
              );
            }}
          </Each>
        </Tabs>
        <IconButton
          p={p}
          icon={X}
          size={28}
          iconSize={14}
          tooltip="关闭抽屉"
          accessibilityLabel="关闭抽屉"
          onPress={() => wb.toggleDrawer()}
        />
      </View>

      <View style={{ flex: 1, minHeight: 0 }}>
        <If when={tab() === "files"}>
          {() => <FilesTab wb={wb} p={p} />}
        </If>
        <If when={tab() === "git"}>
          {() => <GitTab wb={wb} p={p} />}
        </If>
        <If when={tab() === "terminal"}>
          {() => <TerminalTab wb={wb} p={p} />}
        </If>
        <If when={tab() === "context"}>
          {() => <ContextTab wb={wb} p={p} />}
        </If>
      </View>
    </View>
  );
}