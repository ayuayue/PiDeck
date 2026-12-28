import { computed, Scroll, signal, Text, View } from "nsh";
import { Collapsible, HoverCard, Input, Toggle, ToggleGroup } from "nsh/base";
import { Icon } from "./icon";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock,
  Cloud,
  Copy,
  FileCode,
  FileDiff,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  FolderTree,
  GitBranch,
  GitCommit,
  History,
  List,
  Minus,
  Plus,
  RefreshCw,
  Undo2,
  User,
} from "nsh-icon-lucide";
import type { GitCommitFile, GitCommitSummary, GitFile } from "./api";
import { buildGitFileTree, formatCommitDateTime, splitDirAndName, type GitTreeNode } from "./gitTree";
import type { Palette } from "./theme";
import { GAP, SPACE, EASE_OUT, FONT_MONO, FONT_SANS, TABULAR_NUMS, relTime } from "./theme";
import type { Workbench } from "./workbench";
import { IconButton, IconTile, Pill, Spinner, tip } from "./widgets";

function joinProjectPath(root: string, rel: string): string {
  if (!root) return rel;
  if (!rel) return root;
  const sep = root.includes("\\") ? "\\" : "/";
  const tail = rel.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep);
  return `${root.replace(/[\\/]+$/, "")}${sep}${tail}`;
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
  if (
    line.startsWith("diff --git") ||
    line.startsWith("index ") ||
    line.startsWith("--- ") ||
    line.startsWith("+++ ") ||
    line.startsWith("new file") ||
    line.startsWith("deleted file") ||
    line.startsWith("rename ")
  ) {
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

function gitFileCode(file: GitFile): string {
  const worktree = file.worktree.trim();
  const index = file.index.trim();
  if (worktree && worktree !== "?") return worktree[0] ?? worktree;
  if (index) return index[0] ?? index;
  if (worktree) return worktree[0] ?? worktree;
  const status = file.status.trim();
  return status ? (status[0] ?? status) : "M";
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
        paddingHorizontal: SPACE.sm,
        paddingVertical: SPACE.xs,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: accent() ? p.ink : danger() ? "transparent" : p.hairlineStrong,
        backgroundColor: accent() ? p.ink : danger() ? p.dangerBg : p.paper,
        opacity: props.disabled ? 0.45 : 1,
        flexShrink: 0,
        ...EASE_OUT,
      }}
      hoverStyle={{
        backgroundColor: accent() ? p.charcoal : danger() ? p.dangerBg : p.ashHover,
        borderColor: accent() ? p.charcoal : danger() ? "transparent" : p.hairlineBold,
      }}
      activeStyle={{ backgroundColor: accent() ? p.charcoal : danger() ? p.dangerBg : p.ashActive }}
    >
      <Text
        style={{
          fontSize: 11,
          lineHeight: 14,
          fontWeight: accent() ? 600 : 500,
          color: accent() ? p.paper : danger() ? p.danger : p.graphite,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** 官方 ToggleGroup + Toggle 实现平铺 / 树形视图切换。 */
function GitViewModeToggle(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const mode = wb.git.viewMode;
  return (
    <ToggleGroup
      axis="horizontal"
      accessibilityLabel="文件展示方式"
      style={{
        flexDirection: "row",
        alignItems: "center",
        padding: SPACE.xs,
        gap: GAP.tight,
        borderRadius: 7,
        borderCurve: "continuous",
        backgroundColor: p.ash,
        borderWidth: 1,
        borderColor: p.hairline,
        flexShrink: 0,
      }}
    >
      <Toggle
        pressed={mode() === "flat"}
        accessibilityLabel="平铺视图"
        tooltip={tip(p, "平铺展示")}
        onChange={() => wb.setGitViewMode("flat")}
        hoverStyle={{ backgroundColor: mode() === "flat" ? p.paper : p.ashHover }}
        activeStyle={{ backgroundColor: mode() === "flat" ? p.paper : p.ashActive }}
        style={{
          height: 22,
          paddingHorizontal: SPACE.xs,
          borderRadius: 5,
          borderCurve: "continuous",
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.tight,
          backgroundColor: mode() === "flat" ? p.paper : "transparent",
          boxShadow: mode() === "flat" ? p.shadowSegment : undefined,
          ...EASE_OUT,
        }}
      >
        <Icon icon={List} size={11} style={{ color: mode() === "flat" ? p.inkStrong : p.graphite }} />
        <Text
          style={{
            fontSize: 10.5,
            lineHeight: 13,
            fontWeight: mode() === "flat" ? 600 : 500,
            color: mode() === "flat" ? p.inkStrong : p.graphite,
          }}
        >
          平铺
        </Text>
      </Toggle>
      <Toggle
        pressed={mode() === "tree"}
        accessibilityLabel="树形视图"
        tooltip={tip(p, "树形展示")}
        onChange={() => wb.setGitViewMode("tree")}
        hoverStyle={{ backgroundColor: mode() === "tree" ? p.paper : p.ashHover }}
        activeStyle={{ backgroundColor: mode() === "tree" ? p.paper : p.ashActive }}
        style={{
          height: 22,
          paddingHorizontal: SPACE.xs,
          borderRadius: 5,
          borderCurve: "continuous",
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.tight,
          backgroundColor: mode() === "tree" ? p.paper : "transparent",
          boxShadow: mode() === "tree" ? p.shadowSegment : undefined,
          ...EASE_OUT,
        }}
      >
        <Icon icon={FolderTree} size={11} style={{ color: mode() === "tree" ? p.inkStrong : p.graphite }} />
        <Text
          style={{
            fontSize: 10.5,
            lineHeight: 13,
            fontWeight: mode() === "tree" ? 600 : 500,
            color: mode() === "tree" ? p.inkStrong : p.graphite,
          }}
        >
          树形
        </Text>
      </Toggle>
    </ToggleGroup>
  );
}

function StatusBadge(props: { code: string; p: Palette; size?: number }) {
  const p = props.p;
  const size = props.size ?? 20;
  const code = props.code;
  const color = statusColor(code, p);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: statusBg(code, p),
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
  );
}

function GitStageButton(props: {
  wb: Workbench;
  p: Palette;
  staged: boolean;
  path: string;
  paths: string[];
}) {
  const label = () => props.staged ? "取消暂存" : "暂存";
  return (
    <IconButton
      p={props.p}
      icon={props.staged ? Minus : Plus}
      size={24}
      iconSize={15}
      tooltip={label()}
      accessibilityLabel={`${label()} ${props.path}`}
      disabled={props.wb.git.actionBusy() !== ""}
      onPress={() => {
        if (props.staged) void props.wb.unstageFiles(props.paths);
        else void props.wb.stageFiles(props.paths);
      }}
    />
  );
}

function UncommittedFileRow(props: {
  wb: Workbench;
  p: Palette;
  file: GitFile;
  label?: string;
  depth?: number;
}) {
  const wb = props.wb;
  const p = props.p;
  const value = props.file;
  const code = gitFileCode(value);
  const staged = gitFileIsStaged(value);
  const busy = () => wb.git.actionBusy() !== "";
  const depth = props.depth ?? 0;

  return (
    <View
      role="button"
      accessible
      accessibilityLabel={`查看 ${value.path} 的 diff`}
      onPress={() => void wb.selectGitFile(value.path)}
      style={{
        minHeight: 30,
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.tight,
        paddingLeft: SPACE.sm + depth * GAP.block,
        paddingRight: SPACE.sm,
        paddingVertical: SPACE.xs,
        borderRadius: 6,
        backgroundColor: staged ? p.ash : "transparent",
        ...EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}
    >
      <StatusBadge code={code} p={p} />
      <Text
        tooltip={tip(p, value.path)}
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 11.5,
          lineHeight: 16,
          fontFamily: FONT_MONO,
          color: staged ? p.success : p.charcoal,
          numberOfLines: 1,
        }}
      >
        {props.label ?? value.path}
      </Text>
      <If when={gitFileCanDiscard(value)}>
        {() => (
          <If
            when={wb.git.discardConfirm() === value.path}
            else={
              <IconButton
                p={p}
                icon={Undo2}
                size={24}
                iconSize={14}
                tooltip="丢弃"
                accessibilityLabel={`丢弃 ${value.path}`}
                disabled={busy()}
                onPress={() => wb.git.discardConfirm.set(value.path)}
              />
            }
          >
            {() => (
              <GitMiniButton
                p={p}
                label="确认丢弃"
                tone="danger"
                disabled={busy()}
                onPress={() => {
                  if (wb.git.discardConfirm() === value.path) void wb.discardFiles([value.path]);
                }}
              />
            )}
          </If>
        )}
      </If>
      <GitStageButton wb={wb} p={p} staged={staged} path={value.path} paths={[value.path]} />
    </View>
  );
}

