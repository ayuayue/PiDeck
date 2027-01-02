import { tr } from './i18n';
import { Clipboard, List, signal, Scroll, Text, View, type Signal } from "nsh";
import { ContextMenu, Input, MenuItem, MenuSeparator, Toggle, ToggleGroup } from "nsh/base";
import { Icon } from "./icon";
import { pluginActions, runPluginAction, shortcutLabel } from "./plugins/actions";
import { BookOpen, Star, PanelRight, Puzzle } from "nsh-icon-lucide";
import {
  Activity,
  Archive,
  ArchiveRestore,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleStop,
  Clock,
  Copy,
  CopyPlus,
  Ellipsis,
  FileDown,
  FileText,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  Layers,
  MessageSquare,
  MessageSquarePlus,
  Moon,
  Palette as PaletteIcon,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Trash2,
  X,
} from "nsh-icon-lucide";
import type { Project, ProjectGroup, SearchResult, Session } from "./api";
import { createProjectList, projectDropTarget } from "./projectOrder";
import { AcpToolLogo } from "./BackendPicker";
import { ScheduleDialog } from "./ScheduleDialog";
import { copy as scheduleCopy } from "./schedules";
import { GoalSessionBadge } from "./GoalPanel";
import type { Palette } from "./theme";
import { CONTROL, GAP, LAYOUT, RADIUS, SPACE, TYPE, EASE_OUT, FONT_MONO, FONT_SANS, THEME_OPTIONS, relTime, tailPath, themeOption } from "./theme";
import { AddProjectDialog, GroupDialog, ProjectDialog } from "./WorkspaceDialogs";
import { type SessionIndicatorState, type WorkspaceScope } from "./workbench";
import type { Workbench } from "./workbench";
import { Dot, IconButton, Kbd, Pill, Spinner, tip } from "./widgets";

function indicatorColor(p: Palette, state: SessionIndicatorState): string | null {
  if (state === "running") return p.statusRunning;
  if (state === "completed") return p.info;
  if (state === "failed") return p.danger;
  return null;
}

export interface SessionTreeNode {
  session: Session;
  children: SessionTreeNode[];
}

/** 按 parentSessionId 组装父子会话树；父会话不在当前列表中的孤立子代理保持在顶层可见。 */
export function buildSessionTree(list: Session[]): SessionTreeNode[] {
  const byId = new Map<string, Session>();
  for (const s of list) byId.set(s.id, s);
  const childrenMap = new Map<string, Session[]>();
  const roots: Session[] = [];
  for (const s of list) {
    const pid = s.parentSessionId?.trim() || "";
    if (pid && pid !== s.id && byId.has(pid)) {
      const arr = childrenMap.get(pid);
      if (arr) arr.push(s);
      else childrenMap.set(pid, [s]);
    } else {
      roots.push(s);
    }
  }
  const build = (session: Session, seen: Set<string>): SessionTreeNode => {
    const kids = (childrenMap.get(session.id) ?? []).filter((child) => !seen.has(child.id));
    const nextSeen = new Set(seen);
    nextSeen.add(session.id);
    return {
      session,
      children: kids.map((child) => build(child, nextSeen)),
    };
  };
  return roots.map((root) => build(root, new Set([root.id])));
}

function groupSessionTreeByDate(
  nodes: SessionTreeNode[],
  now = Date.now(),
): Array<{ key: string; label: string; items: SessionTreeNode[] }> {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const yesterday = today - 86_400_000;
  const week = today - 6 * 86_400_000;
  const buckets: Array<{ key: string; label: string; items: SessionTreeNode[] }> = [
    { key: "today", label: "今天", items: [] },
    { key: "yesterday", label: "昨天", items: [] },
    { key: "week", label: "近 7 天", items: [] },
    { key: "older", label: "更早", items: [] },
  ];
  for (const node of nodes) {
    const ts = node.session.updatedAt;
    if (ts >= today) buckets[0].items.push(node);
    else if (ts >= yesterday) buckets[1].items.push(node);
    else if (ts >= week) buckets[2].items.push(node);
    else buckets[3].items.push(node);
  }
  return buckets.filter((bucket) => bucket.items.length > 0);
}

export function acpBadgeLabel(session: Session): string {
  if (session.backend !== "acp") return "";
  const provider = session.provider?.trim();
  return provider && provider.toLowerCase() !== "acp" ? provider : "ACP";
}

function shortModel(model: string): string {
  if (!model) return tr("默认模型");
  const tail = model.split("/").filter(Boolean).pop() ?? model;
  return tail.length > 22 ? `${tail.slice(0, 21)}…` : tail;
}

function sessionSubtitle(session: Session, projectName?: string): string {
  const tag =
    session.backend === "acp"
      ? (session.provider && session.provider.toLowerCase() !== "acp" ? `ACP · ${session.provider}` : "ACP")
      : session.isSubagent
        ? tr("子代理")
        : session.source === "pi" || !session.source
          ? ""
          : session.source;
  const model = session.model ? shortModel(session.model) : (tag ? "" : tr("默认模型"));
  const parts = [projectName, tag, model].filter(Boolean);
  return parts.join(" · ") || tr("默认模型");
}

/** 标题变化时让会话行重新挂载，保证无障碍标签与右键菜单拿到新标题。 */
function sessionRowKey(session: Session): string {
  return `${session.id}|${session.title}`;
}

function SessionMenuItem(props: {
  p: Palette;
  icon: any;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  const p = props.p;
  const fg = props.disabled ? p.mist : props.danger ? p.danger : p.charcoal;
  return (
    <MenuItem
      disabled={props.disabled}
      destructive={props.danger}
      onSelect={() => {
        if (!props.disabled) props.onSelect();
      }}
      style={{
        minHeight: 30,
        borderRadius: 6,
        paddingHorizontal: SPACE.sm,
        paddingVertical: SPACE.sm,
        backgroundColor: "transparent",
        opacity: props.disabled ? 0.48 : 1,
      }}
      hoverStyle={{ backgroundColor: props.disabled ? "transparent" : props.danger ? p.dangerBg : p.ashHover }}
      activeStyle={{ backgroundColor: props.disabled ? "transparent" : p.ashActive }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        <Icon icon={props.icon} size={13} style={{ color: fg }} />
        <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 17, fontWeight: 500, color: fg, numberOfLines: 1 }}>
          {tr(props.label)}
        </Text>
      </View>
    </MenuItem>
  );
}

