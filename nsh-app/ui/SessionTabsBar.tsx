import { computed, signal, Scroll, Text, View } from "nsh";
import { ContextMenu, Menu, MenuItem, MenuSeparator } from "nsh/base";
import { Icon } from "./icon";
import {
  Archive,
  CopyPlus,
  Ellipsis,
  FileDown,
  Folder,
  FolderOpen,
  GitBranch,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "nsh-icon-lucide";
import type { Project, Session } from "./api";
import { acpProvider } from "./BackendPicker";
import { ProviderBadge } from "./ComposerPickers";
import { GoalSessionBadge } from "./GoalPanel";
import type { Palette } from "./theme";
import { GAP, SPACE, EASE_OUT, FONT_MONO, FONT_SANS, TYPE } from "./theme";
import { draftTabProject } from "./sessionTabs";
import type { Workbench } from "./workbench";
import { Dot, Pill, Spinner, tip } from "./widgets";
import { RestartAgentDialog } from "./WorkspaceDialogs";

function AcpTabLogo(props: { wb: Workbench; toolId?: string; provider?: string }) {
  const brand = computed(() => {
    const tool = props.wb.settings()?.acp.tools.find((item) => item.id === props.toolId);
    return acpProvider(props.toolId ?? "", tool?.name || props.provider || "", tool?.presetId);
  });
  return <ProviderBadge provider={brand()} modelId={brand()} size={TYPE.title} />;
}

function DraftTab(props: { wb: Workbench; p: Palette; id: string; projectId: string }) {
  const { wb, p, id, projectId } = props;
  const active = () => wb.view() === "new" && wb.selectedProjectId() === projectId;
  const name = () => wb.projects().find((item) => item.id === projectId)?.name ?? projectId;
  return (
    <View
      style={{
        flexDirection: "row", alignItems: "center", height: 30, maxWidth: 168, flexShrink: 0,
        borderRadius: 7, borderCurve: "continuous", borderWidth: 1,
        borderColor: active() ? p.hairlineStrong : "transparent",
        backgroundColor: active() ? p.paper : "transparent",
        boxShadow: active() ? p.shadowCard : undefined,
        paddingLeft: SPACE.sm, paddingRight: SPACE.xs, gap: GAP.related,
      }}
      hoverStyle={active() ? undefined : { backgroundColor: p.ashHover }}
    >
      <View
        role="button" focusable accessible
        accessibilityLabel={`标签 新会话 ${name()}`}
        onPress={() => wb.activateSessionTab(id)}
        style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 1, height: "100%" }}
      >
        <If when={!!wb.draftToolId(projectId)} else={<Icon icon={Sparkles} size={12.5} style={{ color: p.brand, flexShrink: 0 }} />}>
          {() => <AcpTabLogo wb={wb} toolId={wb.draftToolId(projectId)} />}
        </If>
        <Text style={{
          fontSize: 12.5, lineHeight: 16, fontWeight: active() ? 600 : 500, letterSpacing: -0.1,
          color: active() ? p.inkStrong : p.slate, fontFamily: FONT_SANS, numberOfLines: 1, flexShrink: 1,
        }}>
          {active() ? wb.newSessionTitle() : `${name()} / 新会话`}
        </Text>
      </View>
      <View
        role="button" focusable accessible accessibilityLabel="关闭新会话标签"
        tooltip={tip(p, "关闭标签 (Ctrl+W)")}
        onPress={() => wb.closeSessionTab(id)}
        style={{ width: 18, height: 18, borderRadius: 4, alignItems: "center", justifyContent: "center", flexShrink: 0, opacity: 0.72, ...EASE_OUT }}
        hoverStyle={{ backgroundColor: p.ashActive, opacity: 1 }}
        activeStyle={{ backgroundColor: p.ashActive, opacity: 1 }}
      >
        <Icon icon={X} size={11} style={{ color: p.graphite }} />
      </View>
    </View>
  );
}