function UncommittedTreeNodes(props: {
  wb: Workbench;
  p: Palette;
  nodes: GitTreeNode<GitFile>[];
  unstaged: ReadonlySet<string>;
  depth: number;
}) {
  const wb = props.wb;
  const p = props.p;

  return (
    <View>
      <Each of={props.nodes} key={(node) => (node.kind === "dir" ? `dir:${node.id}` : `file:${node.file.path}:${node.file.index}:${node.file.worktree}`)}>
        {(node) => {
          const item = node();
          if (item.kind === "file") {
            return <UncommittedFileRow wb={wb} p={p} file={item.file} label={item.name} depth={props.depth} />;
          }
          const dirKey = `wt:${item.id}`;
          const expanded = () => !wb.git.collapsedDirs()[dirKey];
          // 目录按 id 复用，暂存后必须从当前节点取子项，不能沿用首次渲染的快照。
          const dir = () => {
            const current = node();
            return current.kind === "dir" ? current : item;
          };
          const unstagedPaths = computed(() => dir().filePaths.filter((path) => props.unstaged.has(path)));
          const allStaged = () => unstagedPaths().length === 0;
          return (
            <Collapsible
              open={expanded()}
              reveal
              content={
                <View>
                  <UncommittedTreeNodes
                    wb={wb}
                    p={p}
                    nodes={dir().children}
                    unstaged={props.unstaged}
                    depth={props.depth + 1}
                  />
                </View>
              }
            >
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel={`${expanded() ? "折叠" : "展开"}目录 ${item.name}`}
                accessibilityState={{ expanded: expanded() }}
                onPress={() => wb.toggleGitTreeDir(dirKey)}
                style={{
                  minHeight: 28,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.tight,
                  paddingLeft: SPACE.sm + props.depth * GAP.block,
                  paddingRight: SPACE.sm,
                  paddingVertical: SPACE.xs,
                  borderRadius: 6,
                  ...EASE_OUT,
                }}
                hoverStyle={{ backgroundColor: p.ashHover }}
                activeStyle={{ backgroundColor: p.ashActive }}
              >
                <Icon
                  icon={ChevronRight}
                  size={12}
                  style={{
                    color: p.mist,
                    flexShrink: 0,
                    transform: expanded() ? "rotate(90deg)" : "rotate(0deg)",
                    transitionProperty: "transform",
                    transitionDuration: 160,
                    transitionTimingFunction: "ease-out",
                  }}
                />
                <Icon
                  icon={expanded() ? FolderOpen : Folder}
                  size={13}
                  style={{ color: expanded() ? p.brand : p.graphite, flexShrink: 0 }}
                />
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
                  tooltip={tip(p, item.id)}
                >
                  {item.name}
                </Text>
                <Text
                  style={{
                    fontSize: 10.5,
                    lineHeight: 14,
                    color: p.mist,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {dir().fileCount}
                </Text>
                <GitStageButton
                  wb={wb}
                  p={p}
                  staged={allStaged()}
                  path={item.id}
                  paths={allStaged() ? dir().filePaths : unstagedPaths()}
                />
              </View>
            </Collapsible>
          );
        }}
      </Each>
    </View>
  );
}

function CommitFileRow(props: {
  wb: Workbench;
  p: Palette;
  hash: string;
  file: GitCommitFile;
  label?: string;
  showDir?: boolean;
  depth?: number;
}) {
  const wb = props.wb;
  const p = props.p;
  const file = props.file;
  const depth = props.depth ?? 0;
  const split = splitDirAndName(file.path);
  const displayName = props.label ?? (props.showDir ? split.name : file.path);

  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={`查看提交文件 ${file.path} 的 diff`}
      tooltip={tip(p, file.oldPath ? `${file.oldPath} → ${file.path}` : file.path)}
      onPress={() => void wb.selectGitCommitFile(props.hash, file.path)}
      style={{
        minHeight: 30,
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.related,
        paddingLeft: SPACE.sm + depth * GAP.block,
        paddingRight: SPACE.sm,
        paddingVertical: SPACE.xs,
        borderRadius: 6,
        ...EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}
    >
      <StatusBadge code={file.status || "M"} p={p} />
      <View style={{ flex: 1, minWidth: 0, flexDirection: "column", gap: GAP.tight }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, minWidth: 0 }}>
          <Text
            style={{
              flexShrink: 1,
              fontSize: 11.5,
              lineHeight: 16,
              fontFamily: FONT_MONO,
              color: p.charcoal,
              numberOfLines: 1,
            }}
          >
            {displayName}
          </Text>
          <If when={!!props.showDir && !!split.dir}>
            {() => (
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 10.5,
                  lineHeight: 14,
                  fontFamily: FONT_MONO,
                  color: p.mist,
                  numberOfLines: 1,
                }}
              >
                {split.dir}
              </Text>
            )}
          </If>
        </View>
        <If when={!!file.oldPath}>
          {() => (
            <Text
              style={{
                fontSize: 10,
                lineHeight: 13,
                fontFamily: FONT_MONO,
                color: p.mist,
                numberOfLines: 1,
              }}
            >
              ← {file.oldPath}
            </Text>
          )}
        </If>
      </View>
      <If
        when={file.binary}
        else={
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
            <If when={file.insertions > 0}>
              {() => (
                <Text
                  style={{
                    fontSize: 10.5,
                    lineHeight: 14,
                    fontFamily: FONT_MONO,
                    fontWeight: 600,
                    color: p.success,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  +{file.insertions}
                </Text>
              )}
            </If>
            <If when={file.deletions > 0}>
              {() => (
                <Text
                  style={{
                    fontSize: 10.5,
                    lineHeight: 14,
                    fontFamily: FONT_MONO,
                    fontWeight: 600,
                    color: p.danger,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  -{file.deletions}
                </Text>
              )}
            </If>
          </View>
        }
      >
        {() => (
          <Text style={{ fontSize: 10, lineHeight: 13, color: p.mist, flexShrink: 0 }}>
            二进制
          </Text>
        )}
      </If>
      <Icon icon={ChevronRight} size={12} style={{ color: p.mist, flexShrink: 0 }} />
    </View>
  );
}

function CommitFileTreeNodes(props: {
  wb: Workbench;
  p: Palette;
  hash: string;
  nodes: GitTreeNode<GitCommitFile>[];
  depth: number;
}) {
  const wb = props.wb;
  const p = props.p;
  return (
    <View>
      <Each of={props.nodes} key={(node) => (node.kind === "dir" ? `cdir:${props.hash}:${node.id}` : `cfile:${props.hash}:${node.file.path}`)}>
        {(node) => {
          const item = node();
          if (item.kind === "file") {
            return (
              <CommitFileRow
                wb={wb}
                p={p}
                hash={props.hash}
                file={item.file}
                label={item.name}
                depth={props.depth}
              />
            );
          }
          const dirKey = `cm:${props.hash}:${item.id}`;
          const expanded = () => !wb.git.collapsedDirs()[dirKey];
          return (
            <Collapsible
              open={expanded()}
              reveal
              content={
                <View>
                  <CommitFileTreeNodes
                    wb={wb}
                    p={p}
                    hash={props.hash}
                    nodes={item.children}
                    depth={props.depth + 1}
                  />
                </View>
              }
            >
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel={`${expanded() ? "折叠" : "展开"}目录 ${item.name}`}
                accessibilityState={{ expanded: expanded() }}
                onPress={() => wb.toggleGitTreeDir(dirKey)}
                style={{
                  minHeight: 28,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.tight,
                  paddingLeft: SPACE.sm + props.depth * GAP.block,
                  paddingRight: SPACE.sm,
                  paddingVertical: SPACE.xs,
                  borderRadius: 6,
                  ...EASE_OUT,
                }}
                hoverStyle={{ backgroundColor: p.ashHover }}
                activeStyle={{ backgroundColor: p.ashActive }}
              >
                <Icon
                  icon={ChevronRight}
                  size={12}
                  style={{
                    color: p.mist,
                    flexShrink: 0,
                    transform: expanded() ? "rotate(90deg)" : "rotate(0deg)",
                    transitionProperty: "transform",
                    transitionDuration: 160,
                    transitionTimingFunction: "ease-out",
                  }}
                />
                <Icon
                  icon={expanded() ? FolderOpen : Folder}
                  size={13}
                  style={{ color: expanded() ? p.brand : p.graphite, flexShrink: 0 }}
                />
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
                  tooltip={tip(p, item.id)}
                >
                  {item.name}
                </Text>
                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontVariant: TABULAR_NUMS }}>
                  {item.fileCount}
                </Text>
              </View>
            </Collapsible>
          );
        }}
      </Each>
    </View>
  );
}

function CommitRefBadges(props: { refs: string[]; p: Palette; max?: number }) {
  const p = props.p;
  const visible = props.refs.slice(0, props.max ?? 2);
  if (visible.length === 0) return <View />;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: GAP.tight }}>
      <Each of={visible} key={(refName) => refName}>
        {(refName) => {
          const name = refName();
          const label = name.length > 26 ? `${name.slice(0, 25)}…` : name;
          const isHead = name.startsWith("HEAD");
          const isTag = name.startsWith("tag:");
          return (
            <View
              tooltip={name.length > 26 ? tip(p, name) : undefined}
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: SPACE.sm,
                borderRadius: 4,
                borderWidth: 1,
                borderColor: isHead ? p.brandBorder : isTag ? p.warningBorder : p.hairline,
                backgroundColor: isHead ? p.brandSoft : isTag ? p.warningBg : p.ash,
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  fontSize: 10.5,
                  lineHeight: 13,
                  fontWeight: 500,
                  fontFamily: FONT_MONO,
                  color: isHead ? p.brand : isTag ? p.warning : p.graphite,
                  numberOfLines: 1,
                }}
              >
                {label}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

function CommitHistoryRow(props: {
  wb: Workbench;
  p: Palette;
  commit: GitCommitSummary;
  isFirst: boolean;
  isLast: boolean;
}) {
  const wb = props.wb;
  const p = props.p;
  const commit = props.commit;
  const cardOpen = signal(false);
  const selected = () => wb.git.hoveredCommitHash() === commit.hash;
  const isHead = commit.refs.some((r) => r.startsWith("HEAD"));
  const exactTime = formatCommitDateTime(commit.committedAt);
  const relative = relTime(commit.committedAt);

  return (
    <HoverCard
      openDelay={160}
      closeDelay={120}
      placement="left"
      align="end"
      offset={SPACE.sm}
      margin={SPACE.md}
      onOpenChange={({ open }) => {
        cardOpen.set(open);
        if (open) wb.git.hoveredCommitHash.set(commit.hash);
        else if (wb.git.hoveredCommitHash() === commit.hash) wb.git.hoveredCommitHash.set(null);
      }}
      popupStyle={{
        width: 292,
        padding: SPACE.md,
        borderRadius: 10,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: p.hairlineStrong,
        backgroundColor: p.paper,
        boxShadow: p.shadowPopover,
        gap: GAP.group,
        transitionProperty: "opacity, transform",
        transitionDuration: 150,
        transitionTimingFunction: "ease-out",
      }}
      popupStartingStyle={{ opacity: 0, transform: "translateX(4px) scale(0.98)" }}
      popupEndingStyle={{ opacity: 0, transform: "translateX(4px) scale(0.98)" }}
      trigger={
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel={`查看提交 ${commit.shortHash} ${commit.subject}`}
          onMouseEnter={() => wb.git.hoveredCommitHash.set(commit.hash)}
          onMouseLeave={() => {
            if (!cardOpen() && wb.git.hoveredCommitHash() === commit.hash) {
              wb.git.hoveredCommitHash.set(null);
            }
          }}
          onFocus={() => wb.git.hoveredCommitHash.set(commit.hash)}
          onBlur={() => {
            if (!cardOpen() && wb.git.hoveredCommitHash() === commit.hash) {
              wb.git.hoveredCommitHash.set(null);
            }
          }}
          onPress={() => void wb.openGitCommit(commit.hash)}
          style={{
            flexDirection: "row",
            alignItems: "stretch",
            gap: GAP.related,
            paddingLeft: SPACE.sm,
            paddingRight: SPACE.sm,
            paddingVertical: SPACE.xs,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: selected() ? p.brandBorder : "transparent",
            backgroundColor: selected() ? p.brandSoft : "transparent",
            ...EASE_OUT,
          }}
          hoverStyle={{
            backgroundColor: p.brandSoft,
            borderColor: p.brandBorder,
          }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          {/* 左侧提交时间轴节点 */}
          <View style={{ width: 12, alignItems: "center", flexShrink: 0 }}>
            <View
              style={{
                width: 1.5,
                height: 7,
                backgroundColor: props.isFirst ? "transparent" : p.hairlineStrong,
              }}
            />
            <View
              style={{
                width: isHead || selected() ? 8 : 6,
                height: isHead || selected() ? 8 : 6,
                borderRadius: 999,
                borderWidth: 1.5,
                borderColor: isHead || selected() ? p.brand : p.hairlineBold,
                backgroundColor: isHead || selected() ? p.brand : p.paper,
                ...EASE_OUT,
              }}
            />
            <View
              style={{
                width: 1.5,
                flex: 1,
                minHeight: 10,
                backgroundColor: props.isLast ? "transparent" : p.hairlineStrong,
              }}
            />
          </View>

          <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 12,
                  lineHeight: 16,
                  fontWeight: selected() || isHead ? 600 : 500,
                  color: selected() ? p.inkStrong : p.charcoal,
                  numberOfLines: 1,
                }}
              >
                {commit.subject || "(无提交信息)"}
              </Text>
              <Icon
                icon={ChevronRight}
                size={12}
                style={{ color: selected() ? p.brand : p.mist, flexShrink: 0 }}
              />
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, minWidth: 0 }}>
              <Text
                style={{
                  fontSize: 10.5,
                  lineHeight: 14,
                  fontFamily: FONT_MONO,
                  fontWeight: 600,
                  color: p.slate,
                  flexShrink: 0,
                }}
              >
                {commit.shortHash}
              </Text>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 10.5,
                  lineHeight: 14,
                  color: p.graphite,
                  numberOfLines: 1,
                }}
              >
                {commit.authorName}
              </Text>
              <Text
                style={{
                  fontSize: 10.5,
                  lineHeight: 14,
                  color: selected() ? p.slate : p.mist,
                  fontVariant: TABULAR_NUMS,
                  flexShrink: 0,
                }}
              >
                {relative}
              </Text>
            </View>

            <If when={commit.refs.length > 0}>
              {() => <CommitRefBadges refs={commit.refs} p={p} max={2} />}
            </If>
          </View>
        </View>
      }
    >
      {/* HoverCard 悬停摘要浮卡：完整时间、作者、信息、统计与直达查看文件 */}
      <View style={{ gap: GAP.group }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
          <View
            style={{
              width: 22,
              height: 22,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: p.brandSoft,
              flexShrink: 0,
            }}
          >
            <Icon icon={GitCommit} size={12} style={{ color: p.brand }} />
          </View>
          <Text
            style={{
              fontSize: 11.5,
              lineHeight: 15,
              fontFamily: FONT_MONO,
              fontWeight: 600,
              color: p.brand,
            }}
          >
            {commit.shortHash}
          </Text>
          <View style={{ flex: 1 }} />
          <IconButton
            p={p}
            icon={Copy}
            size={22}
            iconSize={11}
            tooltip="复制完整提交哈希"
            accessibilityLabel="复制完整提交哈希"
            onPress={() => void wb.copyText(commit.hash, `已复制 ${commit.shortHash}`)}
          />
        </View>

        <If when={commit.refs.length > 0}>
          {() => <CommitRefBadges refs={commit.refs} p={p} max={4} />}
        </If>

        <View style={{ gap: GAP.tight }}>
          <Text
            style={{
              fontSize: 12.5,
              lineHeight: 18,
              fontWeight: 600,
              color: p.inkStrong,
              numberOfLines: 3,
            }}
          >
            {commit.subject || "(无提交信息)"}
          </Text>
          <If when={!!commit.body}>
            {() => (
              <Text
                style={{
                  fontSize: 11.5,
                  lineHeight: 17,
                  color: p.slate,
                  numberOfLines: 4,
                }}
              >
                {commit.body}
              </Text>
            )}
          </If>
        </View>

        <View style={{ gap: GAP.tight, paddingTop: SPACE.xs, borderTopWidth: 1, borderTopColor: p.hairline }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
            <Icon icon={User} size={11.5} style={{ color: p.mist, flexShrink: 0 }} />
            <Text style={{ flex: 1, minWidth: 0, fontSize: 11, lineHeight: 15, color: p.charcoal, numberOfLines: 1 }}>
              {commit.authorName}
              {commit.authorEmail ? ` <${commit.authorEmail}>` : ""}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
            <Icon icon={Clock} size={11.5} style={{ color: p.mist, flexShrink: 0 }} />
            <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite, fontVariant: TABULAR_NUMS }}>
              {exactTime} · {relative}
            </Text>
          </View>
        </View>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: GAP.related,
            paddingTop: SPACE.xs,
            borderTopWidth: 1,
            borderTopColor: p.hairline,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
            <Icon icon={FileDiff} size={12} style={{ color: p.graphite }} />
            <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite, fontVariant: TABULAR_NUMS }}>
              {commit.filesChanged} 个文件
            </Text>
            <If when={commit.insertions > 0}>
              {() => (
                <Text style={{ fontSize: 11, lineHeight: 15, fontFamily: FONT_MONO, fontWeight: 600, color: p.success, fontVariant: TABULAR_NUMS }}>
                  +{commit.insertions}
                </Text>
              )}
            </If>
            <If when={commit.deletions > 0}>
              {() => (
                <Text style={{ fontSize: 11, lineHeight: 15, fontFamily: FONT_MONO, fontWeight: 600, color: p.danger, fontVariant: TABULAR_NUMS }}>
                  -{commit.deletions}
                </Text>
              )}
            </If>
          </View>
          <GitMiniButton
            p={p}
            label="查看更改文件"
            tone="accent"
            onPress={() => void wb.openGitCommit(commit.hash)}
          />
        </View>
      </View>
    </HoverCard>
  );
}