function SessionRow(props: {
  wb: Workbench;
  p: Palette;
  session: Session;
  now: number;
  projectName?: string;
  showPinAction?: boolean;
  archived?: boolean;
  compact?: boolean;
  isSubagentChild?: boolean;
  childCount?: number;
  childrenExpanded?: () => boolean;
  onToggleChildren?: () => void;
  onPress?: () => void;
}) {
  const wb = props.wb;
  const p = props.p;
  const session = props.session;
  const selected = () => wb.selectedSessionId() === session.id;
  const pinned = () => wb.pinnedSessionIds().includes(session.id);
  const indicator = () => wb.sessionIndicator(session.id);
  const dotColor = () => indicatorColor(p, indicator());
  const live = () => indicator() === "running";
  const goal = () => wb.goalForSession(session.id);
  const hasLiveAgent = () => wb.hasLiveAgent(session.id);
  const hasFilePath = () => !!(session.filePath || session.archivePath);
  const canCopy = () =>
    session.backend === "pi" && session.source === "pi" && session.provider !== "imported" && !!session.filePath;
  const actionBusy = (kind: "copy" | "export" | "markdown") => {
    const current = wb.sessionAction();
    return current?.sessionId === session.id && current.kind === kind;
  };
  const running = () => live();
  const acpTag = acpBadgeLabel(session);
  const showSubagentTag = !props.isSubagentChild && !!session.isSubagent;
  const copySessionPath = async () => {
    const path = session.filePath || session.archivePath;
    if (!path) {
      wb.showToast(tr("该会话没有可复制的本地文件路径"), "danger");
      return;
    }
    try {
      const result = await Clipboard.writeText(path);
      if (result === "failed") throw new Error(tr("系统剪贴板拒绝写入"));
      wb.showToast(tr("已复制会话文件路径"), "success");
    } catch (e) {
      wb.showToast(tr('复制会话路径失败：%{error}', { error: e instanceof Error ? e.message : String(e) }), "danger");
    }
  };
  const row = (
    <View
      hoverStyle={{ backgroundColor: selected() ? p.paper : p.ashHover }}
      activeStyle={{ backgroundColor: selected() ? p.paper : p.ashActive }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderRadius: 9,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: selected() ? p.hairline : "transparent",
        backgroundColor: selected() ? p.paper : "transparent",
        overflow: "hidden",
        paddingRight: props.showPinAction || props.archived ? SPACE.xs : 0,
        ...EASE_OUT,
      }}
    >
      <View
        role="button"
        focusable
        accessible
        accessibilityLabel={tr('会话 %{title}', { title: session.title })}
        onPress={() => {
          if (props.onPress) props.onPress();
          else if (props.projectName) wb.openSearchSession(session);
          else wb.selectSession(session.id);
        }}
        style={{
          flex: 1,
          minWidth: 0,
          paddingHorizontal: SPACE.sm,
          paddingVertical: props.compact ? SPACE.xs : SPACE.sm,
          gap: GAP.tight,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
          <If when={!!props.isSubagentChild || showSubagentTag}>
            <Icon icon={Bot} size={11.5} style={{ color: p.graphite, flexShrink: 0 }} />
          </If>
          <Text
            style={{
              flex: 1,
              fontSize: props.isSubagentChild ? 12 : props.compact ? 12.5 : 13,
              lineHeight: props.isSubagentChild ? 16 : props.compact ? 17 : 18,
              fontWeight: selected() || live() ? 600 : props.isSubagentChild ? 400 : 500,
              letterSpacing: -0.1,
              color: selected() ? p.inkStrong : props.isSubagentChild ? p.slate : p.charcoal,
              fontFamily: FONT_SANS,
              numberOfLines: 1,
            }}
          >
            {session.title}
          </Text>
          <If when={!!acpTag && !!props.compact}>
            {() => (
              <View accessible accessibilityLabel={acpTag} tooltip={tip(p, acpTag)} style={{ flexShrink: 0 }}>
                <AcpToolLogo wb={wb} toolId={session.acpToolId} provider={session.provider} />
              </View>
            )}
          </If>
          <If when={showSubagentTag && !!props.compact}>
            <View
              style={{
                paddingHorizontal: SPACE.xs,
                borderRadius: 4,
                borderCurve: "continuous",
                backgroundColor: p.ash,
                flexShrink: 0,
              }}
            >
              <Text style={{ fontSize: 9.5, lineHeight: 12, fontWeight: 500, color: p.graphite, fontFamily: FONT_SANS }}>
                {tr('子代理')}
              </Text>
            </View>
          </If>
          <If when={goal() !== null}>
            {() => <GoalSessionBadge goal={goal()!} p={p} compact />}
          </If>
          <If when={dotColor() !== null}>
            <Dot color={dotColor()!} size={6} pulse={live()} />
          </If>
          <If when={!props.showPinAction && pinned()}>
            <Icon icon={Pin} size={11} style={{ color: p.warning }} />
          </If>
          <If when={!!props.compact}>
            <Text style={{ fontSize: TYPE.micro, lineHeight: 14, color: p.graphite, fontFamily: FONT_SANS, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
              {relTime(session.updatedAt, props.now)}
            </Text>
          </If>
        </View>
        <If when={!props.compact}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
            <Text
              style={{
                flex: 1,
                fontSize: TYPE.micro,
                lineHeight: 15,
                fontWeight: 400,
                color: p.graphite,
                fontFamily: FONT_SANS,
                numberOfLines: 1,
              }}
            >
              {sessionSubtitle(session, props.projectName)}
            </Text>
            <Text style={{ fontSize: TYPE.micro, lineHeight: 15, color: p.graphite, fontFamily: FONT_SANS, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
              {relTime(session.updatedAt, props.now)}
            </Text>
          </View>
        </If>
      </View>
      <If when={(props.childCount ?? 0) > 0 && !!props.onToggleChildren}>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel={tr(props.childrenExpanded?.() ? '收起 %{count} 个子代理' : '展开 %{count} 个子代理', { count: props.childCount ?? 0 })}
          accessibilityState={{ expanded: !!props.childrenExpanded?.() }}
          tooltip={tip(p, tr(props.childrenExpanded?.() ? '收起 %{count} 个子代理会话' : '展开 %{count} 个子代理会话', { count: props.childCount ?? 0 }))}
          onPress={() => props.onToggleChildren?.()}
          hoverStyle={{ backgroundColor: p.ashActive }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.xs,
            paddingVertical: SPACE.xs,
            marginRight: SPACE.xs,
            borderRadius: 5,
            borderCurve: "continuous",
            backgroundColor: p.ash,
            flexShrink: 0,
          }}
        >
          <Icon
            icon={props.childrenExpanded?.() ? ChevronDown : ChevronRight}
            size={9.5}
            style={{ color: p.graphite }}
          />
          <Icon icon={Bot} size={9.5} style={{ color: p.graphite }} />
          <Text style={{ fontSize: 9.5, lineHeight: 12, fontWeight: 500, color: p.graphite, fontFamily: FONT_SANS, fontVariant: ["tabular-nums"] }}>
            {props.childCount}
          </Text>
        </View>
      </If>
      <If when={!!props.showPinAction}>
        <IconButton
          p={p}
          icon={pinned() ? PinOff : Pin}
          size={24}
          iconSize={13}
          tooltip={pinned() ? "取消固定" : "固定到聊天"}
          accessibilityLabel={tr(pinned() ? '取消固定会话 %{title}' : '固定会话 %{title}', { title: session.title })}
          onPress={() => void wb.pinSession(session, !pinned())}
        />
      </If>
      <If when={!!props.archived}>
        <IconButton
          p={p}
          icon={ArchiveRestore}
          size={24}
          iconSize={13}
          tooltip={tr("恢复会话")}
          accessibilityLabel={tr('恢复已归档会话 %{title}', { title: session.title })}
          onPress={() => void wb.archiveSession(session, false)}
        />
        <IconButton
          p={p}
          icon={Trash2}
          size={24}
          iconSize={13}
          tooltip={tr("删除会话")}
          accessibilityLabel={tr('删除已归档会话 %{title}', { title: session.title })}
          onPress={() => wb.openSessionDialog("delete", session)}
        />
      </If>
    </View>
  );
  return (
    <ContextMenu
      trigger={row}
      popupStyle={{
        width: 226,
        padding: SPACE.xs,
        backgroundColor: p.paper,
        borderWidth: 1,
        borderColor: p.hairlineStrong,
        borderRadius: 10,
        boxShadow: p.shadowModal,
      }}
    >
      {/* 常用操作 */}
      <SessionMenuItem p={p} icon={Pencil} label={tr("重命名")} onSelect={() => wb.openSessionDialog("rename", session)} />
      <SessionMenuItem
        p={p}
        icon={CopyPlus}
        label={actionBusy("copy") ? "正在复制会话…" : "复制会话"}
        disabled={!canCopy() || !!wb.sessionAction()}
        onSelect={() => void wb.copySession(session)}
      />
      <SessionMenuItem
        p={p}
        icon={FileDown}
        label={actionBusy("export") ? "正在导出 HTML…" : "导出 HTML"}
        disabled={!hasFilePath() || !!wb.sessionAction()}
        onSelect={() => void wb.exportSession(session)}
      />
      <SessionMenuItem
        p={p}
        icon={FileText}
        label={actionBusy("markdown") ? "正在导出 Markdown…" : "导出 Markdown"}
        disabled={!hasFilePath() || !!wb.sessionAction()}
        onSelect={() => void wb.exportSessionMarkdown(session)}
      />
      <SessionMenuItem
        p={p}
        icon={pinned() ? PinOff : Pin}
        label={pinned() ? "取消固定" : "固定到聊天"}
        disabled={!!props.archived}
        onSelect={() => void wb.pinSession(session, !pinned())}
      />
      <MenuSeparator style={{ height: 1, marginVertical: SPACE.xs, marginHorizontal: SPACE.xs, backgroundColor: p.hairline }} />
      {/* 运行控制 */}
      <SessionMenuItem
        p={p}
        icon={CircleStop}
        label={wb.chat.preparing() && selected() ? "停止回答（准备中）" : "停止回答"}
        disabled={!running() || (selected() && wb.chat.preparing())}
        onSelect={() => void wb.stopSession(session)}
      />
      <SessionMenuItem
        p={p}
        icon={Power}
        label={tr("关闭 Agent")}
        danger
        disabled={!hasLiveAgent()}
        onSelect={() => void wb.closeAgent(session)}
      />
      <MenuSeparator style={{ height: 1, marginVertical: SPACE.xs, marginHorizontal: SPACE.xs, backgroundColor: p.hairline }} />
      {/* 文件与生命周期 */}
      <SessionMenuItem
        p={p}
        icon={Copy}
        label={tr("复制会话路径")}
        disabled={!hasFilePath()}
        onSelect={() => void copySessionPath()}
      />
      <SessionMenuItem
        p={p}
        icon={props.archived ? ArchiveRestore : Archive}
        label={props.archived ? "恢复会话" : "归档会话"}
        onSelect={() => void wb.archiveSession(session, !props.archived)}
      />
      <MenuSeparator style={{ height: 1, marginVertical: SPACE.xs, marginHorizontal: SPACE.xs, backgroundColor: p.hairline }} />
      <SessionMenuItem
        p={p}
        icon={Trash2}
        label={tr("删除会话")}
        danger
        onSelect={() => wb.openSessionDialog("delete", session)}
      />
    </ContextMenu>
  );
}

function SessionPaginationFooter(props: {
  p: Palette;
  hasMore: boolean;
  canCollapse: boolean;
  remaining: number;
  loading: boolean;
  loadMoreLabel: string;
  collapseLabel: string;
  compact?: boolean;
  onLoadMore: () => void;
  onCollapse: () => void;
}) {
  const p = props.p;
  if (!props.hasMore && !props.canCollapse) return null;
  const buttonStyle = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    gap: GAP.tight,
    paddingHorizontal: SPACE.sm,
    paddingVertical: SPACE.xs,
    borderRadius: 7,
    borderCurve: "continuous" as const,
    borderWidth: 1,
    borderColor: p.hairline,
    backgroundColor: "transparent",
    ...EASE_OUT,
  };
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.related,
        marginTop: props.compact ? 0 : SPACE.xs,
        marginHorizontal: props.compact ? 0 : SPACE.sm,
      }}
    >
      <If when={props.hasMore}>
        <View
          role="button"
          focusable={!props.loading}
          accessible
          accessibilityLabel={tr(props.loadMoreLabel)}
          accessibilityState={{ disabled: props.loading, busy: props.loading }}
          onPress={() => {
            if (!props.loading) props.onLoadMore();
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
          style={{ ...buttonStyle, flex: 1, minWidth: 0 }}
        >
          <If
            when={props.loading}
            else={<Icon icon={ChevronDown} size={12} style={{ color: p.mist, flexShrink: 0 }} />}
          >
            <Spinner p={p} size={11} />
          </If>
          <Text
            style={{
              fontSize: 11.5,
              lineHeight: 15,
              fontWeight: 500,
              color: p.graphite,
              fontFamily: FONT_SANS,
              numberOfLines: 1,
            }}
          >
            {props.loading ? tr("正在加载更多…") : props.remaining > 0 ? tr('加载更多（还有 %{count} 条）', { count: props.remaining }) : tr("加载更多")}
          </Text>
        </View>
      </If>
      <If when={props.canCollapse}>
        <View
          role="button"
          focusable={!props.loading}
          accessible
          accessibilityLabel={tr(props.collapseLabel)}
          accessibilityState={{ disabled: props.loading }}
          tooltip={tip(p, tr("收起已展开的更多会话"))}
          onPress={() => {
            if (!props.loading) props.onCollapse();
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
          style={{
            ...buttonStyle,
            flex: props.hasMore ? undefined : 1,
            flexShrink: 0,
            opacity: props.loading ? 0.55 : 1,
          }}
        >
          <Icon icon={ChevronUp} size={12} style={{ color: p.mist, flexShrink: 0 }} />
          <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 500, color: p.graphite, fontFamily: FONT_SANS }}>
            {tr('收起')}
          </Text>
        </View>
      </If>
    </View>
  );
}

function ArchivedSection(props: {
  wb: Workbench;
  p: Palette;
  now: number;
  expandedSubagentIds: Signal<Record<string, boolean>>;
}) {
  const wb = props.wb;
  const p = props.p;
  const archivedCount = () => Math.max(wb.archivedSessionTotal(), wb.archivedSessions().length);
  const archivedRemaining = () => Math.max(0, wb.archivedSessionTotal() - wb.archivedSessions().length);
  const projectName = (id: string) => wb.projects().find((project) => project.id === id)?.name ?? tr("未归属项目");
  return (
    <If when={wb.archivedSessions().length > 0}>
      <View style={{ marginTop: SPACE.xs }}>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel={tr("已归档会话")}
          onPress={() => wb.toggleArchived()}
          hoverStyle={{ backgroundColor: p.ashHover }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.sm,
            paddingVertical: SPACE.sm,
            borderRadius: 7,
            marginHorizontal: SPACE.xs,
          }}
        >
          <Icon
            icon={wb.archivedOpen() ? ChevronDown : ChevronRight}
            size={13}
            style={{ color: p.graphite }}
          />
          <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.graphite }}>
            {tr('已归档')}
          </Text>
          <Text style={{ fontSize: 10.5, lineHeight: 13, color: p.mist }}>
            {archivedCount()}
          </Text>
        </View>
        <If when={wb.archivedOpen()}>
          <View style={{ paddingHorizontal: SPACE.sm }}>
            <Each
              of={buildSessionTree(wb.archivedSessions())}
              key={(node) => `${sessionRowKey(node.session)}:${node.children.length}`}
            >
              {(getNode) => (
                <SessionTreeBranch
                  wb={wb}
                  p={p}
                  node={getNode()}
                  now={props.now}
                  archived
                  projectName={projectName}
                  expandedSubagentIds={props.expandedSubagentIds}
                  onPressSession={(ses) => wb.openSearchSession(ses)}
                />
              )}
            </Each>
            <If when={wb.archivedSessionsHasMore() || wb.archivedSessionsCanCollapse()}>
              {() => (
                <SessionPaginationFooter
                  p={p}
                  hasMore={wb.archivedSessionsHasMore()}
                  canCollapse={wb.archivedSessionsCanCollapse()}
                  remaining={archivedRemaining()}
                  loading={wb.archivedLoadingMore()}
                  loadMoreLabel="加载更多已归档会话"
                  collapseLabel="收起已归档会话"
                  compact
                  onLoadMore={() => void wb.loadMoreArchivedSessions()}
                  onCollapse={() => wb.collapseArchivedSessions()}
                />
              )}
            </If>
          </View>
        </If>
      </View>
    </If>
  );
}