type TabStripItem =
  | { key: string; kind: "divider" }
  | { key: string; kind: "tab"; sessionId: string };

type DragIndicator = { targetId: string; position: "before" | "after" } | null;

function parseTabDrag(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { kind?: unknown; sessionId?: unknown };
  return record.kind === "session-tab" && typeof record.sessionId === "string" ? record.sessionId : null;
}

function TabMenuItem(props: {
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
        minHeight: 28,
        borderRadius: 6,
        paddingHorizontal: SPACE.sm,
        paddingVertical: SPACE.xs,
        justifyContent: "center",
        opacity: props.disabled ? 0.5 : 1,
        ...EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: props.disabled ? "transparent" : props.danger ? p.dangerBg : p.ashHover }}
      activeStyle={{ backgroundColor: props.disabled ? "transparent" : p.ashActive }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        <Icon icon={props.icon} size={13} style={{ color: fg, flexShrink: 0 }} />
        <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 16, fontWeight: 500, color: fg, fontFamily: FONT_SANS, numberOfLines: 1 }}>
          {props.label}
        </Text>
      </View>
    </MenuItem>
  );
}

function SessionMenuItems(props: { wb: Workbench; p: Palette; session: () => Session }) {
  const { wb, p, session } = props;
  const canCopy = () => {
    const ses = session();
    return ses.backend === "pi" && ses.source === "pi" && ses.provider !== "imported" && !!ses.filePath &&
      wb.projects().some((project) => project.id === ses.projectId && project.exists !== false);
  };
  const busy = (kind: "copy" | "export") => {
    const action = wb.sessionAction();
    return action?.sessionId === session().id && action.kind === kind;
  };
  return (
    <>
      <TabMenuItem p={p} icon={Pencil} label="重命名会话" onSelect={() => wb.openSessionDialog("rename", session())} />
      <TabMenuItem
        p={p}
        icon={CopyPlus}
        label={busy("copy") ? "正在复制会话…" : "复制会话"}
        disabled={!canCopy() || !!wb.sessionAction()}
        onSelect={() => void wb.copySession(session())}
      />
      <TabMenuItem
        p={p}
        icon={FileDown}
        label={busy("export") ? "正在导出…" : "导出 HTML"}
        disabled={!(session().filePath || session().archivePath) || !!wb.sessionAction()}
        onSelect={() => void wb.exportSession(session())}
      />
      <MenuSeparator style={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }} />
      <TabMenuItem p={p} icon={Archive} label="归档会话" onSelect={() => void wb.archiveSession(session(), true)} />
      <TabMenuItem p={p} icon={Trash2} label="删除会话" danger onSelect={() => wb.openSessionDialog("delete", session())} />
    </>
  );
}

