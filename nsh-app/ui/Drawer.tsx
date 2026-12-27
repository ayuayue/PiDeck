import { effect, Scroll, signal, Text, View } from "nsh";
import { Input, Editor, Tab, Tabs } from "nsh/base";
import { Icon } from "./icon";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Cloud,
  Copy,
  Eraser,
  FileCode,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  GitCommit,
  Info,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Terminal,
  X,
} from "nsh-icon-lucide";
import type { FileEntry, GitFile } from "./api";
import type { Palette } from "./theme";
import { EASE_OUT, FONT_MONO, FONT_SANS, tailPath, themeOption } from "./theme";
import type { DrawerTab, Workbench } from "./workbench";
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
        const pad = 8 + depth * 14;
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
                  gap: 6,
                  paddingLeft: pad,
                  paddingRight: 8,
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
                            gap: 6,
                            paddingLeft: pad + 17,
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
        return (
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
              gap: 6,
              paddingLeft: pad + 17,
              paddingRight: 8,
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
      }}
    </Each>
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
                gap: 7,
                paddingHorizontal: 14,
                borderBottomWidth: 1,
                borderBottomColor: p.hairline,
              }}
            >
              <Icon icon={FolderOpen} size={13} style={{ color: p.graphite, flexShrink: 0 }} />
              <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.slate, fontFamily: FONT_SANS, numberOfLines: 1 }} tooltip={tip(p, project()?.path ?? "")}>
                {!project() ? "未归属项目" : project()?.exists || project()?.kind === "chat" ? "项目文件" : "目录不存在"}
              </Text>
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
                  gap: 4.5,
                  paddingHorizontal: 7,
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
                    marginHorizontal: 10,
                    marginBottom: 8,
                    flexDirection: "row",
                    alignItems: "flex-start",
                    gap: 6,
                    backgroundColor: p.dangerBg,
                    borderRadius: 7,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                  }}
                >
                  <Icon icon={CircleAlert} size={13} style={{ color: p.danger, marginTop: 1 }} />
                  <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>{wb.files.error()}</Text>
                </View>
              )}
            </If>

            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <View style={{ paddingHorizontal: 8, paddingTop: 6, paddingBottom: 16, gap: 1 }}>
                <If
                  when={wb.files.tree()[""] !== undefined}
                  else={
                    <If when={wb.files.loadingDir() === "" && !!project() && (project()?.exists || project()?.kind === "chat")}>
                      {() => (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 12 }}>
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
                  <View style={{ alignItems: "center", paddingVertical: 26, gap: 8 }}>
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
                  <View style={{ alignItems: "center", paddingVertical: 26, paddingHorizontal: 20, gap: 8 }}>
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
                gap: 7,
                paddingHorizontal: 10,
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
              <If when={!!preview()?.truncated}>
                <Pill p={p} tone="warning">
                  已截断
                </Pill>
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
                      <View style={{ padding: 16, flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
                        <Icon icon={CircleAlert} size={15} style={{ color: p.danger, marginTop: 2 }} />
                        <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 19, color: p.danger }}>
                          {wb.files.fileError()}
                        </Text>
                      </View>
                    )}
                  </If>
                }
              >
                {() => (
                  <View style={{ flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8 }}>
                    <Spinner p={p} />
                    <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite }}>正在读取文件…</Text>
                  </View>
                )}
              </If>
              <If when={!wb.files.loadingFile() && !wb.files.fileError() && preview() !== null}>
                {() => (
                  <If
                    when={preview()?.binary}
                    else={
                      <View style={{ flex: 1, minHeight: 0 }}>
                        <Editor
                          value={preview()?.content ?? ""}
                          language={preview()?.name ?? "text"}
                          readOnly
                          lineNumbers
                          softWrap
                          folding={false}
                          activeLine={false}
                          fontSize={12.5}
                          lineHeight={20}
                          fontFamily={FONT_MONO}
                          style={{
                            flex: 1,
                            minHeight: 0,
                            backgroundColor: p.paper,
                          }}
                        />
                      </View>
                    }
                  >
                    {() => (
                      <View style={{ padding: 16, gap: 8 }}>
                        <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: 500, color: p.inkStrong }}>
                          二进制文件，无法预览
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: p.graphite }}>
                          {preview()?.name} · {formatBytes(preview()?.size ?? 0)}
                        </Text>
                      </View>
                    )}
                  </If>
                )}
              </If>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