function SearchResultRow(props: { wb: Workbench; p: Palette; session: () => SearchResult; now: number }) {
  const wb = props.wb;
  const p = props.p;
  const session = props.session;
  const selected = () => wb.selectedSessionId() === session().id;
  const pinned = () => wb.pinnedSessionIds().includes(session().id);
  const projectName = () => wb.projects().find((project) => project.id === session().projectId)?.name ?? tr("未归属项目");
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={tr('会话 %{title}', { title: session().title })}
      onPress={() => wb.openSearchSession(session())}
      tooltip={tip(p, session().title)}
      focusVisibleStyle={{ borderColor: p.ink }}
      hoverStyle={{ backgroundColor: selected() ? p.paper : p.ashHover }}
      activeStyle={{ backgroundColor: selected() ? p.paper : p.ashActive }}
      style={{
        padding: SPACE.sm,
        borderRadius: RADIUS.control,
        borderWidth: 1,
        borderColor: selected() ? p.hairlineStrong : "transparent",
        backgroundColor: selected() ? p.paper : "transparent",
        gap: GAP.tight,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: TYPE.control,
            lineHeight: 18,
            fontWeight: selected() ? 600 : 500,
            color: selected() ? p.inkStrong : p.charcoal,
            numberOfLines: 1,
          }}
        >
          {session().title}
        </Text>
        <If when={pinned()}>
          <Icon icon={Pin} size={11} style={{ color: p.warning }} />
        </If>
        <Pill p={p} tone={session().matchIn === "content" ? "accent" : "neutral"} mono>
          {tr(session().matchIn === "content" ? "内容" : session().matchIn === "title" ? "标题" : "匹配")}
        </Pill>
      </View>
      <If when={!!session().snippet}>
        <Text
          style={{
            fontSize: TYPE.caption,
            lineHeight: 18,
            color: p.slate,
            numberOfLines: 2,
          }}
        >
          {session().snippet}
        </Text>
      </If>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
        <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.micro, lineHeight: 16, color: p.graphite, numberOfLines: 1 }}>
          {projectName()} · {shortModel(session().model)}
        </Text>
        <Text style={{ fontSize: TYPE.micro, lineHeight: 16, color: p.graphite, flexShrink: 0 }}>
          {relTime(session().updatedAt, props.now)}
        </Text>
      </View>
    </View>
  );
}

function SectionLabel(props: { p: Palette; label: string; count?: number; right?: any }) {
  const p = props.p;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: SPACE.lg,
        paddingTop: SPACE.lg,
        paddingBottom: SPACE.xs,
        gap: GAP.related,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: TYPE.micro, lineHeight: 15, fontWeight: 500, letterSpacing: 0.2, color: p.graphite, fontFamily: FONT_SANS }}>
          {tr(props.label)}
        </Text>
        <If when={props.count !== undefined}>
          <Text style={{ fontSize: TYPE.micro, lineHeight: 15, fontWeight: 400, color: p.graphite, fontFamily: FONT_SANS, fontVariant: ["tabular-nums"] }}>
            {props.count ?? 0}
          </Text>
        </If>
      </View>
      {props.right ?? null}
    </View>
  );
}

function EmptyHint(props: { p: Palette; text: string }) {
  return (
    <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.sm }}>
      <Text style={{ fontSize: 12, lineHeight: 17, color: props.p.graphite, fontFamily: FONT_SANS }}>
        {tr(props.text)}
      </Text>
    </View>
  );
}

function ScopeTab(props: {
  p: Palette;
  label: string;
  icon: any;
  active: boolean;
  shortcut: string;
  onPress: () => void;
}) {
  const p = props.p;
  return (
    <Toggle
      pressed={props.active}
      accessibilityLabel={tr(props.label)}
      tooltip={tip(p, `${tr(props.label)} (Ctrl ${props.shortcut})`)}
      onChange={() => props.onPress()}
      hoverStyle={{ backgroundColor: props.active ? p.paper : p.ashHover }}
      activeStyle={{ backgroundColor: props.active ? p.paper : p.ashActive }}
      style={{
        flex: 1,
        height: 28,
        borderRadius: 7,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: props.active ? p.paper : "transparent",
        boxShadow: props.active ? p.shadowSegment : undefined,
        ...EASE_OUT,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: GAP.tight }}>
        <Icon icon={props.icon} size={13} style={{ color: props.active ? p.inkStrong : p.graphite }} />
        <Text
          style={{
            fontSize: 12,
            lineHeight: 16,
            fontWeight: props.active ? 600 : 500,
            color: props.active ? p.inkStrong : p.graphite,
            fontFamily: FONT_SANS,
          }}
        >
          {tr(props.label)}
        </Text>
      </View>
    </Toggle>
  );
}

type RunningItem = {
  key: string;
  runtimeId?: number;
  title: string;
  statusText: string;
  tone: "info" | "success" | "danger";
  streaming: boolean;
  sub: string;
  onPress: () => void;
};