function SessionActions(props: { wb: Workbench; p: Palette; session: () => Session; readOnly: () => boolean }) {
  const { wb, p, session } = props;
  const confirmId = signal<string | null>(null);
  const canRestart = () => !props.readOnly() && wb.canRestartAgent(session());
  const blocked = () => wb.chat.restarting() || wb.chat.stopping() || wb.chat.compacting() || wb.chat.preparing();
  const restart = (confirmed = false) => {
    if (!canRestart() || blocked() || (confirmed && confirmId() !== session().id)) return;
    if (!confirmed && wb.activeViewIndicator() === "running") {
      confirmId.set(session().id);
      return;
    }
    confirmId.set(null);
    void wb.restartAgent(session());
  };
  const button = (icon: typeof Search, label: string, onPress?: () => void) => (
    <View
      role="button" focusable accessible accessibilityLabel={label}
      tooltip={tip(p, label)}
      onPress={onPress}
      style={{ width: 26, height: 26, borderRadius: 6, alignItems: "center", justifyContent: "center", ...EASE_OUT }}
      hoverStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}
    >
      <If
        when={!onPress && (wb.chat.restarting() || wb.sessionAction()?.sessionId === session().id)}
        else={<Icon icon={icon} size={14} style={{ color: p.graphite }} />}
      >
        {() => <Spinner p={p} color={p.graphite} size={12} />}
      </If>
    </View>
  );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>
      {button(Search, "在会话中查找", () => wb.chatSearchOpen.set(!wb.chatSearchOpen()))}
      <Menu
        placement="bottom"
        align="end"
        trigger={button(Ellipsis, "更多会话操作")}
        popupStyle={{
          width: 180, padding: SPACE.xs, backgroundColor: p.paper, borderWidth: 1,
          borderColor: p.hairlineStrong, borderRadius: 10, boxShadow: p.shadowModal,
        }}
      >
        <If when={canRestart()}>
          {() => (
            <>
              <TabMenuItem
                p={p}
                icon={RefreshCw}
                label={wb.chat.restarting() ? "正在重启…" : "重启 Agent"}
                disabled={blocked()}
                onSelect={() => restart()}
              />
              <MenuSeparator style={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }} />
            </>
          )}
        </If>
        <SessionMenuItems wb={wb} p={p} session={session} />
      </Menu>
      <If when={confirmId() === session().id}>
        {() => <RestartAgentDialog p={p} onClose={() => confirmId.set(null)} onConfirm={() => restart(true)} />}
      </If>
    </View>
  );
}

