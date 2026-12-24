import { Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./icon";
import {
  ChevronDown,
  CircleAlert,
  Folder,
  FolderOpen,
  Pin,
  Plus,
  RefreshCw,
  Search,
  X,
} from "nsh-icon-lucide";
import type { Session } from "./api";
import type { Palette } from "./theme";
import { FONT_SANS, relTime, tailPath } from "./theme";
import type { Workbench } from "./workbench";
import { Dot, IconButton, tip } from "./widgets";

function shortModel(model: string): string {
  if (!model) return "默认模型";
  const tail = model.split("/").filter(Boolean).pop() ?? model;
  return tail.length > 22 ? `${tail.slice(0, 21)}…` : tail;
}

function SessionRow(props: { wb: Workbench; p: Palette; session: Session; now: number; projectName?: string }) {
  const wb = props.wb;
  const p = props.p;
  const session = props.session;
  const selected = () => wb.selectedSessionId() === session.id;
  const live = () =>
    selected() && (wb.chat.streaming() || wb.chat.preparing() || wb.chat.sending()) && wb.view() !== "new";
  const isLive = () => {
    const currentFile = wb.chat.sessionFile();
    return (
      !!currentFile &&
      !!session.filePath &&
      currentFile.toLowerCase().replace(/\//g, "\\") === session.filePath.toLowerCase().replace(/\//g, "\\")
    );
  };
  return (
    <View
      role="button"
      accessible
      accessibilityLabel={`会话 ${session.title}`}
      onPress={() => {
        if (props.projectName) wb.openSearchSession(session);
        else wb.selectSession(session.id);
      }}
      hoverStyle={{ backgroundColor: selected() ? p.paper : p.ashHover }}
      activeStyle={{ backgroundColor: selected() ? p.paper : p.ashActive }}
      style={{
        paddingHorizontal: 9,
        paddingTop: 8,
        paddingBottom: 7,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: selected() ? p.hairlineStrong : "transparent",
        backgroundColor: selected() ? p.paper : "transparent",
        boxShadow: selected() ? "0 1px 2px rgba(9,9,11,0.05)" : undefined,
        gap: 4,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text
          style={{
            flex: 1,
            fontSize: 13,
            lineHeight: 18,
            fontWeight: selected() || live() ? 600 : 500,
            color: selected() ? p.inkStrong : p.charcoal,
            numberOfLines: 1,
          }}
        >
          {session.title}
        </Text>
        <If when={live() || isLive()}>
          <Dot color={live() ? p.info : p.success} size={6} pulse={live()} />
        </If>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text
          style={{
            flex: 1,
            fontSize: 11,
            lineHeight: 14,
            color: p.mist,
            numberOfLines: 1,
          }}
        >
          {props.projectName
            ? `${props.projectName} · ${session.source === "pi" ? shortModel(session.model) : `${session.source} · ${shortModel(session.model)}`}`
            : session.source === "pi"
              ? shortModel(session.model)
              : `${session.source} · ${shortModel(session.model)}`}
        </Text>
        <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, flexShrink: 0 }}>
          {relTime(session.updatedAt, props.now)}
        </Text>
      </View>
    </View>
  );
}

function GroupHeader(props: { p: Palette; label: string; count: number }) {
  const p = props.p;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 8,
        paddingTop: 10,
        paddingBottom: 4,
      }}
    >
      <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 600, letterSpacing: 0.5, color: p.graphite }}>
        {props.label}
      </Text>
      <Text style={{ fontSize: 10, lineHeight: 14, color: p.mist, fontVariant: ["tabular-nums"] }}>{props.count}</Text>
    </View>
  );
}