function RunningCard(props: { p: Palette; item: RunningItem }) {
  const p = props.p;
  const item = props.item;
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={tr('运行中会话 %{title}', { title: item.title })}
      onPress={item.onPress}
      hoverStyle={{ borderColor: p.hairlineBold }}
      style={{
        borderRadius: 10,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: p.hairline,
        backgroundColor: p.paper,
        paddingHorizontal: SPACE.sm,
        paddingVertical: SPACE.sm,
        gap: GAP.tight,
        boxShadow: p.shadowCard,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        <Dot
          color={item.tone === "danger" ? p.danger : item.streaming ? p.info : p.success}
          size={6.5}
          pulse={item.streaming}
        />
        <Text
          style={{
            flex: 1,
            fontSize: 13,
            lineHeight: 18,
            fontWeight: 600,
            letterSpacing: -0.1,
            color: p.inkStrong,
            fontFamily: FONT_SANS,
            numberOfLines: 1,
          }}
        >
          {item.title}
        </Text>
        <Pill p={p} tone={item.tone}>
          {tr(item.statusText)}
        </Pill>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
        <Icon icon={Radio} size={11} style={{ color: p.mist }} />
        <Text style={{ fontSize: 11, lineHeight: 15, color: p.mist, numberOfLines: 1 }}>
          {item.sub}
        </Text>
      </View>
    </View>
  );
}

function ActivityContent(props: {
  wb: Workbench;
  p: Palette;
  now: number;
  expandedSubagentIds: Signal<Record<string, boolean>>;
}) {
  const wb = props.wb;
  const p = props.p;
  const activeSession = () => (wb.view() === "session" ? wb.selectedSession() : null);
  const draftActive = () => {
    const project = wb.selectedProject();
    return wb.view() === "new" && !!project && (wb.busy() || wb.chat.status() !== "idle");
  };
  const stateLabel = () => {
    if (wb.chat.preparing()) return "准备中";
    if (wb.chat.streaming()) return "正在生成";
    if (wb.chat.sending()) return "发送中";
    if (wb.chat.stopping()) return "停止中";
    return "已连接 · 等待输入";
  };
  const projectName = (id: string) => wb.projects().find((project) => project.id === id)?.name ?? tr("未归属项目");
  const normPath = (value: string) => value.replace(/\//g, "\\").toLowerCase();
  const findSessionForRuntime = (rt: { sessionFile?: string | null; sessionId?: string | null; runtimeId: number }) => {
    const pool = [...Object.values(wb.knownSessions()), ...wb.sessions(), ...wb.globalSessions(), ...wb.chatSessions()];
    const file = rt.sessionFile ? normPath(rt.sessionFile) : "";
    if (file) {
      const byFile = pool.find((s) => s.filePath && normPath(s.filePath) === file);
      if (byFile) return byFile;
    }
    if (rt.sessionId) {
      const byId = pool.find((s) => s.id === rt.sessionId);
      if (byId) return byId;
    }
    if (rt.runtimeId === wb.chat.runtimeId() && activeSession()) return activeSession();
    return null;
  };
  const runningItems = (): RunningItem[] => {
    const items: RunningItem[] = [];
    const active = activeSession();
    const runtimeList = [...wb.runtimes(), ...wb.acpRuntimes().filter((rt) => rt.alive !== false && !!rt.sessionId)];
    const activeRid = wb.chat.runtimeId();
    const hasActiveRuntime = activeRid !== null && runtimeList.some((rt) => rt.runtimeId === activeRid);
    const activeConnected = () => {
      if (!active || hasActiveRuntime) return false;
      if (wb.busy() || wb.chat.preparing() || wb.chat.streaming() || wb.chat.sending()) return true;
      if (activeRid !== null) return true;
      return wb.chat.status() === "ready" || wb.chat.status() === "streaming" || wb.chat.status() === "error";
    };
    if (active && activeConnected()) {
      const streaming = wb.busy();
      items.push({
        key: `active-${active.id}`,
        runtimeId: activeRid ?? undefined,
        title: active.title,
        statusText: stateLabel(),
        tone: streaming ? "info" : wb.chat.status() === "error" ? "danger" : "success",
        streaming,
        sub: `${projectName(active.projectId)} · ${streaming ? shortModel(active.model ?? wb.chat.model()?.id ?? "") : tr("等待输入")}`,
        onPress: () => wb.openSearchSession(active),
      });
    } else if (!active && draftActive()) {
      const project = wb.selectedProject();
      items.push({
        key: "draft",
        runtimeId: activeRid ?? undefined,
        title: tr("新会话草稿"),
        statusText: wb.chat.status() === "idle" ? "准备中" : stateLabel(),
        tone: wb.busy() ? "info" : "success",
        streaming: wb.busy(),
        sub: `${project?.name ?? tr("工作区")} · ${wb.busy() ? shortModel(wb.chat.model()?.id ?? "") : tr("等待输入")}`,
        onPress: () => wb.showToast(tr("当前已打开此会话")),
      });
    }
    for (const rt of runtimeList) {
      if (rt.alive === false) continue;
      if (rt.status !== "streaming" && rt.status !== "ready" && rt.status !== "error") continue;
      const session = findSessionForRuntime(rt);
      const isActive = activeRid !== null && rt.runtimeId === activeRid && !!active && session?.id === active.id;
      if (items.some((item) => item.runtimeId === rt.runtimeId || (session && item.key === `active-${session.id}`))) continue;
      const streaming = !!rt.streaming;
      const errored = rt.status === "error";
      const rtProject = projectName(rt.projectId);
      const rtModel = shortModel(session?.model ?? rt.model?.id ?? "");
      items.push({
        key: `runtime-${rt.runtimeId}`,
        runtimeId: rt.runtimeId,
        title: session?.title ?? tr(rt.sessionFile ? "后台会话" : "新会话草稿"),
        statusText: streaming ? "正在生成" : errored ? "已退出" : "已连接 · 等待输入",
        tone: errored ? "danger" : streaming ? "info" : "success",
        streaming,
        sub: `${rtProject} · ${rtModel || tr("后台")} · ${tr(isActive ? "当前" : "后台")}`,
        onPress: () => {
          if (session) wb.openSearchSession(session);
          else wb.showToast(tr("会话尚未收录，请稍后再试"));
        },
      });
    }
    return items;
  };
  const recent = () => wb.globalSessions();
  const recentTotal = () => Math.max(wb.globalSessionTotal(), recent().length);
  const recentRemaining = () => Math.max(0, wb.globalSessionTotal() - recent().length);
  const groups = () => groupSessionTreeByDate(buildSessionTree(recent()), props.now);

  return (
    <View style={{ paddingBottom: SPACE.sm }}>
      <SectionLabel p={p} label={tr("运行中")} count={runningItems().length} />
      <If
        when={runningItems().length > 0}
        else={<EmptyHint p={p} text="当前没有运行中的会话。运行中的会话会留在后台，并显示在这里。" />}
      >
        <View style={{ paddingHorizontal: SPACE.md, paddingBottom: SPACE.xs, gap: GAP.group }}>
          <Each of={runningItems()} key={(item) => `${item.key}:${item.statusText}:${item.sub}`}>
            {(getItem) => <RunningCard p={p} item={getItem()} />}
          </Each>
        </View>
      </If>

      <SectionLabel p={p} label={tr("最近历史")} count={recentTotal()} />
      <If when={groups().length === 0}>
        <EmptyHint p={p} text="还没有会话记录" />
      </If>
      <Each of={groups()} key={(group) => group.key}>
        {(getGroup) => (
          <View>
            <View style={{ paddingHorizontal: SPACE.lg, paddingTop: SPACE.sm, paddingBottom: SPACE.xs }}>
              <Text style={{ fontSize: 11, lineHeight: 15, fontWeight: 500, color: p.mist, fontFamily: FONT_SANS }}>
                {tr(getGroup().label)}
              </Text>
            </View>
            <View style={{ paddingHorizontal: SPACE.sm }}>
              <Each of={getGroup().items} key={(node) => `${sessionRowKey(node.session)}:${node.children.length}`}>
                {(getNode) => (
                  <SessionTreeBranch
                    wb={wb}
                    p={p}
                    node={getNode()}
                    now={props.now}
                    projectName={projectName}
                    expandedSubagentIds={props.expandedSubagentIds}
                  />
                )}
              </Each>
            </View>
          </View>
        )}
      </Each>
      <If when={wb.globalSessionsHasMore() || wb.globalSessionsCanCollapse()}>
        {() => (
          <SessionPaginationFooter
            p={p}
            hasMore={wb.globalSessionsHasMore()}
            canCollapse={wb.globalSessionsCanCollapse()}
            remaining={recentRemaining()}
            loading={wb.globalSessionsLoadingMore()}
            loadMoreLabel="加载更多最近历史"
            collapseLabel="收起最近历史"
            onLoadMore={() => void wb.loadMoreGlobalSessions()}
            onCollapse={() => wb.collapseGlobalSessions()}
          />
        )}
      </If>

      <ArchivedSection wb={wb} p={p} now={props.now} expandedSubagentIds={props.expandedSubagentIds} />
    </View>
  );
}

function ChatContent(props: {
  wb: Workbench;
  p: Palette;
  now: number;
  expandedSubagentIds: Signal<Record<string, boolean>>;
}) {
  const wb = props.wb;
  const p = props.p;
  const chatProject = () => wb.chatProject();
  const pinned = () => wb.pinnedSessions();
  const others = () => {
    const pinnedIds = new Set(wb.pinnedSessionIds());
    return wb.chatSessions().filter((session) => !pinnedIds.has(session.id));
  };
  const chatRemaining = () => Math.max(0, wb.chatSessionTotal() - wb.chatSessions().length);
  const othersTotal = () => {
    const chatId = chatProject()?.id;
    const pinnedInChat = chatId ? pinned().filter((s) => s.projectId === chatId).length : 0;
    return Math.max(others().length, wb.chatSessionTotal() - pinnedInChat);
  };
  const projectName = (id: string) => wb.projects().find((project) => project.id === id)?.name ?? tr("未归属项目");

  return (
    <View style={{ paddingBottom: SPACE.sm }}>
      <View style={{ paddingHorizontal: SPACE.md, paddingTop: SPACE.xs, paddingBottom: SPACE.sm }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.related,
            borderRadius: 10,
            borderCurve: "continuous",
            borderWidth: 1,
            borderColor: p.hairline,
            backgroundColor: p.paper,
            paddingHorizontal: SPACE.sm,
            paddingVertical: SPACE.sm,
            boxShadow: p.shadowCard,
          }}
        >
          <View
            style={{
              width: 30,
              height: 30,
              borderRadius: 8,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: p.accentSoft,
            }}
          >
            <Icon icon={MessageSquare} size={15} style={{ color: p.ink }} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
            <Text style={{ fontSize: 13, lineHeight: 17, fontWeight: 600, color: p.inkStrong, numberOfLines: 1 }}>
              {chatProject()?.name ?? "PiDeck Chat"}
            </Text>
            <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}>
              {chatProject()
                ? tr('%{count} 个会话 · %{path}', { count: chatProject()?.sessionCount ?? 0, path: tailPath(chatProject()?.path ?? "", 22) })
                : tr("未找到 PiDeck 的聊天项目")}
            </Text>
          </View>
          <IconButton
            p={p}
            icon={MessageSquarePlus}
            variant="primary"
            size={28}
            iconSize={14}
            tooltip={tr("新建聊天")}
            accessibilityLabel={tr("新建聊天")}
            onPress={() => void wb.startNewChat()}
          />
        </View>
      </View>

      <SectionLabel p={p} label={tr("已固定")} count={pinned().length} />
      <If when={pinned().length === 0}>
        <EmptyHint p={p} text="在 Chat 会话右侧点图钉，可把常用聊天固定在这里。" />
      </If>
      <View style={{ paddingHorizontal: SPACE.sm }}>
        <List each={pinned()} viewport="parent" estimatedItemSize={55} keyExtractor={sessionRowKey}>
          {(item) => (
            <Each of={[item()]} key={sessionRowKey}>
              {(getSession) => (
                <SessionRow
                  wb={wb}
                  p={p}
                  session={getSession()}
                  now={props.now}
                  projectName={projectName(getSession().projectId)}
                  showPinAction
                  onPress={() => wb.openSearchSession(getSession())}
                />
              )}
            </Each>
          )}
        </List>
      </View>

      <SectionLabel p={p} label={tr("Chat 最近会话")} count={othersTotal()} />
      <If when={others().length === 0}>
        <EmptyHint p={p} text={chatProject() ? "点击右上角「新建聊天」开始对话。" : "没有可用的 Chat 项目。"} />
      </If>
      <View style={{ paddingHorizontal: SPACE.sm }}>
        <Each
          of={buildSessionTree(others())}
          key={(node) => `${sessionRowKey(node.session)}:${node.children.length}`}
        >
          {(getNode) => (
            <SessionTreeBranch
              wb={wb}
              p={p}
              node={getNode()}
              now={props.now}
              showPinAction
              expandedSubagentIds={props.expandedSubagentIds}
              onPressSession={(ses) => wb.openSearchSession(ses)}
            />
          )}
        </Each>
        <If when={wb.chatSessionsHasMore() || wb.chatSessionsCanCollapse()}>
          {() => (
            <SessionPaginationFooter
              p={p}
              hasMore={wb.chatSessionsHasMore()}
              canCollapse={wb.chatSessionsCanCollapse()}
              remaining={chatRemaining()}
              loading={wb.chatSessionsLoadingMore()}
              loadMoreLabel="加载更多聊天会话"
              collapseLabel="收起聊天会话"
              compact
              onLoadMore={() => void wb.loadMoreChatSessions()}
              onCollapse={() => wb.collapseChatSessions()}
            />
          )}
        </If>
      </View>
    </View>
  );
}