function SessionTabPill(props: {
  wb: Workbench;
  p: Palette;
  sessionId: string;
  dragIndicator: () => DragIndicator;
  setDragIndicator: (next: DragIndicator) => void;
}) {
  const wb = props.wb;
  const p = props.p;
  const sessionId = props.sessionId;

  const session = () => wb.sessionById(sessionId);
  const active = () => wb.view() === "session" && wb.selectedSessionId() === sessionId;
  const pinned = () => wb.pinnedSessionTabIds().includes(sessionId);
  const hasDraft = () => wb.hasSessionDraft(sessionId);
  const statusIndicator = () => wb.sessionIndicator(sessionId);
  const dotColor = () =>
    statusIndicator() === "running"
      ? p.statusRunning
      : statusIndicator() === "completed"
        ? p.info
        : statusIndicator() === "failed"
          ? p.danger
          : null;
  const streaming = () => statusIndicator() === "running";
  const goal = () => wb.goalForSession(sessionId);
  const owner = () => {
    const pid = session()?.projectId;
    return pid ? wb.projects().find((item) => item.id === pid) ?? null : null;
  };
  const title = () => session()?.title || "未命名会话";
  const nonPiBackend = () => {
    const b = session()?.backend;
    return b && b !== "pi" ? b : "";
  };
  const tooltipText = () => {
    const parts = [title()];
    const projectName = owner()?.name;
    if (projectName) parts.push(projectName);
    if (pinned()) parts.push("已固定");
    if (hasDraft()) parts.push("有未发送草稿");
    return parts.join(" · ");
  };
  const indicator = () => {
    const cur = props.dragIndicator();
    return cur && cur.targetId === sessionId ? cur.position : null;
  };

  const pill = (
    <View
      dragValue={{ kind: "session-tab", sessionId }}
      canDrop={(value) => {
        const sourceId = parseTabDrag(value);
        return !!sourceId && sourceId !== sessionId;
      }}
      onDragOver={({ value, x, width }) => {
        const sourceId = parseTabDrag(value);
        if (!sourceId || sourceId === sessionId) return;
        const pos = width > 0 && x >= width / 2 ? "after" : "before";
        const cur = props.dragIndicator();
        if (!cur || cur.targetId !== sessionId || cur.position !== pos) {
          props.setDragIndicator({ targetId: sessionId, position: pos });
        }
      }}
      onDragLeave={() => {
        if (props.dragIndicator()?.targetId === sessionId) {
          props.setDragIndicator(null);
        }
      }}
      onDrop={({ value, x, width }) => {
        props.setDragIndicator(null);
        const sourceId = parseTabDrag(value);
        if (!sourceId || sourceId === sessionId) return;
        const pos = width > 0 && x >= width / 2 ? "after" : "before";
        wb.reorderSessionTab(sourceId, sessionId, pos);
      }}
      onAuxClick={(event) => {
        if (event.button === "middle" && !pinned()) {
          wb.closeSessionTab(sessionId);
        }
      }}
      style={{
        position: "relative",
        flexDirection: "row",
        alignItems: "center",
        height: 30,
        maxWidth: pinned() ? 140 : 196,
        flexShrink: 0,
        borderRadius: 7,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: active() ? p.hairlineStrong : "transparent",
        backgroundColor: active() ? p.paper : "transparent",
        boxShadow: active() ? p.shadowCard : undefined,
        paddingRight: pinned() ? 0 : SPACE.xs,
        ...EASE_OUT,
      }}
      hoverStyle={active() ? undefined : { backgroundColor: p.ashHover }}
    >
      <If when={indicator() !== null}>
        {() => (
          <View
            style={{
              position: "absolute",
              top: 4,
              bottom: 4,
              width: 2,
              borderRadius: 999,
              backgroundColor: p.brand,
              left: indicator() === "before" ? -2 : undefined,
              right: indicator() === "after" ? -2 : undefined,
            }}
          />
        )}
      </If>

      <View
        role="button"
        focusable
        accessible
        accessibilityLabel={`标签 ${title()}`}
        tooltip={tip(p, tooltipText())}
        onPress={() => wb.activateSessionTab(sessionId)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.tight,
          height: "100%",
          minWidth: 0,
          flexShrink: 1,
          paddingLeft: SPACE.sm,
          paddingRight: pinned() ? SPACE.sm : SPACE.xs,
        }}
      >
        <If when={dotColor() !== null}>
          {() => <Dot color={dotColor()!} size={6} pulse={streaming()} />}
        </If>
        <If when={goal() !== null}>
          {() => <GoalSessionBadge goal={goal()!} p={p} compact />}
        </If>
        <If when={pinned()}>
          {() => <Icon icon={Pin} size={10.5} style={{ color: p.warning, flexShrink: 0 }} />}
        </If>
        <If when={nonPiBackend() === "acp"}>
          {() => <AcpTabLogo wb={wb} toolId={session()?.acpToolId} provider={session()?.provider} />}
        </If>
        <If when={!!nonPiBackend() && nonPiBackend() !== "acp"}>
          {() => (
            <View
              style={{
                paddingHorizontal: SPACE.xs,
                borderRadius: 3,
                backgroundColor: p.ash,
                flexShrink: 0,
              }}
            >
              <Text style={{ fontSize: 9.5, lineHeight: 12, fontWeight: 500, color: p.graphite, fontFamily: FONT_MONO }}>
                {nonPiBackend()}
              </Text>
            </View>
          )}
        </If>
        <Text
          style={{
            fontSize: 12.5,
            lineHeight: 16,
            fontWeight: active() ? 600 : 500,
            letterSpacing: -0.1,
            color: active() ? p.inkStrong : p.slate,
            fontFamily: FONT_SANS,
            numberOfLines: 1,
            flexShrink: 1,
          }}
        >
          {title()}
        </Text>
      </View>

      <If when={!pinned()}>
        {() => (
          <View
            role="button"
            focusable
            accessible
            accessibilityLabel={`关闭标签 ${title()}`}
            tooltip={tip(p, "关闭标签 (Ctrl+W)")}
            onPress={() => wb.closeSessionTab(sessionId)}
            style={{
              width: 18,
              height: 18,
              borderRadius: 4,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              opacity: active() ? 0.72 : 0.45,
              ...EASE_OUT,
            }}
            hoverStyle={{ backgroundColor: p.ashActive, opacity: 1 }}
            activeStyle={{ backgroundColor: p.ashActive, opacity: 1 }}
          >
            <Icon icon={X} size={11} style={{ color: p.graphite }} />
          </View>
        )}
      </If>
    </View>
  );

  return (
    <ContextMenu
      trigger={pill}
      popupStyle={{
        width: 204,
        padding: SPACE.xs,
        backgroundColor: p.paper,
        borderWidth: 1,
        borderColor: p.hairlineStrong,
        borderRadius: 10,
        boxShadow: p.shadowModal,
      }}
    >
      <TabMenuItem
        p={p}
        icon={pinned() ? PinOff : Pin}
        label={pinned() ? "取消固定标签" : "固定标签"}
        onSelect={() => wb.togglePinSessionTab(sessionId)}
      />
      <If when={!pinned()}>
        {() => (
          <TabMenuItem
            p={p}
            icon={X}
            label="关闭标签"
            onSelect={() => wb.closeSessionTab(sessionId)}
          />
        )}
      </If>
      <TabMenuItem
        p={p}
        icon={X}
        label="关闭其他标签"
        danger
        disabled={wb.sessionTabIds().length <= 1}
        onSelect={() => wb.closeOtherSessionTabs(sessionId)}
      />
      <TabMenuItem
        p={p}
        icon={X}
        label="关闭全部标签"
        danger
        onSelect={() => wb.closeAllSessionTabs()}
      />
      <If when={!!session()}>
        {() => (
          <>
            <MenuSeparator style={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }} />
            <SessionMenuItems wb={wb} p={p} session={() => session()!} />
          </>
        )}
      </If>
    </ContextMenu>
  );
}