export function Sidebar(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const project = wb.selectedProject;
  const now = Date.now();
  const projectName = (projectId: string) => wb.projects().find((item) => item.id === projectId)?.name ?? "未知项目";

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
      {/* 当前项目切换器 */}
      <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 8 }}>
        <If
          when={!!project()}
          else={
            <View
              style={{
                height: 46,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: p.hairlineStrong,
                backgroundColor: p.paper,
                paddingHorizontal: 10,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Icon icon={Folder} size={15} style={{ color: p.graphite }} />
              <Text style={{ flex: 1, fontSize: 12.5, color: p.graphite, numberOfLines: 1 }}>
                {wb.status() === "error" ? `项目读取失败：${wb.error()}` : "正在读取项目…"}
              </Text>
            </View>
          }
        >
          {() => (
            <View
              role="button"
              accessible
              accessibilityLabel={`项目 ${project()?.name ?? ""}`}
              tooltip={tip(p, "切换项目")}
              onPress={() => wb.picker.set("project")}
              hoverStyle={{ backgroundColor: p.paper }}
              activeStyle={{ backgroundColor: p.ashActive }}
              style={{
                minHeight: 46,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: p.hairlineStrong,
                backgroundColor: p.paper,
                paddingHorizontal: 9,
                paddingVertical: 6,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
              }}
            >
              <View
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 7,
                  backgroundColor: p.ash,
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <Icon
                  icon={project()?.pinned ? Pin : FolderOpen}
                  size={14}
                  style={{ color: p.ink }}
                />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 13.5,
                      lineHeight: 18,
                      fontWeight: 600,
                      color: p.inkStrong,
                      numberOfLines: 1,
                    }}
                  >
                    {project()?.name}
                  </Text>
                  <If when={!project()?.exists}>
                    <Icon icon={CircleAlert} size={13} style={{ color: p.warning }} />
                  </If>
                </View>
                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}>
                  {wb.sessionTotal()} 个会话 · {tailPath(project()?.path ?? "", 2) || "无本地路径"}
                </Text>
              </View>
              <Icon icon={ChevronDown} size={14} style={{ color: p.mist }} />
            </View>
          )}
        </If>
      </View>

      {/* 全局会话搜索 */}
      <View style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
        <View
          style={{
            height: 32,
            borderRadius: 7,
            backgroundColor: p.paper,
            borderWidth: 1,
            borderColor: p.hairlineStrong,
            flexDirection: "row",
            alignItems: "center",
          }}
        >
          <View style={{ position: "absolute", left: 9, top: 0, height: 32, justifyContent: "center" }}>
            <Icon icon={Search} size={13} style={{ color: p.mist }} />
          </View>
          <View style={{ flex: 1, minWidth: 0, height: 30, justifyContent: "center" }}>
            <Input
              value={wb.searchQuery()}
              onChange={({ value }) => wb.setSearchQuery(value)}
              placeholder="搜索全部会话"
              style={{
                height: 30,
                paddingLeft: 28,
                paddingRight: wb.searchQuery().trim() ? 28 : 8,
                paddingTop: 0,
                paddingBottom: 0,
                backgroundColor: "transparent",
                color: p.charcoal,
                fontSize: 12.5,
                lineHeight: 18,
                fontFamily: FONT_SANS,
                placeholderColor: p.mist,
                caretColor: p.ink,
              }}
            />
          </View>
          <If when={wb.searchQuery().trim().length > 0}>
            <View
              role="button"
              accessible
              accessibilityLabel="清空搜索"
              onPress={() => wb.setSearchQuery("")}
              style={{
                position: "absolute",
                right: 5,
                top: 4,
                width: 22,
                height: 22,
                borderRadius: 5,
                alignItems: "center",
                justifyContent: "center",
              }}
              hoverStyle={{ backgroundColor: p.ashHover }}
            >
              <Icon icon={X} size={12} style={{ color: p.graphite }} />
            </View>
          </If>
        </View>
      </View>

      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingHorizontal: 8, paddingBottom: 14 }}>
          <If
            when={wb.searchQuery().trim().length > 0}
            else={
              <View>
                {/* 会话标题 */}
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 8,
                    paddingTop: 4,
                    paddingBottom: 4,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
                      会话
                    </Text>
                    <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontVariant: ["tabular-nums"] }}>
                      {wb.sessionTotal()}
                    </Text>
                  </View>
                  <View
                    role="button"
                    accessible
                    accessibilityLabel="新建会话"
                    tooltip={tip(p, "新建会话")}
                    onPress={() => void wb.startNewSession()}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 6,
                      paddingVertical: 3,
                      borderRadius: 5,
                    }}
                    hoverStyle={{ backgroundColor: p.ashHover }}
                    activeStyle={{ backgroundColor: p.ashActive }}
                  >
                    <Icon icon={Plus} size={12} style={{ color: p.slate }} />
                    <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 500, color: p.slate }}>新建</Text>
                  </View>
                </View>

                <If
                  when={wb.sessionStatus() !== "loading" && wb.sessions().length > 0}
                  else={
                    <Text style={{ paddingHorizontal: 8, paddingVertical: 10, fontSize: 12, lineHeight: 18, color: p.graphite }}>
                      {wb.sessionStatus() === "loading"
                        ? "正在读取会话目录…"
                        : project()
                          ? `${project()?.name} 下还没有会话，点「新建」开始。`
                          : "先在上方选择一个项目。"}
                    </Text>
                  }
                >
                  {() => (
                    <View style={{ gap: 1 }}>
                      <Each of={wb.sessionGroups()} key={(group) => group.key}>
                        {(group) => (
                          <View>
                            <GroupHeader p={p} label={group().label} count={group().items.length} />
                            <View style={{ gap: 2 }}>
                              <Each of={group().items} key={(item) => item.id}>
                                {(item) => <SessionRow wb={wb} p={p} session={item()} now={now} />}
                              </Each>
                            </View>
                          </View>
                        )}
                      </Each>
                    </View>
                  )}
                </If>
              </View>
            }
          >
            {() => (
              <View>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 8,
                    paddingTop: 4,
                    paddingBottom: 6,
                  }}
                >
                  <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
                    全部项目
                  </Text>
                  <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontVariant: ["tabular-nums"] }}>
                    {wb.searchStatus() === "ready" ? `${wb.searchResults().length} 条结果` : ""}
                  </Text>
                </View>
                <If
                  when={wb.searchStatus() === "ready" && wb.searchResults().length > 0}
                  else={
                    <Text style={{ paddingHorizontal: 8, paddingVertical: 10, fontSize: 12, lineHeight: 18, color: p.graphite }}>
                      {wb.searchStatus() === "loading"
                        ? "正在搜索会话…"
                        : wb.searchStatus() === "error"
                          ? "搜索失败，请检查本地数据目录后重试。"
                          : "没有匹配的会话。"}
                    </Text>
                  }
                >
                  {() => (
                    <View style={{ gap: 2 }}>
                      <Each of={wb.searchResults()} key={(item) => item.id}>
                        {(item) => (
                          <SessionRow
                            wb={wb}
                            p={p}
                            session={item()}
                            now={now}
                            projectName={projectName(item().projectId)}
                          />
                        )}
                      </Each>
                    </View>
                  )}
                </If>
              </View>
            )}
          </If>
        </View>
      </Scroll>

      {/* 底部 pi 状态 */}
      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: p.hairline,
          paddingHorizontal: 12,
          paddingVertical: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        }}
      >
        <Dot color={wb.pi() ? (wb.pi()?.available ? p.success : p.warning) : p.mist} size={6} />
        <Text style={{ flex: 1, fontSize: 11, lineHeight: 15, color: p.graphite, numberOfLines: 1 }} tooltip={tip(p, wb.pi()?.command ?? "")}>
          {wb.pi() ? (wb.pi()?.available ? `pi ${wb.pi()?.version} · 就绪` : "未找到 pi CLI") : "正在检测 pi…"}
        </Text>
        <IconButton
          p={p}
          icon={RefreshCw}
          size={24}
          iconSize={13}
          tooltip="刷新项目与会话"
          accessibilityLabel="刷新项目与会话"
          onPress={() => {
            wb.refresh();
            if (wb.drawerOpen() && wb.selectedProjectId()) {
              wb.refreshFiles();
              wb.refreshGit();
            }
          }}
        />
      </View>
    </View>
  );
}