function SessionTreeBranch(props: {
  wb: Workbench;
  p: Palette;
  node: SessionTreeNode;
  now: number;
  depth?: number;
  compact?: boolean;
  archived?: boolean;
  showPinAction?: boolean;
  projectName?: (projectId: string) => string;
  expandedSubagentIds?: Signal<Record<string, boolean>>;
  onPressSession?: (session: Session) => void;
}) {
  const depth = props.depth ?? 0;
  const node = props.node;
  const childPage = 10;
  const childLimit = signal(childPage);
  const localExpanded = signal(false);
  const isExpanded = () =>
    props.expandedSubagentIds ? !!props.expandedSubagentIds()[node.session.id] : localExpanded();
  const toggleExpanded = () => {
    if (isExpanded()) childLimit.set(childPage);
    if (props.expandedSubagentIds) {
      const current = props.expandedSubagentIds();
      props.expandedSubagentIds.set({ ...current, [node.session.id]: !current[node.session.id] });
    } else {
      localExpanded.set(!localExpanded());
    }
  };
  return (
    <View>
      <SessionRow
        wb={props.wb}
        p={props.p}
        session={node.session}
        now={props.now}
        compact={props.compact}
        archived={props.archived}
        showPinAction={props.showPinAction}
        projectName={props.projectName?.(node.session.projectId)}
        isSubagentChild={depth > 0}
        childCount={node.children.length}
        childrenExpanded={isExpanded}
        onToggleChildren={toggleExpanded}
        onPress={props.onPressSession ? () => props.onPressSession!(node.session) : undefined}
      />
      <If when={node.children.length > 0 && isExpanded()}>
        {() => (
          <View
            style={{
              marginLeft: SPACE.sm,
              paddingLeft: SPACE.sm,
              borderLeftWidth: 1,
              borderLeftColor: props.p.hairline,
            }}
          >
            <Each of={node.children.slice(0, childLimit())} key={(child) => `${sessionRowKey(child.session)}:${child.children.length}`}>
              {(getChild) => (
                <SessionTreeBranch
                  wb={props.wb}
                  p={props.p}
                  node={getChild()}
                  now={props.now}
                  depth={depth + 1}
                  compact={props.compact}
                  archived={props.archived}
                  showPinAction={props.showPinAction}
                  projectName={props.projectName}
                  expandedSubagentIds={props.expandedSubagentIds}
                  onPressSession={props.onPressSession}
                />
              )}
            </Each>
            <If when={node.children.length > childPage}>
              {() => (
                <SessionPaginationFooter
                  p={props.p}
                  hasMore={childLimit() < node.children.length}
                  canCollapse={childLimit() > childPage}
                  remaining={node.children.length - childLimit()}
                  loading={false}
                  compact={props.compact}
                  loadMoreLabel={tr('加载更多子代理 %{title}', { title: node.session.title })}
                  collapseLabel={tr('收起更多子代理 %{title}', { title: node.session.title })}
                  onLoadMore={() => childLimit.update((n) => n + childPage)}
                  onCollapse={() => childLimit.set(childPage)}
                />
              )}
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

interface ProjectRowsProps {
  wb: Workbench;
  p: Palette;
  now: number;
  list: ReturnType<typeof createProjectList>;
  expandedSubagentIds: Signal<Record<string, boolean>>;
}

function ProjectRows(props: ProjectRowsProps) {
  return (
    <List each={props.list.items()} viewport="parent" estimatedItemSize={54}
      contentStyle={{ gap: GAP.related }} keyExtractor={(project) => project.id}>
      {(item) => (
        <Each of={[item()]} key={(project) => project.id}>
          {(project) => <ProjectRow {...props} project={project()} />}
        </Each>
      )}
    </List>
  );
}

function ProjectRow(props: ProjectRowsProps & { project: Project }) {
  const wb = props.wb;
  const p = props.p;
  const projectId = props.project.id;
  const drop = projectDropTarget(props.list, projectId);
  const fallback = props.project;
  const project = () => wb.projects().find((item) => item.id === projectId) ?? fallback;
  const expanded = () => !!wb.expandedProjectIds()[projectId];
  const projectList = () => {
    const cached = wb.projectSessions()[projectId];
    if (cached) return cached;
    if (wb.selectedProjectId() === projectId) return wb.sessions();
    return [];
  };
  const loadingSessions = () =>
    !!wb.projectSessionsLoading()[projectId] ||
    (wb.selectedProjectId() === projectId && wb.sessionStatus() === "loading" && projectList().length === 0);
  const activeProject = () => wb.selectedProjectId() === projectId;
  const selected = () => activeProject() && wb.view() === "home";
  const missing = () => !project().exists && project().kind !== "chat";
  const liveCount = () => {
    const acpLive = wb.acpRuntimes().filter((acp) => acp.alive !== false && acp.projectId === projectId &&
      (acp.streaming || acp.status === "starting" || acp.status === "streaming")).length;
    return wb.runtimes().filter((rt) => rt.projectId === projectId && rt.streaming).length + acpLive;
  };

  return (
    <View style={{ gap: GAP.tight }}>
      <View
        canDrop={drop.canDrop}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
        hoverStyle={{ backgroundColor: selected() ? p.paper : p.ashHover }}
        activeStyle={{ backgroundColor: selected() ? p.paper : p.ashActive }}
        style={{
          position: "relative",
          flexDirection: "row",
          alignItems: "center",
          borderRadius: 9,
          borderCurve: "continuous",
          borderWidth: 1,
          borderColor: selected() ? p.hairline : "transparent",
          backgroundColor: selected() ? p.paper : "transparent",
          overflow: "hidden",
          paddingRight: SPACE.xs,
          ...EASE_OUT,
        }}
      >
        <View
          role="button"
          focusable
          accessible
          dragValue={{ kind: "sidebar-project", id: projectId }}
          accessibilityLabel={tr('项目 %{name}', { name: project().name })}
          accessibilityState={{ expanded: expanded() }}
          tooltip={tip(p, tr("点击切换项目；使用箭头展开会话列表（%{count} 个）%{local} · 拖动排序", {
            count: project().sessionCount, local: project().origin === "local" ? tr(" · 本地目录") : "",
          }))}
          onPress={() => wb.selectProject(projectId)}
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingLeft: SPACE.xs,
            paddingRight: SPACE.xs,
            paddingVertical: SPACE.sm,
          }}
        >
          <Icon
            icon={expanded() ? FolderOpen : Folder}
            size={14}
            style={{ color: activeProject() || expanded() ? p.inkStrong : missing() ? p.warning : p.graphite, flexShrink: 0 }}
          />
          <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
              <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                <Text
                  style={{
                    flexShrink: 1,
                    minWidth: 0,
                    fontSize: 13,
                    lineHeight: 18,
                    fontWeight: activeProject() || expanded() ? 600 : 500,
                    letterSpacing: -0.1,
                    color: activeProject() || expanded() ? p.inkStrong : p.charcoal,
                    fontFamily: FONT_SANS,
                    numberOfLines: 1,
                  }}
                >
                  {project().name}
                </Text>
                <If when={liveCount() > 0}>
                  <Dot testID={`project-live-dot-${projectId}`} color={p.statusRunning} size={6} pulse />
                </If>
              </View>
              <If when={project().origin === "local"}>
                <View
                  style={{
                    paddingHorizontal: SPACE.xs,
                    borderRadius: 4,
                    borderCurve: "continuous",
                    backgroundColor: p.ash,
                    flexShrink: 0,
                  }}
                >
                  <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 500, color: p.graphite, fontFamily: FONT_SANS }}>
                    {tr('本地')}
                  </Text>
                </View>
              </If>
              <If when={missing()}>
                <Icon icon={CircleAlert} size={11} style={{ color: p.warning, flexShrink: 0 }} />
              </If>
              <If when={project().pinned}>
                <Icon icon={Pin} size={10} style={{ color: p.warning, flexShrink: 0 }} />
              </If>
            </View>
            <Text style={{ fontSize: TYPE.micro, lineHeight: 14, color: p.graphite, fontFamily: FONT_SANS, fontVariant: ["tabular-nums"], numberOfLines: 1 }}>
              {missing() ? tr("目录不存在") : `${tailPath(project().path, 22)} · ${project().sessionCount}`}
            </Text>
          </View>
        </View>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel={tr(expanded() ? "收起项目会话" : "展开项目会话") + ` ${project().name}`}
          accessibilityState={{ expanded: expanded() }}
          tooltip={tip(p, tr(expanded() ? "收起项目会话列表" : "展开项目会话列表"))}
          onPress={() => wb.toggleProjectExpanded(projectId)}
          style={{ width: 22, height: 22, alignItems: "center", justifyContent: "center", borderRadius: 5, flexShrink: 0 }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon
            icon={expanded() ? ChevronDown : ChevronRight}
            size={12}
            style={{ color: p.mist, flexShrink: 0 }}
          />
        </View>
        <IconButton
          p={p}
          icon={Plus}
          size={22}
          iconSize={12}
          tooltip={tr('在 %{name} 新建会话', { name: project().name })}
          accessibilityLabel={tr('在 %{name} 新建会话', { name: project().name })}
          onPress={() => void wb.startNewSessionFor(projectId)}
        />
        <IconButton
          p={p}
          icon={Ellipsis}
          size={22}
          iconSize={12}
          tooltip={tr("项目设置（重命名 / 固定 / 移除）")}
          accessibilityLabel={tr('项目设置 %{name}', { name: project().name })}
          onPress={() => wb.openProjectDialog(project())}
        />
        <If when={drop.indicator() !== null}>
          {() => (
            <View
              testID={`project-insert-${drop.indicator()}`}
              style={{
                position: "absolute", left: 6, right: 6, height: 2, borderRadius: 1, backgroundColor: p.brand,
                top: drop.indicator() === "before" ? 0 : undefined,
                bottom: drop.indicator() === "after" ? 0 : undefined,
              }}
            />
          )}
        </If>
      </View>

      <If when={expanded()}>
        {() => (
          <View
            style={{
              marginLeft: SPACE.xl,
              paddingLeft: SPACE.xs,
              borderLeftWidth: 1,
              borderLeftColor: p.hairline,
            }}
          >
            <If when={loadingSessions() && projectList().length === 0}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, paddingHorizontal: SPACE.sm, paddingVertical: SPACE.sm }}>
                <Spinner p={p} size={11} />
                <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.graphite, fontFamily: FONT_SANS }}>
                  {tr('正在加载会话…')}
                </Text>
              </View>
            </If>
            <If when={!loadingSessions() && projectList().length === 0}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs }}>
                <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.graphite, fontFamily: FONT_SANS }}>
                  {tr('暂无会话')}
                </Text>
                <View
                  role="button"
                  accessible
                  accessibilityLabel={tr('新建会话 %{name}', { name: project().name })}
                  onPress={() => void wb.startNewSessionFor(projectId)}
                  hoverStyle={{ backgroundColor: p.ashHover }}
                  style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: 5 }}
                >
                  <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 500, color: p.graphite, fontFamily: FONT_SANS }}>
                    {tr('+ 新建')}
                  </Text>
                </View>
              </View>
            </If>
            <Each of={buildSessionTree(projectList())} key={(node) => `${sessionRowKey(node.session)}:${node.children.length}`}>
              {(getNode) => (
                <SessionTreeBranch
                  wb={wb}
                  p={p}
                  node={getNode()}
                  now={props.now}
                  compact
                  expandedSubagentIds={props.expandedSubagentIds}
                  onPressSession={(ses) => wb.openSession(ses)}
                />
              )}
            </Each>
            <If when={wb.projectSessionsHasMore(projectId) || wb.projectSessionsCanCollapse(projectId)}>
              {() => (
                <SessionPaginationFooter
                  p={p}
                  hasMore={wb.projectSessionsHasMore(projectId)}
                  canCollapse={wb.projectSessionsCanCollapse(projectId)}
                  remaining={wb.projectSessionsRemaining(projectId)}
                  loading={!!wb.projectSessionsLoadingMore()[projectId]}
                  loadMoreLabel={tr('加载更多会话 %{name}', { name: project().name })}
                  collapseLabel={tr('收起会话 %{name}', { name: project().name })}
                  compact
                  onLoadMore={() => void wb.loadMoreProjectSessions(projectId)}
                  onCollapse={() => wb.collapseProjectSessions(projectId)}
                />
              )}
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