function NewTabButton(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;

  const targets = computed<Project[]>(() => {
    const all = wb.projects().filter((item) => item.exists !== false || item.kind === "chat");
    const chat = all.filter((item) => item.kind === "chat");
    const rest = all.filter((item) => item.kind !== "chat");
    return [...chat, ...rest];
  });

  const currentTarget = () => {
    const id = wb.selectedProjectId();
    return targets().find((item) => item.id === id) ?? targets()[0] ?? null;
  };

  const buttonView = (onDirectPress?: () => void) => (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel="新建标签页"
      tooltip={tip(p, "新建会话标签 (Ctrl+N)")}
      onPress={onDirectPress}
      style={{
        width: 26,
        height: 26,
        borderRadius: 6,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        opacity: targets().length === 0 ? 0.35 : 1,
        ...EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: targets().length === 0 ? "transparent" : p.ashHover }}
      activeStyle={{ backgroundColor: targets().length === 0 ? "transparent" : p.ashActive }}
    >
      <Icon icon={Plus} size={14} style={{ color: p.graphite }} />
    </View>
  );

  return (
    <If
      when={targets().length > 1}
      else={buttonView(() => {
        const target = currentTarget();
        if (target) void wb.startNewSessionFor(target.id);
      })}
    >
      {() => (
        <Menu
          trigger={buttonView()}
          popupStyle={{
            width: 224,
            padding: SPACE.xs,
            backgroundColor: p.paper,
            borderWidth: 1,
            borderColor: p.hairlineStrong,
            borderRadius: 10,
            boxShadow: p.shadowModal,
          }}
        >
          <If when={!!currentTarget()}>
            {() => {
              const current = currentTarget() as Project;
              return (
                <>
                  <TabMenuItem
                    p={p}
                    icon={Sparkles}
                    label={`在「${current.name}」新建会话`}
                    onSelect={() => void wb.startNewSessionFor(current.id)}
                  />
                  <MenuSeparator style={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }} />
                </>
              );
            }}
          </If>
          <Each of={targets()} key={(project) => project.id}>
            {(getProject) => {
              const proj = getProject();
              return (
                <TabMenuItem
                  p={p}
                  icon={proj.kind === "chat" ? MessageSquare : Folder}
                  label={proj.name}
                  onSelect={() => void wb.startNewSessionFor(proj.id)}
                />
              );
            }}
          </Each>
        </Menu>
      )}
    </If>
  );
}