function CommitDetailView(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const hash = () => wb.git.selectedCommitHash() ?? "";
  const detail = wb.git.selectedCommit;
  const fallbackCommit = () => wb.git.commits().find((c) => c.hash === hash()) ?? null;
  const commit = () => detail()?.commit ?? fallbackCommit();
  const files = () => detail()?.files ?? [];
  const treeNodes = () => buildGitFileTree(files());

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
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
          tooltip="返回 Git 列表"
          accessibilityLabel="返回 Git 列表"
          onPress={() => wb.closeGitCommit()}
        />
        <IconTile p={p} icon={GitCommit} tone="brand" size={26} iconSize={13} radius={7} />
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 12,
            lineHeight: 16,
            fontWeight: 600,
            fontFamily: FONT_MONO,
            color: p.inkStrong,
            numberOfLines: 1,
          }}
        >
          {commit()?.shortHash || hash().slice(0, 7)}
        </Text>
        <If when={wb.git.commitDetailLoading()}>
          {() => <Spinner p={p} size={12} />}
        </If>
        <IconButton
          p={p}
          icon={Copy}
          size={24}
          iconSize={12}
          tooltip="复制完整提交哈希"
          accessibilityLabel="复制完整提交哈希"
          onPress={() => void wb.copyText(commit()?.hash || hash(), "已复制提交哈希")}
        />
        <IconButton
          p={p}
          icon={RefreshCw}
          size={24}
          iconSize={12}
          tooltip="刷新提交详情"
          accessibilityLabel="刷新提交详情"
          onPress={() => void wb.openGitCommit(hash())}
        />
      </View>

      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingHorizontal: SPACE.md, paddingTop: SPACE.md, paddingBottom: SPACE.lg, gap: GAP.block }}>
          <If when={!!wb.git.commitDetailError()}>
            {() => (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: GAP.related,
                  backgroundColor: p.dangerBg,
                  borderRadius: 7,
                  paddingHorizontal: SPACE.sm,
                  paddingVertical: SPACE.sm,
                }}
              >
                <Icon icon={CircleAlert} size={13} style={{ color: p.danger }} />
                <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>
                  {wb.git.commitDetailError()}
                </Text>
              </View>
            )}
          </If>

          <If when={!!commit()}>
            {() => {
              const info = () => commit()!;
              return (
                <View
                  style={{
                    padding: SPACE.md,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    backgroundColor: p.paper,
                    borderWidth: 1,
                    borderColor: p.hairline,
                    boxShadow: p.shadowCard,
                    gap: GAP.group,
                  }}
                >
                  <If when={info().refs.length > 0}>
                    {() => <CommitRefBadges refs={info().refs} p={p} max={5} />}
                  </If>
                  <Text
                    style={{
                      fontSize: 13,
                      lineHeight: 19,
                      fontWeight: 600,
                      color: p.inkStrong,
                    }}
                  >
                    {info().subject || "(无提交信息)"}
                  </Text>
                  <If when={!!info().body}>
                    {() => (
                      <Text
                        style={{
                          fontSize: 12,
                          lineHeight: 18,
                          color: p.slate,
                        }}
                      >
                        {info().body}
                      </Text>
                    )}
                  </If>
                  <View style={{ gap: GAP.tight, paddingTop: SPACE.xs, borderTopWidth: 1, borderTopColor: p.hairline }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                      <Icon icon={User} size={12} style={{ color: p.mist, flexShrink: 0 }} />
                      <Text style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 16, color: p.charcoal, numberOfLines: 1 }}>
                        {info().authorName}
                        {info().authorEmail ? ` <${info().authorEmail}>` : ""}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                      <Icon icon={Clock} size={12} style={{ color: p.mist, flexShrink: 0 }} />
                      <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite, fontVariant: TABULAR_NUMS }}>
                        {formatCommitDateTime(info().committedAt)} · {relTime(info().committedAt)}
                      </Text>
                    </View>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.group, paddingTop: SPACE.xs }}>
                    <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: GAP.related, minWidth: 0 }}>
                      <Pill p={p} tone="neutral">
                        {info().filesChanged} 个文件
                      </Pill>
                      <If when={info().insertions > 0}>
                        {() => (
                          <Text style={{ fontSize: 11.5, lineHeight: 16, fontFamily: FONT_MONO, fontWeight: 600, color: p.success, fontVariant: TABULAR_NUMS }}>
                            +{info().insertions}
                          </Text>
                        )}
                      </If>
                      <If when={info().deletions > 0}>
                        {() => (
                          <Text style={{ fontSize: 11.5, lineHeight: 16, fontFamily: FONT_MONO, fontWeight: 600, color: p.danger, fontVariant: TABULAR_NUMS }}>
                            -{info().deletions}
                          </Text>
                        )}
                      </If>
                    </View>
                    <If when={files().length > 0}>
                      {() => (
                        <GitMiniButton
                          p={p}
                          label="全部 diff"
                          onPress={() => void wb.selectGitCommitFile(hash(), "")}
                        />
                      )}
                    </If>
                  </View>
                </View>
              );
            }}
          </If>

          <View
            style={{
              paddingHorizontal: SPACE.md,
              paddingVertical: SPACE.sm,
              borderRadius: 9,
              backgroundColor: p.paper,
              borderWidth: 1,
              borderColor: p.hairline,
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.related,
            }}
          >
            <Icon icon={FileDiff} size={13} style={{ color: p.brand, flexShrink: 0 }} />
            <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 600, color: p.inkStrong, flexShrink: 0 }}>
              更改的文件
            </Text>
            <Pill p={p} tone="neutral">
              {files().length} 项
            </Pill>
            <View style={{ flex: 1 }} />
            <GitViewModeToggle wb={wb} p={p} />
          </View>

          <If
            when={!wb.git.commitDetailLoading() || detail() !== null}
            else={
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.md }}>
                <Spinner p={p} size={13} />
                <Text style={{ fontSize: 12, lineHeight: 17, color: p.graphite }}>正在加载更改文件…</Text>
              </View>
            }
          >
            {() => (
              <If
                when={files().length > 0}
                else={
                  <Text style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.md, fontSize: 12, lineHeight: 18, color: p.mist }}>
                    该提交没有记录文件改动。
                  </Text>
                }
              >
                {() => (
                  <If
                    when={wb.git.viewMode() === "tree"}
                    else={
                      <View style={{ gap: GAP.tight }}>
                        <Each of={files()} key={(file) => `${hash()}:${file.path}:${file.status}`}>
                          {(file) => (
                            <CommitFileRow
                              wb={wb}
                              p={p}
                              hash={hash()}
                              file={file()}
                              showDir
                            />
                          )}
                        </Each>
                      </View>
                    }
                  >
                    {() => (
                      <CommitFileTreeNodes
                        wb={wb}
                        p={p}
                        hash={hash()}
                        nodes={treeNodes()}
                        depth={0}
                      />
                    )}
                  </If>
                )}
              </If>
            )}
          </If>
        </View>
      </Scroll>
    </View>
  );
}