function ProjectGroupSection(props: {
  wb: Workbench;
  p: Palette;
  groupId: string;
  now: number;
  expandedSubagentIds: Signal<Record<string, boolean>>;
  onEdit: (group: ProjectGroup) => void;
}) {
  const wb = props.wb;
  const p = props.p;
  const group = () => wb.groups().find((item) => item.id === props.groupId) ?? null;
  const list = createProjectList(wb, props.groupId);
  const members = list.items;
  return (
    <View style={{ paddingHorizontal: SPACE.md }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
          borderRadius: RADIUS.control,
          paddingHorizontal: SPACE.xs,
          paddingVertical: SPACE.xs,
          backgroundColor: p.ash,
        }}
      >
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel={tr(group()?.collapsed ? '展开分组 %{name}' : '折叠分组 %{name}', { name: group()?.name ?? '' })}
          onPress={() => {
            const current = group();
            if (current) void wb.toggleGroupCollapsed(current.id, !current.collapsed);
          }}
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingVertical: SPACE.xs,
            paddingRight: SPACE.xs,
          }}
        >
          <Icon
            icon={group()?.collapsed ? ChevronRight : ChevronDown}
            size={12.5}
            style={{ color: p.mist, flexShrink: 0 }}
          />
          <Text
            style={{
              flex: 1,
              fontSize: 12,
              lineHeight: 16,
              fontWeight: 600,
              color: p.slate,
              fontFamily: FONT_SANS,
              numberOfLines: 1,
            }}
          >
            {group()?.name ?? tr("分组")}
          </Text>
          <Text style={{ fontSize: TYPE.micro, lineHeight: 15, color: p.graphite, fontFamily: FONT_SANS, fontVariant: ["tabular-nums"] }}>
            {members().length}
          </Text>
        </View>
        <IconButton
          p={p}
          icon={Settings}
          size={24}
          iconSize={12}
          tooltip={tr("编辑分组")}
          accessibilityLabel={tr('编辑分组 %{name}', { name: group()?.name ?? '' })}
          onPress={() => {
            const current = group();
            if (current) props.onEdit(current);
          }}
        />
      </View>
      <If when={!group()?.collapsed}>
        <View style={{ paddingTop: SPACE.xs, paddingLeft: SPACE.sm, gap: GAP.related }}>
          <If when={members().length === 0}>
            <EmptyHint p={p} text="分组里还没有目录，点右上角设置加入项目。" />
          </If>
          <ProjectRows wb={wb} p={p} list={list} now={props.now} expandedSubagentIds={props.expandedSubagentIds} />
        </View>
      </If>
    </View>
  );
}