export function SessionTabsBar(props: {
  wb: Workbench;
  p: Palette;
  readOnly: () => boolean;
  headerActive: () => boolean;
  headerError: () => boolean;
}) {
  const wb = props.wb;
  const p = props.p;
  const dragIndicator = signal<DragIndicator>(null);

  const view = wb.view;
  const session = wb.selectedSession;
  const gitStatus = wb.git.status;
  const streaming = wb.chat.streaming;
  const preparing = wb.chat.preparing;

  const sessionOwner = () => {
    const ses = session();
    if (!ses) return null;
    return wb.projects().find((item) => item.id === ses.projectId) ?? null;
  };
  const project = () => (view() === "session" ? sessionOwner() ?? wb.selectedProject() : wb.selectedProject());

  const stripItems = computed<TabStripItem[]>(() => {
    const entries = wb.sessionTabEntries();
    const items: TabStripItem[] = [];
    let prevGroup: string | null = null;
    let sepIdx = 0;
    for (const entry of entries) {
      const curGroup = entry.kind === "project" ? `project:${entry.projectId}` : null;
      if (items.length > 0 && (prevGroup !== null || curGroup !== null)) {
        items.push({ key: `sep:${sepIdx++}`, kind: "divider" });
      }
      if (entry.kind === "project") {
        for (const sessionId of entry.sessionIds) {
          items.push({ key: `tab:${sessionId}`, kind: "tab", sessionId });
        }
      } else {
        items.push({ key: `tab:${entry.sessionId}`, kind: "tab", sessionId: entry.sessionId });
      }
      prevGroup = curGroup;
    }
    return items;
  });

  return (
    <View
      style={{
        height: 48,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        borderBottomWidth: 1,
        borderBottomColor: p.hairline,
        backgroundColor: p.canvasRaised,
      }}
    >
      {/* 多标签滚动区：固定 Tab 前置 + 普通 Tab 按项目聚拢 + 分组分隔线 + 新建按钮 */}
      <View style={{ flex: 1, minWidth: 0, height: "100%" }}>
        <Scroll
          horizontal
          scrollbar={false}
          fadingEdgeLength={20}
          style={{ flex: 1, width: "100%", height: "100%" }}
          contentStyle={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.related,
            height: 48,
            paddingLeft: SPACE.sm,
            paddingRight: SPACE.sm,
          }}
        >
          <If when={view() === "home"}>
            {() => (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.tight,
                  height: 30,
                  paddingHorizontal: SPACE.sm,
                  borderRadius: 7,
                  borderCurve: "continuous",
                  borderWidth: 1,
                  borderColor: p.hairlineStrong,
                  backgroundColor: p.paper,
                  boxShadow: p.shadowCard,
                  flexShrink: 0,
                }}
              >
                <Icon icon={FolderOpen} size={13} style={{ color: p.graphite, flexShrink: 0 }} />
                <Text
                  style={{
                    fontSize: 12.5,
                    lineHeight: 16,
                    fontWeight: 600,
                    letterSpacing: -0.1,
                    color: p.inkStrong,
                    fontFamily: FONT_SANS,
                    numberOfLines: 1,
                  }}
                >
                  {project() ? "项目总览" : "PiDeck"}
                </Text>
              </View>
            )}
          </If>

          <If when={view() === "home" && stripItems().length > 0}>
            {() => (
              <View
                style={{
                  width: 1,
                  height: 18,
                  backgroundColor: p.hairlineStrong,
                  marginHorizontal: SPACE.xs,
                  flexShrink: 0,
                }}
              />
            )}
          </If>

          <Each of={stripItems()} key={(item) => item.key}>
            {(getItem) => {
              const item = getItem();
              if (item.kind === "tab") {
                const projectId = draftTabProject(item.sessionId);
                if (projectId) return <DraftTab wb={wb} p={p} id={item.sessionId} projectId={projectId} />;
              }
              return item.kind === "divider" ? (
                <View
                  style={{
                    width: 1,
                    height: 18,
                    backgroundColor: p.hairlineStrong,
                    marginHorizontal: SPACE.xs,
                    flexShrink: 0,
                  }}
                />
              ) : (
                <SessionTabPill
                  wb={wb}
                  p={p}
                  sessionId={item.sessionId}
                  dragIndicator={dragIndicator}
                  setDragIndicator={(next) => dragIndicator.set(next)}
                />
              );
            }}
          </Each>

          <NewTabButton wb={wb} p={p} />
        </Scroll>
      </View>

      {/* 右侧紧凑状态与当前会话操作区 */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
          paddingLeft: SPACE.sm,
          paddingRight: SPACE.md,
          borderLeftWidth: 1,
          borderLeftColor: p.hairline,
          flexShrink: 0,
        }}
      >
        <If when={view() === "session" && !!gitStatus()?.isRepo}>
          {() => (
            <View
              role="button"
              accessible
              accessibilityLabel="查看 Git 改动"
              tooltip={tip(p, "打开 Git 面板")}
              onPress={() => {
                if (!wb.drawerOpen()) wb.toggleDrawer();
                wb.setDrawerTab("git");
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.tight,
                paddingHorizontal: SPACE.sm,
                paddingVertical: SPACE.xs,
                borderRadius: 6,
                borderCurve: "continuous",
                backgroundColor: p.ash,
                maxWidth: 132,
                flexShrink: 0,
                ...EASE_OUT,
              }}
              hoverStyle={{ backgroundColor: p.ashHover }}
              activeStyle={{ backgroundColor: p.ashActive }}
            >
              <Icon icon={GitBranch} size={11.5} style={{ color: p.graphite, flexShrink: 0 }} />
              <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.slate, fontFamily: FONT_SANS, numberOfLines: 1 }}>
                {gitStatus()?.branch || "HEAD"}
              </Text>
              <If when={!gitStatus()?.clean}>
                <Pill p={p} tone="warning">
                  {gitStatus()?.files.length ?? 0}
                </Pill>
              </If>
            </View>
          )}
        </If>

        <If when={props.readOnly() || wb.activeViewIndicator() !== "none"}>
          {() => {
            const state = () => wb.activeViewIndicator();
            const dot = () =>
              state() === "running"
                ? p.statusRunning
                : state() === "completed"
                  ? p.info
                  : state() === "failed"
                    ? p.danger
                    : null;
            const bg = () =>
              state() === "running"
                ? p.warningBg
                : state() === "failed"
                  ? p.dangerBg
                  : "transparent";
            const fg = () =>
              state() === "running"
                ? p.warning
                : state() === "completed"
                  ? p.info
                  : state() === "failed"
                    ? p.danger
                    : p.graphite;
            const label = () =>
              props.readOnly()
                ? "只读"
                : state() === "running"
                  ? streaming()
                    ? "运行中"
                    : preparing()
                      ? "启动中"
                      : "发送中"
                  : state() === "failed"
                    ? "启动失败"
                    : "已完成";
            return (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.tight,
                  paddingHorizontal: SPACE.xs,
                  paddingVertical: SPACE.xs,
                  borderRadius: 999,
                  backgroundColor: bg(),
                  flexShrink: 0,
                }}
              >
                <If when={!props.readOnly() && dot() !== null}>
                  {() => <Dot color={dot()!} size={6} pulse={state() === "running"} />}
                </If>
                <Text
                  style={{
                    fontSize: 11,
                    lineHeight: 14,
                    fontWeight: 500,
                    fontFamily: FONT_SANS,
                    color: fg(),
                  }}
                >
                  {label()}
                </Text>
              </View>
            );
          }}
        </If>

        <If when={view() === "session" && !!session()}>
          {() => <SessionActions wb={wb} p={p} session={() => session()!} readOnly={props.readOnly} />}
        </If>
      </View>
    </View>
  );
}