function DiffView(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const selected = () => wb.git.selectedPath() ?? "";
  const commitHash = wb.git.diffCommitHash;
  const isCommitDiff = () => commitHash() !== null;
  const selectedFile = () => (isCommitDiff() ? null : wb.git.status()?.files.find((file) => file.path === selected()) ?? null);
  const diff = () => {
    const raw = wb.git.diff() ?? "";
    const lines = raw.split(/\r?\n/);
    if (lines.length > 1600) return lines.slice(0, 1600);
    return lines;
  };
  const headerTitle = () => {
    if (selected()) return selected();
    return isCommitDiff() ? `${commitHash()!.slice(0, 7)} 全部更改` : "";
  };

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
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
          tooltip={isCommitDiff() ? "返回提交详情" : "返回变更列表"}
          accessibilityLabel={isCommitDiff() ? "返回提交详情" : "返回变更列表"}
          onPress={() => wb.closeGitDiff()}
        />
        <IconTile
          p={p}
          icon={selected() ? fileIcon(selected()) : FileDiff}
          tone="brand"
          size={26}
          iconSize={13}
          radius={7}
        />
        <If when={isCommitDiff()}>
          {() => (
            <View
              style={{
                paddingHorizontal: SPACE.xs,
                borderRadius: 4,
                backgroundColor: p.brandSoft,
                borderWidth: 1,
                borderColor: p.brandBorder,
                flexShrink: 0,
              }}
            >
              <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 600, fontFamily: FONT_MONO, color: p.brand }}>
                {commitHash()!.slice(0, 7)}
              </Text>
            </View>
          )}
        </If>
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
          tooltip={tip(p, headerTitle())}
        >
          {headerTitle()}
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
                tone={armed() ? "danger" : "neutral"}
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
        <If when={!!selected()}>
          {() => (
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
          )}
        </If>
        <IconButton
          p={p}
          icon={RefreshCw}
          size={24}
          iconSize={12}
          tooltip="刷新 diff"
          onPress={() => {
            const hash = commitHash();
            if (hash) void wb.selectGitCommitFile(hash, selected());
            else void wb.selectGitFile(selected());
          }}
        />
      </View>

      <If when={!!wb.git.diffError()}>
        {() => (
          <View style={{ padding: SPACE.md, flexDirection: "row", gap: GAP.related, alignItems: "flex-start" }}>
            <Icon icon={CircleAlert} size={14} style={{ color: p.danger }} />
            <Text style={{ flex: 1, fontSize: 12, lineHeight: 18, color: p.danger }}>{wb.git.diffError()}</Text>
          </View>
        )}
      </If>

      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingVertical: SPACE.sm, backgroundColor: p.paper, minWidth: "100%" }}>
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
                        paddingHorizontal: SPACE.sm,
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
                          fontVariant: TABULAR_NUMS,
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
              <Text style={{ paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm, fontSize: 12, lineHeight: 18, color: p.mist }}>
                没有可显示的 diff 内容。
              </Text>
            )}
          </If>
          <If when={diff().length >= 1600}>
            <Text style={{ paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm, fontSize: 11, lineHeight: 15, color: p.warning }}>
              diff 过长，仅显示前 1600 行。
            </Text>
          </If>
        </View>
      </Scroll>
    </View>
  );
}