function ProjectsContent(props: {
  wb: Workbench;
  p: Palette;
  now: number;
  expandedSubagentIds: Signal<Record<string, boolean>>;
  onAdd: () => void;
  onCreateGroup: () => void;
  onEditGroup: (group: ProjectGroup) => void;
}) {
  const wb = props.wb;
  const p = props.p;
  const groups = () => wb.groups().slice().sort((a, b) => a.sortOrder - b.sortOrder);
  const list = createProjectList(wb);
  const ungrouped = list.items;

  return (
    <View style={{ paddingBottom: SPACE.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.md }}>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel={tr("添加目录")}
          tooltip={tip(p, tr("添加本地目录作为项目"))}
          onPress={props.onAdd}
          hoverStyle={{ backgroundColor: p.ashHover }}
          focusVisibleStyle={{ borderColor: p.ink }}
          activeStyle={{ backgroundColor: p.ashActive }}
          style={{
            flex: 1,
            height: CONTROL.md,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            borderWidth: 1,
            borderColor: "transparent",
            backgroundColor: "transparent",
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: GAP.tight,
            ...EASE_OUT,
          }}
        >
          <Icon icon={FolderPlus} size={13} style={{ color: p.graphite }} />
          <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: 500, color: p.slate, fontFamily: FONT_SANS }}>
            {tr('添加目录')}
          </Text>
        </View>
        <View
          role="button"
          focusable
          accessible
          accessibilityLabel={tr("新建分组")}
          tooltip={tip(p, tr("把多个项目目录归到一个分组"))}
          onPress={props.onCreateGroup}
          hoverStyle={{ backgroundColor: p.ashHover }}
          focusVisibleStyle={{ borderColor: p.ink }}
          activeStyle={{ backgroundColor: p.ashActive }}
          style={{
            flex: 1,
            height: CONTROL.md,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            borderWidth: 1,
            borderColor: "transparent",
            backgroundColor: "transparent",
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: GAP.tight,
            ...EASE_OUT,
          }}
        >
          <Icon icon={Plus} size={13} style={{ color: p.graphite }} />
          <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: 500, color: p.slate, fontFamily: FONT_SANS }}>
            {tr('新建分组')}
          </Text>
        </View>
      </View>

      <If when={groups().length > 0}>
        <SectionLabel p={p} label={tr("项目分组")} count={groups().length} />
        <View style={{ gap: GAP.group }}>
          <Each of={groups()} key={(group) => group.id}>
            {(getGroup) => (
              <ProjectGroupSection
                wb={wb}
                p={p}
                groupId={getGroup().id}
                now={props.now}
                expandedSubagentIds={props.expandedSubagentIds}
                onEdit={props.onEditGroup}
              />
            )}
          </Each>
        </View>
      </If>

      <SectionLabel
        p={p}
        label={groups().length > 0 ? "其他项目" : "项目目录"}
        count={ungrouped().length}
      />
      <If when={ungrouped().length === 0 && groups().length === 0}>
        <EmptyHint p={p} text="还没有项目。点「添加目录」把本地文件夹加入工作区。" />
      </If>
      <If when={ungrouped().length === 0 && groups().length > 0}>
        <EmptyHint p={p} text="所有项目目录都已在分组中。" />
      </If>
      <View style={{ paddingHorizontal: SPACE.md, gap: GAP.related }}>
        <ProjectRows wb={wb} p={p} list={list} now={props.now} expandedSubagentIds={props.expandedSubagentIds} />
      </View>

      <ArchivedSection wb={wb} p={p} now={props.now} expandedSubagentIds={props.expandedSubagentIds} />
    </View>
  );
}

function SearchContent(props: { wb: Workbench; p: Palette; now: number }) {
  const wb = props.wb;
  const p = props.p;
  const index = () => wb.indexState();
  return (
    <View style={{ paddingBottom: SPACE.sm }}>
      <Text style={{ paddingHorizontal: SPACE.lg, paddingTop: SPACE.sm, fontSize: TYPE.caption, lineHeight: 18, fontWeight: 600, color: p.charcoal }}>
        {tr('跨项目搜索标题与已索引的会话内容')}
      </Text>
      <If when={index().indexing || (!index().ready && index().total === 0)}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            marginHorizontal: SPACE.md,
            marginTop: SPACE.xs,
            marginBottom: SPACE.xs,
            paddingHorizontal: SPACE.sm,
            paddingVertical: SPACE.xs,
            borderRadius: RADIUS.control,
            backgroundColor: p.accentSoft,
          }}
        >
          <Spinner p={p} size={12} />
          <Text style={{ flex: 1, fontSize: TYPE.micro, lineHeight: 16, color: p.graphite, fontFamily: FONT_SANS }}>
            {index().total > 0
              ? tr('内容索引构建中 %{indexed}/%{total}，其余会话可能暂未可搜', { indexed: index().indexed, total: index().total })
              : tr("正在准备后台内容索引…")}
          </Text>
        </View>
      </If>
      <If when={!index().indexing && index().ready && index().total > 0}>
        <View style={{ paddingLeft: SPACE.lg, paddingRight: SPACE.sm, flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
          <Icon icon={Search} size={11} style={{ color: p.graphite }} />
          <Text style={{ flex: 1, fontSize: TYPE.micro, lineHeight: 16, color: p.graphite, fontFamily: FONT_SANS }}>
            {tr('已索引 %{count} 个会话文件的内容', { count: index().total })}
          </Text>
          <View
            role="button"
            focusable
            accessible
            accessibilityLabel={tr("重建内容索引")}
            tooltip={tip(p, tr("重建内容索引"))}
            onPress={() => wb.rebuildIndex()}
            focusVisibleStyle={{ borderColor: p.ink }}
            hoverStyle={{ backgroundColor: p.ashHover }}
            style={{ width: CONTROL.sm, height: CONTROL.sm, borderRadius: RADIUS.control, borderWidth: 1, borderColor: "transparent", alignItems: "center", justifyContent: "center" }}
          >
            <Icon icon={RefreshCw} size={13} style={{ color: p.graphite }} />
          </View>
        </View>
      </If>
      <If when={wb.searchStatus() === "loading"}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm }}>
          <Spinner p={p} size={12} />
          <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.graphite, fontFamily: FONT_SANS }}>{tr('搜索中…')}</Text>
        </View>
      </If>
      <If when={wb.searchStatus() === "error"}>
        <EmptyHint p={p} text="搜索失败，请稍后重试。" />
      </If>
      <If when={wb.searchStatus() === "ready" && wb.searchResults().length === 0}>
        <EmptyHint
          p={p}
          text={
            index().indexing
              ? "已索引的部分里没有匹配；内容索引仍在后台建立，稍后会继续补充。"
              : "没有找到匹配标题或内容的会话。"
          }
        />
      </If>
      <View style={{ paddingHorizontal: SPACE.sm }}>
        <List each={wb.searchResults()} viewport="parent" estimatedItemSize={96} keyExtractor={(session) => session.id}>
          {(session) => <SearchResultRow wb={wb} p={p} session={session} now={props.now} />}
        </List>
      </View>
      <If when={wb.searchResults().length > 0}>
        <View style={{ paddingHorizontal: SPACE.lg, paddingTop: SPACE.sm }}>
          <Text style={{ fontSize: TYPE.micro, lineHeight: 16, color: p.graphite, fontFamily: FONT_SANS }}>
            {tr('显示 %{count} 条结果 · 点击会话会切换到所属项目', { count: wb.searchResults().length })}
          </Text>
        </View>
      </If>
    </View>
  );
}

function SidebarAction(props: {
  p: Palette;
  icon: typeof Clock;
  label: string;
  accessibilityLabel?: string;
  shortcut?: string;
  onPress: () => void;
}) {
  const p = props.p;
  return (
    <View
      accessible
      focusable
      role="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onPress={props.onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, height: CONTROL.md, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }}
      hoverStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}
    >
      <Icon icon={props.icon} size={15} style={{ color: p.slate }} />
      <Text style={{ flex: 1, fontSize: TYPE.control, fontFamily: FONT_SANS, fontWeight: 500, color: p.charcoal, numberOfLines: 1, textOverflow: "ellipsis" }}>{props.label}</Text>
      {props.shortcut ? <Kbd p={p}>{props.shortcut}</Kbd> : <Icon icon={ChevronRight} size={14} style={{ color: p.graphite }} />}
    </View>
  );
}