function statusColor(code: string, p: Palette): string {
  if (code === "M") return p.warning;
  if (code === "A") return p.success;
  if (code === "D") return p.danger;
  if (code === "R" || code === "C") return p.info;
  if (code === "?" || code === "!") return p.mist;
  return p.graphite;
}

function statusBg(code: string, p: Palette): string {
  if (code === "M") return p.warningBg;
  if (code === "A") return p.successBg;
  if (code === "D") return p.dangerBg;
  if (code === "R" || code === "C") return p.thinkingBg;
  return p.ash;
}

function diffLineColor(line: string, p: Palette): { color: string; bg?: string; weight?: number } {
  if (line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("new file") || line.startsWith("deleted file") || line.startsWith("rename ")) {
    return { color: p.slate, weight: 600 };
  }
  if (line.startsWith("@@")) return { color: p.info, bg: "rgba(29,78,216,0.06)" };
  if (line.startsWith("+")) return { color: p.success, bg: p.successBg };
  if (line.startsWith("-")) return { color: p.danger, bg: p.dangerBg };
  return { color: p.charcoal };
}

function gitFileIsStaged(file: GitFile): boolean {
  return file.index !== " " && file.index !== "?";
}

function gitFileCanDiscard(file: GitFile): boolean {
  return file.index === "?" || (file.worktree !== " " && file.worktree !== "?");
}

