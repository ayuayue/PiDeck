import { Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./icon";
import {
  CircleAlert,
  Folder,
  FolderOpen,
  Pin,
  Plus,
  RefreshCw,
  Search,
} from "nsh-icon-lucide";
import type { Palette } from "./theme";
import { FONT_SANS, relTime } from "./theme";
import type { Workbench } from "./workbench";
import { Dot, IconButton, tip } from "./widgets";

function shortModel(model: string): string {
  if (!model) return "默认模型";
  const tail = model.split("/").filter(Boolean).pop() ?? model;
  return tail.length > 22 ? `${tail.slice(0, 21)}…` : tail;
}

export function Sidebar(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const now = Date.now();
  const project = wb.selectedProject;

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
      {/* 搜索框 */}
      <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 8 }}>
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
              value={wb.projectQuery()}
              onChange={({ value }) => wb.projectQuery.set(value)}
              placeholder="搜索项目或会话"
              style={{
                height: 30,
                paddingLeft: 28,
                paddingRight: 8,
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
        </View>
      </View>

      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ paddingHorizontal: 8, paddingBottom: 14 }}>
          {/* 项目 */}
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
              项目
            </Text>
            <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist }}>
              {wb.projects().length}
            </Text>
          </View>

          <If
            when={wb.projects().length > 0}
            else={
              <Text style={{ paddingHorizontal: 8, paddingVertical: 8, fontSize: 12, lineHeight: 18, color: p.graphite }}>
                {wb.status() === "error" ? `读取失败：${wb.error()}` : "正在读取 projects.json…"}
              </Text>
            }
          >
            {() => (
              <Each of={wb.visibleProjects()} key={(item) => item.id}>
                {(item) => {
                  const selected = () => wb.selectedProjectId() === item().id;
                  return (
                    <View
                      role="button"
                      accessible
                      accessibilityLabel={`项目 ${item().name}`}
                      onPress={() => wb.selectProject(item().id)}
                      hoverStyle={{ backgroundColor: selected() ? p.ashActive : p.ashHover }}
                      activeStyle={{ backgroundColor: p.ashActive }}
                      style={{
                        height: 32,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        paddingHorizontal: 8,
                        borderRadius: 6,
                        backgroundColor: selected() ? p.ashActive : "transparent",
                      }}
                    >
                      <Icon
                        icon={item().pinned ? Pin : selected() ? FolderOpen : Folder}
                        size={14}
                        style={{ color: selected() ? p.ink : p.graphite }}
                      />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 13,
                          lineHeight: 18,
                          fontWeight: selected() ? 600 : 500,
                          color: selected() ? p.inkStrong : p.charcoal,
                          numberOfLines: 1,
                        }}
                      >
                        {item().name}
                      </Text>
                      <If when={!item().exists}>
                        <Icon icon={CircleAlert} size={13} style={{ color: p.warning }} />
                      </If>
                      <Text style={{ fontSize: 11, lineHeight: 14, color: p.mist, fontVariant: ["tabular-nums"] }}>
                        {item().sessionCount}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            )}
          </If>

          {/* 会话 */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 8,
              paddingTop: 16,
              paddingBottom: 6,
            }}
          >
            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
              会话
            </Text>
            <View
              role="button"
              accessible
              accessibilityLabel="新建会话"
              tooltip={tip(p, "新建会话")}
              onPress={() => wb.startNewSession()}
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
            when={wb.sessionStatus() !== "loading" && wb.visibleSessions().length > 0}
            else={
              <Text style={{ paddingHorizontal: 8, paddingVertical: 10, fontSize: 12, lineHeight: 18, color: p.graphite }}>
                {wb.sessionStatus() === "loading"
                  ? "正在读取会话目录…"
                  : wb.projectQuery().trim()
                    ? "没有匹配的会话。"
                    : project()
                      ? `${project()?.name} 下还没有会话，点「新建」开始。`
                      : "先在项目列表里选择一个项目。"}
              </Text>
            }
          >
            {() => (
              <View style={{ gap: 2 }}>
                <Each of={wb.visibleSessions()} key={(item) => item.id}>
                  {(item) => {
                    const selected = () => wb.selectedSessionId() === item().id;
                    const live = () =>
                      selected() &&
                      (wb.chat.streaming() || wb.chat.preparing() || wb.chat.sending()) &&
                      wb.view() !== "new";
                    const isLive = () => {
                      const currentFile = wb.chat.sessionFile();
                      return (
                        !!currentFile &&
                        !!item().filePath &&
                        currentFile.toLowerCase().replace(/\//g, "\\") ===
                          item().filePath.toLowerCase().replace(/\//g, "\\")
                      );
                    };
                    return (
                      <View
                        role="button"
                        accessible
                        accessibilityLabel={`会话 ${item().title}`}
                        onPress={() => wb.selectSession(item().id)}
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
                            {item().title}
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
                            {item().source === "pi" ? shortModel(item().model) : `${item().source} · ${shortModel(item().model)}`}
                          </Text>
                          <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, flexShrink: 0 }}>
                            {relTime(item().updatedAt, now)}
                          </Text>
                        </View>
                      </View>
                    );
                  }}
                </Each>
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