export function Sidebar(props: { wb: Workbench; p: Palette; scheme: "light" | "dark" }) {
  const wb = props.wb;
  const p = props.p;
  const scheme = props.scheme;
  const now = Date.now();
  const dialog = signal<"add" | "group" | "schedule" | null>(null);
  const editingGroup = signal<ProjectGroup | null>(null);
  const expandedSubagentIds = signal<Record<string, boolean>>({});
  const searchActive = () => wb.searchQuery().trim().length > 0;
  const openGroupDialog = (group: ProjectGroup | null) => {
    editingGroup.set(group);
    dialog.set("group");
  };
  const closeDialog = () => {
    dialog.set(null);
    editingGroup.set(null);
  };
  const entries = () => pluginActions(wb, "sidebar");
  const hint = (entry: ReturnType<typeof entries>[number]) => {
    const key = wb.plugins.extensions.activeShortcut(entry);
    return key ? shortcutLabel(key) : undefined;
  };
  const icons = { book: BookOpen, star: Star, panel: PanelRight, puzzle: Puzzle };
  const scopeTabs: { key: WorkspaceScope; label: string; icon: any; shortcut: string }[] = [
    { key: "activity", label: "活动", icon: Activity, shortcut: "1" },
    { key: "chat", label: "聊天", icon: MessageSquare, shortcut: "2" },
    { key: "projects", label: "项目", icon: FolderKanban, shortcut: "3" },
  ];

  return (
    <View
      style={{
        width: "100%",
        height: "100%",
        minHeight: 0,
        flexDirection: "column",
        backgroundColor: p.rail,
      }}
    >
      {/* 全局会话搜索：标题、模型或内容索引 */}
      <View style={{ height: LAYOUT.workspaceTabsHeight, justifyContent: "center", paddingHorizontal: SPACE.md }}>
        <View
          testID="sidebar-search"
          style={{
            height: CONTROL.md,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            borderWidth: 1,
            borderColor: searchActive() ? p.hairlineStrong : "transparent",
            backgroundColor: searchActive() ? p.paper : p.ash,
            boxShadow: searchActive() ? p.shadowCard : undefined,
            flexDirection: "row",
            alignItems: "center",
            transitionProperty: "border-color, box-shadow, background-color",
            transitionDuration: 160,
            transitionTimingFunction: "ease-out",
          }}
        >
          <View style={{ width: 30, alignItems: "center", justifyContent: "center" }}>
            <Icon icon={Search} size={13} style={{ color: searchActive() ? p.inkStrong : p.mist }} />
          </View>
          <Input
            value={wb.searchQuery()}
            onChange={({ value }) => wb.setSearchQuery(value)}
            onSubmit={() => {
              if (wb.searchQuery().trim()) void wb.setSearchQuery(wb.searchQuery().trim());
            }}
            placeholder={tr("搜索全部会话（标题或内容）")}
            style={{
              flex: 1,
              height: 30,
              paddingLeft: 0,
              paddingRight: wb.searchQuery().trim() ? SPACE.xs : SPACE.sm,
              paddingTop: 0,
              paddingBottom: 0,
              backgroundColor: "transparent",
              color: p.charcoal,
              fontSize: 12.5,
              lineHeight: 18,
              fontFamily: FONT_SANS,
              placeholderColor: p.slate,
              caretColor: p.ink,
            }}
          />
          <If when={!!wb.searchQuery().trim()}>
            <IconButton
              p={p}
              icon={X}
              size={24}
              iconSize={12}
              tooltip={tr("清空搜索")}
              accessibilityLabel={tr("清空搜索")}
              onPress={() => wb.setSearchQuery("")}
            />
          </If>
        </View>
      </View>

      <View style={{ paddingHorizontal: SPACE.md }}>
        <SidebarAction
          p={p}
          icon={MessageSquarePlus}
          label={tr("新建会话")}
          accessibilityLabel={tr("侧栏新建会话")}
          shortcut="Ctrl N"
          onPress={() => void wb.startNewSession()}
        />
        <SidebarAction p={p} icon={Clock} label={scheduleCopy.title} onPress={() => dialog.set("schedule")} />
      </View>
      <If when={entries().length > 0}>
        {() => <Scroll style={{ height: Math.min(3, entries().length) * CONTROL.md, flexShrink: 0, paddingHorizontal: SPACE.md }}>
          <Each of={entries()} key={item => item.key + ":" + item.title + ":" + item.icon + ":" + hint(item)}>
            {item => <SidebarAction p={p} icon={icons[item().icon]} label={item().title} shortcut={hint(item())}
              accessibilityLabel={item().pluginName + " · " + item().title}
              onPress={() => void runPluginAction(wb, item().key)} />}
          </Each>
        </Scroll>}
      </If>
      {/* 统一工作区切换：活动 / 聊天 / 项目 */}
      <View style={{ paddingHorizontal: SPACE.md, paddingTop: SPACE.sm, paddingBottom: GAP.related }}>
        <ToggleGroup
          axis="horizontal"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            padding: SPACE.xs,
            borderRadius: 9,
            borderCurve: "continuous",
            backgroundColor: p.ash,
          }}
        >
          <Each of={scopeTabs} key={(tab) => tab.key}>
            {(getTab) => (
              <ScopeTab
                p={p}
                label={getTab().label}
                icon={getTab().icon}
                shortcut={getTab().shortcut}
                active={wb.scope() === getTab().key}
                onPress={() => wb.setScope(getTab().key)}
              />
            )}
          </Each>
        </ToggleGroup>
      </View>

      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <If when={searchActive()}>
          {() => <SearchContent wb={wb} p={p} now={now} />}
        </If>
        <If when={!searchActive()}>
          {() => (
            <View>
              <If when={wb.scope() === "activity"}>
                {() => <ActivityContent wb={wb} p={p} now={now} expandedSubagentIds={expandedSubagentIds} />}
              </If>
              <If when={wb.scope() === "chat"}>
                {() => <ChatContent wb={wb} p={p} now={now} expandedSubagentIds={expandedSubagentIds} />}
              </If>
              <If when={wb.scope() === "projects"}>
                {() => (
                  <ProjectsContent
                    wb={wb}
                    p={p}
                    now={now}
                    expandedSubagentIds={expandedSubagentIds}
                    onAdd={() => dialog.set("add")}
                    onCreateGroup={() => openGroupDialog(null)}
                    onEditGroup={(group) => openGroupDialog(group)}
                  />
                )}
              </If>
            </View>
          )}
        </If>
      </Scroll>

      {/* 底部：设备与工作区状态 + 主题 / 设置 / 刷新 */}
      <View
        style={{
          height: 40,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.group,
          paddingLeft: SPACE.md,
          paddingRight: SPACE.sm,
          borderTopWidth: 1,
          borderTopColor: p.hairline,
          backgroundColor: p.rail,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.related }}>
          <View style={{ width: 6, height: 6, borderRadius: 6, backgroundColor: p.success, flexShrink: 0 }} />
          <Text
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 11,
              lineHeight: 15,
              color: p.graphite,
              fontFamily: FONT_SANS,
              fontVariant: ["tabular-nums"],
              numberOfLines: 1,
            }}
          >
            {tr('%{device} · %{count} 个项目', { device: wb.device()?.name ?? tr('本机'), count: wb.projects().filter((project) => project.kind !== 'chat').length })}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
          <IconButton
            p={p}
            icon={RefreshCw}
            size={26}
            iconSize={13}
            tooltip={tr("刷新项目与会话")}
            accessibilityLabel={tr("刷新项目与会话")}
            onPress={() => wb.refresh()}
          />
          <ContextMenu
            trigger={
              <IconButton
                p={p}
                icon={scheme === "dark" ? Sun : Moon}
                size={26}
                iconSize={14}
                tooltip={tr('主题：%{name}（点击切换明暗，右键选择主题）', { name: tr(themeOption(wb.theme()).label) })}
                accessibilityLabel={tr("切换主题")}
                onPress={() => wb.toggleTheme()}
              />
            }
            popupStyle={{
              width: 176,
              padding: SPACE.xs,
              backgroundColor: p.paper,
              borderWidth: 1,
              borderColor: p.hairlineStrong,
              borderRadius: 10,
              boxShadow: p.shadowModal,
            }}
          >
            <Each of={THEME_OPTIONS} key={(opt) => opt.id}>
              {(getOpt) => {
                const opt = getOpt();
                const active = () => wb.theme() === opt.id;
                return (
                  <SessionMenuItem
                    p={p}
                    icon={active() ? Check : PaletteIcon}
                    label={tr(opt.label)}
                    onSelect={() => wb.setTheme(opt.id)}
                  />
                );
              }}
            </Each>
          </ContextMenu>
          <IconButton
            p={p}
            icon={Settings}
            size={26}
            iconSize={14}
            tooltip={tr("设置 (Ctrl+,)")}
            accessibilityLabel={tr("打开设置")}
            onPress={() => {
              wb.paletteOpen.set(false);
              wb.picker.set(null);
              wb.openSettings();
            }}
          />
        </View>
      </View>

      <If when={dialog() === "schedule"}>
        {() => <ScheduleDialog wb={wb} p={p} close={closeDialog} />}
      </If>
      <If when={dialog() === "add"}>
        {() => <AddProjectDialog wb={wb} p={p} onClose={closeDialog} />}
      </If>
      <If when={dialog() === "group"}>
        {() => <GroupDialog wb={wb} p={p} group={editingGroup()} onClose={closeDialog} />}
      </If>
      <If when={!!wb.projectDialog()}>
        {() => <ProjectDialog wb={wb} p={p} />}
      </If>
    </View>
  );
}