function GitMiniButton(props: {
  p: Palette;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: "neutral" | "accent" | "danger";
}) {
  const p = props.p;
  const accent = () => props.tone === "accent";
  const danger = () => props.tone === "danger";
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={props.label}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        paddingHorizontal: 7,
        paddingVertical: 3,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: accent() ? p.brand : danger() ? "transparent" : p.hairlineStrong,
        backgroundColor: accent() ? p.brand : danger() ? p.dangerBg : p.paper,
        opacity: props.disabled ? 0.45 : 1,
        flexShrink: 0,
        ...EASE_OUT,
      }}
      hoverStyle={{
        backgroundColor: accent() ? p.brandHover : danger() ? p.dangerBg : p.ashHover,
        borderColor: accent() ? p.brandHover : danger() ? "transparent" : p.hairlineBold,
      }}
      activeStyle={{ backgroundColor: accent() ? p.brandHover : danger() ? p.dangerBg : p.ashActive }}
    >
      <Text
        style={{
          fontSize: 11,
          lineHeight: 14,
          fontWeight: accent() ? 600 : 500,
          color: accent() ? p.onBrand : danger() ? p.danger : p.graphite,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function DiffView(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const selected = () => wb.git.selectedPath() ?? "";
  const selectedFile = () => wb.git.status()?.files.find((file) => file.path === selected()) ?? null;
  const diff = () => {
    const raw = wb.git.diff() ?? "";
    const lines = raw.split(/\r?\n/);
    if (lines.length > 1600) return lines.slice(0, 1600);
    return lines;
  };

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
      <View
        style={{
          height: 42,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          borderBottomWidth: 1,
          borderBottomColor: p.hairline,
        }}
      >
        <IconButton
          p={p}
          icon={ArrowLeft}
          size={24}
          iconSize={13}
          tooltip="返回变更列表"
          onPress={() => {
            wb.git.selectedPath.set(null);
            wb.git.diff.set("");
          }}
        />
        <IconTile p={p} icon={fileIcon(selected())} tone="brand" size={26} iconSize={13} radius={7} />
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 11.5,
            lineHeight: 16,
            fontWeight: 600,
            fontFamily: FONT_MONO,
            color: p.inkStrong,
            numberOfLines: 1,
          }}
          tooltip={tip(p, selected())}
        >
          {selected()}
        </Text>
        <If when={!!selectedFile()}>
          {() => {
            const file = () => selectedFile()!;
            const staged = () => gitFileIsStaged(file());
            const busy = () => wb.git.actionBusy() !== "" || wb.git.diffLoading();
            return (
              <GitMiniButton
                p={p}
                label={staged() ? "取消暂存" : "暂存"}
                tone={staged() ? "neutral" : "accent"}
                disabled={busy()}
                onPress={() => {
                  if (staged()) void wb.unstageFiles([file().path]);
                  else void wb.stageFiles([file().path]);
                }}
              />
            );
          }}
        </If>
        <If when={!!selectedFile() && gitFileCanDiscard(selectedFile()!)}>
          {() => {
            const file = () => selectedFile()!;
            const armed = () => wb.git.discardConfirm() === file().path;
            const busy = () => wb.git.actionBusy() !== "" || wb.git.diffLoading();
            return (
              <GitMiniButton
                p={p}
                label={armed() ? "确认丢弃" : "丢弃"}
                tone="danger"
                disabled={busy()}
                onPress={() => {
                  if (armed()) void wb.discardFiles([file().path]);
                  else wb.git.discardConfirm.set(file().path);
                }}
              />
            );
          }}
        </If>
        <If when={wb.git.diffLoading()}>
          {() => <Spinner p={p} size={12} />}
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
              joinProjectPath(wb.selectedProject()?.path ?? "", selected()),
              "已复制文件路径",
            )
          }
        />
        <IconButton
          p={p}
          icon={RefreshCw}
          size={24}
          iconSize={12}
          tooltip="刷新 diff"
          onPress={() => void wb.selectGitFile(selected())}
        />
      </View>

      <If when={!!wb.git.diffError()}>
        {() => (
          <View style={{ padding: 12, flexDirection: "row", gap: 7, alignItems: "flex-start" }}>
            <Icon icon={CircleAlert} size={14} style={{ color: p.danger, marginTop: 2 }} />
            <Text style={{ flex: 1, fontSize: 12, lineHeight: 18, color: p.danger }}>{wb.git.diffError()}</Text>
          </View>
        )}
      </If>

      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingVertical: 8, backgroundColor: p.paper, minWidth: "100%" }}>
          <If
            when={!wb.git.diffLoading() && !wb.git.diffError() && (wb.git.diff() ?? "").trim().length === 0}
            else={
              <Each of={diff()} key={(line, index) => `${index}-${line.slice(0, 24)}`}>
                {(line, index) => {
                  const style = () => diffLineColor(line(), p);
                  return (
                    <View
                      style={{
                        flexDirection: "row",
                        paddingHorizontal: 10,
                        backgroundColor: style().bg,
                      }}
                    >
                      <Text
                        style={{
                          width: 30,
                          flexShrink: 0,
                          fontSize: 10.5,
                          lineHeight: 17,
                          fontFamily: FONT_MONO,
                          color: p.mist,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {index() + 1}
                      </Text>
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 11.5,
                          lineHeight: 17,
                          fontFamily: FONT_MONO,
                          color: style().color,
                          fontWeight: style().weight ?? 400,
                        }}
                      >
                        {line() || " "}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            }
          >
            {() => (
              <Text style={{ paddingHorizontal: 12, paddingVertical: 10, fontSize: 12, lineHeight: 18, color: p.mist }}>
                没有可显示的 diff 内容。
              </Text>
            )}
          </If>
          <If when={diff().length >= 1600}>
            <Text style={{ paddingHorizontal: 12, paddingVertical: 8, fontSize: 11, lineHeight: 15, color: p.warning }}>
              diff 过长，仅显示前 1600 行。
            </Text>
          </If>
        </View>
      </Scroll>
    </View>
  );
}

function GitTab(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const selected = wb.git.selectedPath;
  return (
    <If when={!!selected()} else={<GitList wb={wb} p={p} />}>
      {() => <DiffView wb={wb} p={p} />}
    </If>
  );
}

function GitList(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const status = wb.git.status;
  const project = wb.selectedProject;
  const files = () => status()?.files ?? [];
  const stagedFiles = () => files().filter(gitFileIsStaged);
  const hasUnstaged = () => files().some((file) => !gitFileIsStaged(file));
  const busy = () => wb.git.actionBusy() !== "";
  const commitFocused = signal(false);
  const branchFocused = signal(false);

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
      <View
        style={{
          height: 36,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          borderBottomWidth: 1,
          borderBottomColor: p.hairline,
        }}
      >
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel="切换分支"
          onPress={() => wb.git.branchPickerOpen.set(!wb.git.branchPickerOpen())}
          style={{
            flex: 1,
            minWidth: 0,
            height: 25,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 7,
            borderRadius: 6,
            backgroundColor: p.brandSoft,
            borderWidth: 1,
            borderColor: p.brandBorder,
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.brandSoft }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={GitBranch} size={12} style={{ color: p.brand, flexShrink: 0 }} />
          <Text style={{ flexShrink: 1, fontSize: 11.5, lineHeight: 16, fontWeight: 600, color: p.inkStrong, numberOfLines: 1 }}>
            {status()?.isRepo ? status()?.branch || wb.git.branches()?.current || "HEAD" : "Git"}
          </Text>
          <If when={status()?.isRepo}>
            {() => (
              <Icon
                icon={ChevronDown}
                size={11}
                style={{
                  color: p.brand,
                  flexShrink: 0,
                  transform: wb.git.branchPickerOpen() ? "rotate(180deg)" : "rotate(0deg)",
                  transitionProperty: "transform",
                  transitionDuration: 160,
                  transitionTimingFunction: "ease-out",
                }}
              />
            )}
          </If>
        </View>
        <If when={status()?.isRepo && hasUnstaged()}>
          {() => (
            <GitMiniButton
              p={p}
              label="全部暂存"
              disabled={busy()}
              onPress={() => {
                const paths = files().filter((file) => !gitFileIsStaged(file)).map((file) => file.path);
                void wb.stageFiles(paths);
              }}
            />
          )}
        </If>
        <If when={status()?.isRepo && files().length > 0 && !wb.git.discardAllConfirm()}>
          {() => (
            <GitMiniButton
              p={p}
              label="全部丢弃"
              tone="danger"
              disabled={busy()}
              onPress={() => wb.git.discardAllConfirm.set(true)}
            />
          )}
        </If>
        <IconButton
          p={p}
          icon={RefreshCw}
          size={24}
          iconSize={12}
          tooltip="刷新 Git 状态"
          onPress={() => void wb.refreshGit()}
        />
      </View>

      <If when={!!status()?.isRepo}>
        {() => {
          const upstream = () => status()?.upstream ?? "";
          const ahead = () => status()?.ahead ?? 0;
          const behind = () => status()?.behind ?? 0;
          const gone = () => !!status()?.upstreamGone;
          const syncLabel = () => {
            if (!upstream()) return "未关联远程分支，首次推送将关联 origin";
            if (gone()) return "远程分支已删除，推送可重新创建";
            const parts: string[] = [];
            if (ahead() > 0) parts.push(`领先 ${ahead()}`);
            if (behind() > 0) parts.push(`落后 ${behind()}`);
            return parts.length > 0 ? parts.join(" · ") : "已同步";
          };
          const syncColor = () => {
            if (gone()) return p.danger;
            if (ahead() + behind() > 0) return p.brand;
            if (upstream()) return p.success;
            return p.mist;
          };
          return (
            <View
              style={{
                marginHorizontal: 12,
                marginTop: 10,
                marginBottom: 8,
                paddingHorizontal: 11,
                paddingVertical: 8,
                borderRadius: 10,
                borderCurve: "continuous",
                backgroundColor: p.paper,
                borderWidth: 1,
                borderColor: p.hairline,
                boxShadow: p.shadowCard,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
              }}
            >
              <View
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 7,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: syncColor() === p.danger ? p.dangerBg : upstream() ? p.brandSoft : p.ash,
                  flexShrink: 0,
                }}
              >
                <Icon icon={Cloud} size={13} style={{ color: upstream() && syncColor() !== p.danger ? p.brand : syncColor() }} />
              </View>
              <View style={{ flex: 1, minWidth: 0, flexDirection: "column", gap: 1 }}>
                <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.inkStrong, numberOfLines: 1 }}>
                  {upstream() || "未关联远程分支"}
                </Text>
                <Text
                  style={{
                    fontSize: 10.5,
                    lineHeight: 14,
                    color: syncColor(),
                    numberOfLines: 1,
                  }}
                >
                  {syncLabel()}
                </Text>
              </View>
              <GitMiniButton
                p={p}
                label="拉取"
                disabled={busy() || !upstream() || gone()}
                onPress={() => void wb.pullBranch()}
              />
              <GitMiniButton p={p} label="推送" tone="accent" disabled={busy()} onPress={() => void wb.pushBranch()} />
            </View>
          );
        }}
      </If>

      <If when={wb.git.discardAllConfirm()}>
        {() => (
          <View
            style={{
              marginHorizontal: 10,
              marginBottom: 8,
              gap: 7,
              backgroundColor: p.dangerBg,
              borderRadius: 7,
              paddingHorizontal: 8,
              paddingVertical: 7,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
              <Icon icon={CircleAlert} size={13} style={{ color: p.danger, marginTop: 1 }} />
              <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>
                将丢弃所有已暂存和未暂存改动，并删除未跟踪文件与目录，操作不可恢复。
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
              <GitMiniButton
                p={p}
                label="取消丢弃"
                disabled={busy()}
                onPress={() => wb.git.discardAllConfirm.set(false)}
              />
              <GitMiniButton
                p={p}
                label="确认丢弃全部"
                tone="danger"
                disabled={busy()}
                onPress={() => void wb.discardAllChanges()}
              />
            </View>
          </View>
        )}
      </If>

      <If when={wb.git.branchPickerOpen() && !!status()?.isRepo}>
        {() => {
          const names = () => wb.git.branches()?.branches ?? [];
          const current = () => wb.git.branches()?.current ?? status()?.branch ?? "";
          return (
            <View
              style={{
                marginHorizontal: 10,
                marginBottom: 8,
                padding: 4,
                gap: 1,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: p.hairlineStrong,
                backgroundColor: p.paper,
                boxShadow: "0 4px 14px rgba(9,9,11,0.07)",
              }}
            >
              <If
                when={names().length > 0}
                else={
                  <Text style={{ paddingHorizontal: 8, paddingVertical: 6, fontSize: 11.5, lineHeight: 16, color: p.mist }}>
                    没有本地分支
                  </Text>
                }
              >
                {() => (
                  <Each of={names()} key={(name) => name}>
                    {(name) => {
                      const branchName = name();
                      const isCurrent = () => current() === branchName;
                      return (
                        <View
                          role="button"
                          focusable
                          accessible
                          accessibilityLabel={`切换到分支 ${branchName}`}
                          onPress={() => {
                            if (!isCurrent() && !busy()) void wb.checkoutBranch(branchName);
                          }}
                          style={{
                            minHeight: 28,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 6,
                            backgroundColor: isCurrent() ? p.brandSoft : "transparent",
                            ...EASE_OUT,
                          }}
                          hoverStyle={{ backgroundColor: isCurrent() ? p.brandSoft : p.ashHover }}
                          activeStyle={{ backgroundColor: p.ashActive }}
                        >
                          <Icon
                            icon={GitBranch}
                            size={12}
                            style={{ color: isCurrent() ? p.brand : p.mist, flexShrink: 0 }}
                          />
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 12,
                              lineHeight: 16,
                              fontWeight: isCurrent() ? 600 : 400,
                              color: isCurrent() ? p.inkStrong : p.charcoal,
                              numberOfLines: 1,
                            }}
                          >
                            {branchName}
                          </Text>
                          <If when={isCurrent()}>
                            {() => (
                              <View
                                style={{
                                  paddingHorizontal: 5,
                                  paddingVertical: 1,
                                  borderRadius: 4,
                                  backgroundColor: p.brandSoft,
                                }}
                              >
                                <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 600, color: p.brand }}>
                                  当前
                                </Text>
                              </View>
                            )}
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                )}
              </If>
              <View
                style={{
                  marginTop: 4,
                  paddingTop: 6,
                  paddingHorizontal: 4,
                  borderTopWidth: 1,
                  borderTopColor: p.hairline,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <Input
                  value={wb.git.branchCreateName()}
                  onChange={({ value }) => wb.git.branchCreateName.set(value)}
                  onSubmit={() => void wb.createBranch(wb.git.branchCreateName())}
                  onFocus={() => branchFocused.set(true)}
                  onBlur={() => branchFocused.set(false)}
                  placeholder="新分支名称…"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    height: 28,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: branchFocused() ? p.brandBorder : p.hairlineStrong,
                    backgroundColor: p.canvas,
                    paddingHorizontal: 8,
                    fontSize: 12,
                    lineHeight: 16,
                    fontFamily: FONT_SANS,
                    color: p.charcoal,
                    placeholderColor: p.mist,
                    caretColor: p.brand,
                    boxShadow: branchFocused() ? `0 0 0 2px ${p.brandSoft}` : undefined,
                    transitionProperty: "border-color, box-shadow, background-color",
                    transitionDuration: 160,
                    transitionTimingFunction: "ease-out",
                  }}
                />
                <GitMiniButton
                  p={p}
                  label="创建并切换分支"
                  tone="accent"
                  disabled={busy() || wb.git.branchCreateName().trim().length === 0}
                  onPress={() => void wb.createBranch(wb.git.branchCreateName())}
                />
              </View>
            </View>
          );
        }}
      </If>

      <If when={!!wb.git.error()}>
        {() => (
          <View
            style={{
              marginHorizontal: 10,
              marginBottom: 8,
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 6,
              backgroundColor: p.dangerBg,
              borderRadius: 7,
              paddingHorizontal: 8,
              paddingVertical: 6,
            }}
          >
            <Icon icon={CircleAlert} size={13} style={{ color: p.danger, marginTop: 1 }} />
            <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>
              {wb.git.error()}
            </Text>
          </View>
        )}
      </If>

      <If
        when={!wb.git.loading() || status() !== null}
        else={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 14 }}>
            <Spinner p={p} size={13} />
            <Text style={{ fontSize: 12, lineHeight: 17, color: p.graphite }}>正在检查 Git 状态…</Text>
          </View>
        }
      >
        {() => (
          <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
            <If
              when={status()?.isRepo}
              else={
                <View style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 4 }}>
                  <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.charcoal }}>
                    {project()?.kind === "chat" ? "聊天会话项目没有本地工作目录。" : "当前目录不是 Git 仓库。"}
                  </Text>
                  <Text style={{ fontSize: 11.5, lineHeight: 17, color: p.mist }}>
                    {project()?.path ?? ""}
                  </Text>
                </View>
              }
            >
              {() => (
                <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                  <View
                    style={{
                      marginHorizontal: 10,
                      marginTop: 8,
                      marginBottom: 8,
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: 9,
                      backgroundColor: p.paper,
                      borderWidth: 1,
                      borderColor: p.hairline,
                      boxShadow: "0 1px 2px rgba(9,9,11,0.04)",
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <View
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 7,
                        alignItems: "center",
                        justifyContent: "center",
                        backgroundColor: status()?.clean ? p.successBg : p.brandSoft,
                        flexShrink: 0,
                      }}
                    >
                      <Icon
                        icon={status()?.clean ? Check : GitCommit}
                        size={13}
                        style={{ color: status()?.clean ? p.success : p.brand }}
                      />
                    </View>
                    <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, fontWeight: 600, color: p.inkStrong, numberOfLines: 1 }}>
                      未提交变更
                    </Text>
                    <If when={status()?.clean}>
                      {() => (
                        <Pill p={p} tone="success">
                          干净
                        </Pill>
                      )}
                    </If>
                    <If when={!status()?.clean}>
                      {() => (
                        <Pill p={p} tone="warning">
                          {status()?.files.length ?? 0} 项
                        </Pill>
                      )}
                    </If>
                  </View>

                  <If when={(status()?.files.length ?? 0) > 0}>
                    {() => (
                      <View
                        style={{
                          marginHorizontal: 10,
                          marginBottom: 8,
                          gap: 6,
                        }}
                      >
                        <Input
                          value={wb.git.commitMessage()}
                          onChange={({ value }) => wb.git.commitMessage.set(value)}
                          onFocus={() => commitFocused.set(true)}
                          onBlur={() => commitFocused.set(false)}
                          placeholder="提交信息，例如：feat: 完成 Git 暂存与提交"
                          style={{
                            height: 32,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: commitFocused() ? p.brandBorder : p.hairlineStrong,
                            backgroundColor: p.canvas,
                            paddingHorizontal: 9,
                            fontSize: 12.5,
                            lineHeight: 17,
                            fontFamily: FONT_SANS,
                            color: p.charcoal,
                            placeholderColor: p.mist,
                            caretColor: p.brand,
                            boxShadow: commitFocused() ? `0 0 0 2px ${p.brandSoft}` : undefined,
                            transitionProperty: "border-color, box-shadow, background-color",
                            transitionDuration: 160,
                            transitionTimingFunction: "ease-out",
                          }}
                        />
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <Text style={{ flex: 1, fontSize: 11, lineHeight: 14, color: p.mist }}>
                            已暂存 {stagedFiles().length} 项
                          </Text>
                          <GitMiniButton
                            p={p}
                            label={wb.git.actionBusy() === "commit" ? "提交中…" : "提交"}
                            tone="accent"
                            disabled={busy() || stagedFiles().length === 0 || wb.git.commitMessage().trim().length === 0}
                            onPress={() => void wb.commitStaged()}
                          />
                        </View>
                      </View>
                    )}
                  </If>

                  <Scroll style={{ flex: 1, minHeight: 0 }}>
                    <View style={{ paddingHorizontal: 6, paddingBottom: 12, gap: 1 }}>
                      <If
                        when={(status()?.files.length ?? 0) > 0}
                        else={
                          <View style={{ alignItems: "center", paddingVertical: 22, gap: 7 }}>
                            <View
                              style={{
                                width: 30,
                                height: 30,
                                borderRadius: 9,
                                alignItems: "center",
                                justifyContent: "center",
                                backgroundColor: p.successBg,
                              }}
                            >
                              <Icon icon={Check} size={14} style={{ color: p.success }} />
                            </View>
                            <Text style={{ fontSize: 12, lineHeight: 18, color: p.mist }}>
                              工作区干净，没有未提交的改动。
                            </Text>
                          </View>
                        }
                      >
                        {() => (
                          <Each of={status()?.files ?? []} key={(file) => `${file.path}:${file.index}:${file.worktree}`}>
                            {(file) => {
                              const value: GitFile = file();
                              const code = (value.worktree !== " " && value.worktree !== "?" ? value.worktree : value.index || value.worktree || "M").trim() || "M";
                              const color = statusColor(code === "?" ? "?" : code[0] ?? code, p);
                              return (
                                <View
                                  role="button"
                                  accessible
                                  accessibilityLabel={`查看 ${value.path} 的 diff`}
                                  tooltip={tip(p, value.path)}
                                  onPress={() => void wb.selectGitFile(value.path)}
                                  style={{
                                    minHeight: 30,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 7,
                                    paddingHorizontal: 7,
                                    paddingVertical: 4,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: gitFileIsStaged(value) ? p.brandBorder : "transparent",
                                    backgroundColor: gitFileIsStaged(value) ? p.brandSoft : "transparent",
                                    ...EASE_OUT,
                                  }}
                                  hoverStyle={{ backgroundColor: gitFileIsStaged(value) ? p.brandSoft : p.ashHover }}
                                  activeStyle={{ backgroundColor: p.ashActive }}
                                >
                                  <View
                                    style={{
                                      width: 20,
                                      height: 20,
                                      borderRadius: 5,
                                      alignItems: "center",
                                      justifyContent: "center",
                                      backgroundColor: statusBg(code === "?" ? "?" : code[0] ?? code, p),
                                      flexShrink: 0,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 10.5,
                                        lineHeight: 12,
                                        fontWeight: 700,
                                        fontFamily: FONT_MONO,
                                        color,
                                      }}
                                    >
                                      {code.charAt(0)}
                                    </Text>
                                  </View>
                                  <Text
                                    style={{
                                      flex: 1,
                                      minWidth: 0,
                                      fontSize: 11.5,
                                      lineHeight: 16,
                                      fontFamily: FONT_MONO,
                                      color: gitFileIsStaged(value) ? p.success : p.charcoal,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {value.path}
                                  </Text>
                                  <GitMiniButton
                                    p={p}
                                    label={gitFileIsStaged(value) ? "取消" : "暂存"}
                                    tone={gitFileIsStaged(value) ? "neutral" : "accent"}
                                    disabled={busy()}
                                    onPress={() => {
                                      if (gitFileIsStaged(value)) void wb.unstageFiles([value.path]);
                                      else void wb.stageFiles([value.path]);
                                    }}
                                  />
                                  <If when={gitFileCanDiscard(value)}>
                                    {() => (
                                      <GitMiniButton
                                        p={p}
                                        label={wb.git.discardConfirm() === value.path ? "确认丢弃" : "丢弃"}
                                        tone="danger"
                                        disabled={busy()}
                                        onPress={() => {
                                          if (wb.git.discardConfirm() === value.path) void wb.discardFiles([value.path]);
                                          else wb.git.discardConfirm.set(value.path);
                                        }}
                                      />
                                    )}
                                  </If>
                                  <ChevronRight_ size={12} color={p.mist} />
                                </View>
                              );
                            }}
                          </Each>
                        )}
                      </If>
                    </View>
                  </Scroll>
                </View>
              )}
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