export function GitTab(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const selectedPath = wb.git.selectedPath;
  const selectedCommitHash = wb.git.selectedCommitHash;
  return (
    <If
      when={selectedPath() !== null}
      else={
        <If when={selectedCommitHash() !== null} else={<GitList wb={wb} p={p} />}>
          {() => <CommitDetailView wb={wb} p={p} />}
        </If>
      }
    >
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
  const fileTree = () => buildGitFileTree(files());
  const stagedFiles = () => files().filter(gitFileIsStaged);
  const unstaged = computed(() => new Set(files().filter((file) => !gitFileIsStaged(file)).map((file) => file.path)));
  const commits = wb.git.commits;
  const busy = () => wb.git.actionBusy() !== "";
  const commitFocused = signal(false);
  const branchFocused = signal(false);
  const changesOpen = signal(true);
  const historyOpen = signal(true);

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
      <View
        style={{
          height: 36,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
          paddingHorizontal: SPACE.md,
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
            gap: GAP.tight,
            paddingHorizontal: SPACE.sm,
            borderRadius: 6,
            backgroundColor: wb.git.branchPickerOpen() ? p.ashActive : "transparent",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={GitBranch} size={12} style={{ color: p.graphite, flexShrink: 0 }} />
          <Text style={{ flexShrink: 1, fontSize: 11.5, lineHeight: 16, fontWeight: 600, color: p.inkStrong, numberOfLines: 1 }}>
            {status()?.isRepo ? status()?.branch || wb.git.branches()?.current || "HEAD" : "Git"}
          </Text>
          <If when={status()?.isRepo}>
            {() => (
              <Icon
                icon={ChevronDown}
                size={11}
                style={{
                  color: p.graphite,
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
        <If when={status()?.isRepo && unstaged().size > 0}>
          {() => (
            <GitMiniButton
              p={p}
              label="全部暂存"
              disabled={busy()}
              onPress={() => void wb.stageFiles([...unstaged()])}
            />
          )}
        </If>
        <If when={status()?.isRepo && files().length > 0 && !wb.git.discardAllConfirm()}>
          {() => (
            <GitMiniButton
              p={p}
              label="全部丢弃"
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

      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingBottom: SPACE.lg }}>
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
                if (!upstream() || ahead() + behind() > 0) return p.graphite;
                return p.success;
              };
              return (
                <View
                  style={{
                    marginHorizontal: SPACE.md,
                    marginTop: SPACE.md,
                    marginBottom: SPACE.sm,
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    backgroundColor: p.paper,
                    borderWidth: 1,
                    borderColor: p.hairline,
                    boxShadow: p.shadowCard,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.related,
                  }}
                >
                  <View
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 7,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: gone() ? p.dangerBg : p.ash,
                      flexShrink: 0,
                    }}
                  >
                    <Icon icon={Cloud} size={13} style={{ color: gone() ? p.danger : p.graphite }} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0, flexDirection: "column", gap: GAP.tight }}>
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
                  <GitMiniButton p={p} label="推送" disabled={busy()} onPress={() => void wb.pushBranch()} />
                </View>
              );
            }}
          </If>

          <If when={wb.git.discardAllConfirm()}>
            {() => (
              <View
                style={{
                  marginHorizontal: SPACE.md,
                  marginBottom: SPACE.sm,
                  gap: GAP.related,
                  backgroundColor: p.dangerBg,
                  borderRadius: 7,
                  paddingHorizontal: SPACE.sm,
                  paddingVertical: SPACE.sm,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: GAP.tight }}>
                  <Icon icon={CircleAlert} size={13} style={{ color: p.danger }} />
                  <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>
                    将丢弃所有已暂存和未暂存改动，并删除未跟踪文件与目录，操作不可恢复。
                  </Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: GAP.related }}>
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
                    marginHorizontal: SPACE.md,
                    marginBottom: SPACE.sm,
                    padding: SPACE.xs,
                    gap: GAP.tight,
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
                      <Text style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, fontSize: 11.5, lineHeight: 16, color: p.mist }}>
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
                                gap: GAP.tight,
                                paddingHorizontal: SPACE.sm,
                                paddingVertical: SPACE.xs,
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
                                      paddingHorizontal: SPACE.xs,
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
                      marginTop: SPACE.xs,
                      paddingTop: SPACE.xs,
                      paddingHorizontal: SPACE.xs,
                      borderTopWidth: 1,
                      borderTopColor: p.hairline,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: GAP.related,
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
                        paddingHorizontal: SPACE.sm,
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
                  marginHorizontal: SPACE.md,
                  marginBottom: SPACE.sm,
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: GAP.related,
                  backgroundColor: p.dangerBg,
                  borderRadius: 7,
                  paddingHorizontal: SPACE.sm,
                  paddingVertical: SPACE.xs,
                }}
              >
                <Icon icon={CircleAlert} size={13} style={{ color: p.danger }} />
                <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>
                  {wb.git.error()}
                </Text>
              </View>
            )}
          </If>

          <If
            when={!wb.git.loading() || status() !== null}
            else={
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.md, paddingVertical: SPACE.md }}>
                <Spinner p={p} size={13} />
                <Text style={{ fontSize: 12, lineHeight: 17, color: p.graphite }}>正在检查 Git 状态…</Text>
              </View>
            }
          >
            {() => (
              <If
                when={status()?.isRepo}
                else={
                  <View style={{ paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm, gap: GAP.tight }}>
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
                  <View style={{ gap: GAP.section }}>
                    {/* 区块一：未提交变更（支持平铺 / 树形切换 + 折叠） */}
                    <Collapsible
                      open={changesOpen()}
                      reveal
                      style={{ gap: GAP.group }}
                      content={
                        <View style={{ gap: GAP.related }}>
                          <If when={files().length > 0}>
                            {() => (
                              <View style={{ marginHorizontal: SPACE.md, gap: GAP.tight }}>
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
                                    paddingHorizontal: SPACE.sm,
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
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <Text style={{ flex: 1, fontSize: 11, lineHeight: 14, color: p.mist, fontVariant: TABULAR_NUMS }}>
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

                          <View style={{ paddingHorizontal: SPACE.sm }}>
                            <If
                              when={files().length > 0}
                              else={
                                <View
                                  style={{
                                    marginHorizontal: SPACE.xs,
                                    paddingHorizontal: SPACE.sm,
                                    paddingVertical: SPACE.sm,
                                    borderRadius: 8,
                                    backgroundColor: p.ash,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: GAP.related,
                                  }}
                                >
                                  <View
                                    style={{
                                      width: 22,
                                      height: 22,
                                      borderRadius: 6,
                                      alignItems: "center",
                                      justifyContent: "center",
                                      backgroundColor: p.successBg,
                                      flexShrink: 0,
                                    }}
                                  >
                                    <Icon icon={Check} size={12} style={{ color: p.success }} />
                                  </View>
                                  <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                                    工作区干净，没有未提交的改动。
                                  </Text>
                                </View>
                              }
                            >
                              {() => (
                                <If
                                  when={wb.git.viewMode() === "tree"}
                                  else={
                                    <Each of={files()} key={(file) => `${file.path}:${file.index}:${file.worktree}`}>
                                      {(file) => <UncommittedFileRow wb={wb} p={p} file={file()} />}
                                    </Each>
                                  }
                                >
                                  {() => (
                                    <UncommittedTreeNodes
                                      wb={wb}
                                      p={p}
                                      nodes={fileTree()}
                                      unstaged={unstaged()}
                                      depth={0}
                                    />
                                  )}
                                </If>
                              )}
                            </If>
                          </View>
                        </View>
                      }
                    >
                      <View
                        style={{
                          marginHorizontal: SPACE.md,
                          paddingHorizontal: SPACE.sm,
                          paddingVertical: SPACE.sm,
                          borderRadius: 9,
                          backgroundColor: p.paper,
                          borderWidth: 1,
                          borderColor: p.hairline,
                          boxShadow: "0 1px 2px rgba(9,9,11,0.04)",
                          flexDirection: "row",
                          alignItems: "center",
                          gap: GAP.related,
                        }}
                      >
                        <View
                          role="button"
                          focusable
                          accessible
                          accessibilityLabel={changesOpen() ? "折叠未提交变更" : "展开未提交变更"}
                          accessibilityState={{ expanded: changesOpen() }}
                          onPress={() => changesOpen.set(!changesOpen())}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: GAP.tight,
                          }}
                        >
                          <Icon
                            icon={ChevronRight}
                            size={12}
                            style={{
                              color: p.mist,
                              flexShrink: 0,
                              transform: changesOpen() ? "rotate(90deg)" : "rotate(0deg)",
                              transitionProperty: "transform",
                              transitionDuration: 160,
                              transitionTimingFunction: "ease-out",
                            }}
                          />
                          <Icon
                            icon={status()?.clean ? Check : GitCommit}
                            size={14}
                            style={{ color: status()?.clean ? p.success : p.graphite, flexShrink: 0 }}
                          />
                          <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, fontWeight: 600, color: p.inkStrong, numberOfLines: 1 }}>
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
                              <Pill p={p} tone="neutral">
                                {files().length} 项
                              </Pill>
                            )}
                          </If>
                        </View>
                        <If when={files().length > 0}>
                          {() => <GitViewModeToggle wb={wb} p={p} />}
                        </If>
                      </View>
                    </Collapsible>

                    {/* 区块二：Git 提交历史（时间轴 + 悬停摘要 HoverCard + 点击查看更改文件） */}
                    <Collapsible
                      open={historyOpen()}
                      reveal
                      style={{ gap: GAP.group }}
                      content={
                        <View style={{ paddingHorizontal: SPACE.sm }}>
                          <If when={!!wb.git.commitsError()}>
                            {() => (
                              <View
                                style={{
                                  marginHorizontal: SPACE.xs,
                                  flexDirection: "row",
                                  alignItems: "flex-start",
                                  gap: GAP.related,
                                  backgroundColor: p.dangerBg,
                                  borderRadius: 7,
                                  paddingHorizontal: SPACE.sm,
                                  paddingVertical: SPACE.xs,
                                }}
                              >
                                <Icon icon={CircleAlert} size={13} style={{ color: p.danger }} />
                                <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>
                                  {wb.git.commitsError()}
                                </Text>
                              </View>
                            )}
                          </If>

                          <If
                            when={!wb.git.commitsLoading() || commits().length > 0}
                            else={
                              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.md }}>
                                <Spinner p={p} size={12} />
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>正在加载提交历史…</Text>
                              </View>
                            }
                          >
                            {() => (
                              <If
                                when={commits().length > 0}
                                else={
                                  <Text style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.sm, fontSize: 11.5, lineHeight: 17, color: p.mist }}>
                                    当前分支暂无提交记录。
                                  </Text>
                                }
                              >
                                {() => (
                                  <View>
                                    <Each of={commits()} key={(c) => c.hash}>
                                      {(commit, idx) => (
                                        <CommitHistoryRow
                                          wb={wb}
                                          p={p}
                                          commit={commit()}
                                          isFirst={idx() === 0}
                                          isLast={idx() === commits().length - 1}
                                        />
                                      )}
                                    </Each>
                                    <If when={wb.git.commitsHasMore()}>
                                      {() => (
                                        <View style={{ alignItems: "center", paddingTop: SPACE.xs }}>
                                          <View
                                            role="button"
                                            focusable
                                            accessible
                                            accessibilityLabel="加载更多提交"
                                            onPress={() => {
                                              if (!wb.git.commitsLoadingMore()) void wb.loadGitLog(false);
                                            }}
                                            style={{
                                              paddingHorizontal: SPACE.md,
                                              paddingVertical: SPACE.xs,
                                              borderRadius: 7,
                                              borderWidth: 1,
                                              borderColor: p.hairlineStrong,
                                              backgroundColor: p.paper,
                                              flexDirection: "row",
                                              alignItems: "center",
                                              gap: GAP.related,
                                              opacity: wb.git.commitsLoadingMore() ? 0.6 : 1,
                                              ...EASE_OUT,
                                            }}
                                            hoverStyle={{ backgroundColor: p.ashHover, borderColor: p.hairlineBold }}
                                            activeStyle={{ backgroundColor: p.ashActive }}
                                          >
                                            <If when={wb.git.commitsLoadingMore()}>
                                              {() => <Spinner p={p} size={11} />}
                                            </If>
                                            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 500, color: p.graphite }}>
                                              {wb.git.commitsLoadingMore() ? "正在加载…" : "加载更多提交"}
                                            </Text>
                                          </View>
                                        </View>
                                      )}
                                    </If>
                                  </View>
                                )}
                              </If>
                            )}
                          </If>
                        </View>
                      }
                    >
                      <View
                        role="button"
                        focusable
                        accessible
                        accessibilityLabel={historyOpen() ? "折叠提交历史" : "展开提交历史"}
                        accessibilityState={{ expanded: historyOpen() }}
                        onPress={() => historyOpen.set(!historyOpen())}
                        style={{
                          marginHorizontal: SPACE.md,
                          paddingHorizontal: SPACE.sm,
                          paddingVertical: SPACE.sm,
                          borderRadius: 9,
                          backgroundColor: p.paper,
                          borderWidth: 1,
                          borderColor: p.hairline,
                          boxShadow: "0 1px 2px rgba(9,9,11,0.04)",
                          flexDirection: "row",
                          alignItems: "center",
                          gap: GAP.tight,
                          ...EASE_OUT,
                        }}
                        hoverStyle={{ backgroundColor: p.ashHover }}
                      >
                        <Icon
                          icon={ChevronRight}
                          size={12}
                          style={{
                            color: p.mist,
                            flexShrink: 0,
                            transform: historyOpen() ? "rotate(90deg)" : "rotate(0deg)",
                            transitionProperty: "transform",
                            transitionDuration: 160,
                            transitionTimingFunction: "ease-out",
                          }}
                        />
                        <Icon icon={History} size={14} style={{ color: p.graphite, flexShrink: 0 }} />
                        <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, fontWeight: 600, color: p.inkStrong, numberOfLines: 1 }}>
                          提交历史
                        </Text>
                        <If when={wb.git.commitsLoading() && commits().length === 0}>
                          {() => <Spinner p={p} size={11} />}
                        </If>
                        <If when={commits().length > 0}>
                          {() => (
                            <Pill p={p} tone="neutral">
                              {commits().length}
                              {wb.git.commitsHasMore() ? "+" : ""} 条
                            </Pill>
                          )}
                        </If>
                      </View>
                    </Collapsible>
                  </View>
                )}
              </If>
            )}
          </If>
        </View>
      </Scroll>
    </View>
  );
}