function ChevronRight_(props: { size: number; color: string }) {
  return <Icon icon={ChevronRight} size={props.size} style={{ color: props.color }} />;
}

function InfoRow(props: { p: Palette; label: string; value: string; mono?: boolean }) {
  const p = props.p;
  return (
    <View style={{ gap: 3, paddingVertical: 8, borderTopWidth: 1, borderTopColor: p.hairline }}>
      <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 600, letterSpacing: 0.5, color: p.mist }}>
        {props.label}
      </Text>
      <Text
        style={{
          fontSize: 12,
          lineHeight: 18,
          color: p.charcoal,
          fontFamily: props.mono ? FONT_MONO : FONT_SANS,
        }}
      >
        {props.value || "—"}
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
      <View style={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 18, gap: 10 }}>
        <View style={{ gap: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 }}>
            <View style={{ width: 3, height: 10, borderRadius: 2, backgroundColor: p.brand }} />
            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
              当前上下文
            </Text>
          </View>
          <View style={{ backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairline, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 2, boxShadow: "0 1px 2px rgba(9,9,11,0.03)" }}>
            <InfoRow p={p} label="项目" value={project()?.name ?? ""} />
            <InfoRow p={p} label="工作目录" value={project()?.path ?? ""} mono />
            <InfoRow p={p} label="会话" value={session()?.title ?? (wb.view() === "new" ? "新会话（尚未发送）" : "未选择会话")} />
            <InfoRow p={p} label="会话文件" value={session()?.filePath ?? engineSession() ?? ""} mono />
            <InfoRow p={p} label="模型" value={model() ? `${model()?.provider} / ${model()?.name}` : session()?.model ?? ""} />
            <InfoRow p={p} label="思考强度" value={wb.chat.thinkingLevel() ?? ""} />
            <InfoRow p={p} label="引擎状态" value={engineState() || "idle"} />
          </View>
        </View>

        <View style={{ gap: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 }}>
            <View style={{ width: 3, height: 10, borderRadius: 2, backgroundColor: p.thinking }} />
            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
              pi 运行时
            </Text>
          </View>
          <View style={{ backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairline, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 2, boxShadow: "0 1px 2px rgba(9,9,11,0.03)" }}>
            <InfoRow p={p} label="状态" value={pi() ? (pi()?.available ? `可用 · ${pi()?.version}` : "未找到 pi CLI") : "检测中"} />
            <InfoRow p={p} label="命令" value={pi()?.command ?? ""} mono />
            <InfoRow p={p} label="Agent 目录" value={pi()?.agentDir ?? ""} mono />
          </View>
        </View>

        <View style={{ gap: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 }}>
            <View style={{ width: 3, height: 10, borderRadius: 2, backgroundColor: p.brand }} />
            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
              应用
            </Text>
          </View>
          <View style={{ backgroundColor: p.paper, borderWidth: 1, borderColor: p.hairline, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 2, boxShadow: "0 1px 2px rgba(9,9,11,0.03)" }}>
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
          gap: 4,
          paddingHorizontal: 6,
          borderBottomWidth: 1,
          borderBottomColor: p.hairline,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 3 }}>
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
                      gap: 4,
                      paddingLeft: 7,
                      paddingVertical: 4,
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
              paddingVertical: 4,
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
                      gap: 7,
                      paddingHorizontal: 12,
                      paddingVertical: 6,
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
              marginHorizontal: 10,
              marginTop: 8,
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 6,
              backgroundColor: p.dangerBg,
              borderRadius: 7,
              paddingHorizontal: 8,
              paddingVertical: 6,
            }}
          >
            <Icon icon={CircleAlert} size={13} style={{ color: p.danger, marginTop: 1 }} />
            <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>{wb.terminal.error()}</Text>
          </View>
        )}
      </If>

      {/* 无标签 / 加载中 */}
      <If when={tabs().length === 0}>
        {() => (
          <View style={{ flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", padding: 20, gap: 10 }}>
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
                      paddingHorizontal: 10,
                      paddingVertical: 5,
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
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
                  gap: 5,
                  paddingLeft: 11,
                  paddingRight: 6,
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
                <View style={{ paddingHorizontal: 11, paddingTop: 9, paddingBottom: 14 }}>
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
                  paddingHorizontal: 8,
                  paddingTop: 7,
                  paddingBottom: 8,
                  borderTopWidth: 1,
                  borderTopColor: p.hairline,
                  backgroundColor: p.canvasRaised,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 8,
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
    { id: "files", label: "文件", icon: FolderOpen },
    { id: "git", label: "Git", icon: GitBranch },
    { id: "terminal", label: "终端", icon: Terminal },
    { id: "context", label: "上下文", icon: Info },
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
          gap: 4,
          paddingLeft: 4,
          paddingRight: 8,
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
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 6,
                    justifyContent: "center",
                    ...EASE_OUT,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    <Icon
                      icon={item().icon}
                      size={12}
                      style={{ color: selected() ? p.inkStrong : p.graphite, flexShrink: 0 }}
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        lineHeight: 16,
                        marginTop: -0.5,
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