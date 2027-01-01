import { tr } from './i18n';
import { tabTransition } from "./plugins/motion";
import { computed, Image, linkedSignal, Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./icon";
import {
  Archive,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  GitBranch,
  MessageSquare,
  MessageSquarePlus,
  Search,
  Shield,
  Sparkles,
  X,
} from "nsh-icon-lucide";
import type { Palette } from "./theme";
import { GAP, CONTROL, EASE_OUT, FONT_MONO, FONT_SANS, LAYOUT, RADIUS, relTime, SPACE, SPRING_SOFT, tailPath, TYPE } from "./theme";
import type { PermissionOption, Workbench } from "./workbench";
import { ReadingSurface } from "./ReadingSurface";
import { Composer } from "./Composer";
import { SessionTabsBar } from "./SessionTabsBar";
import { Timeline } from "./Timeline";
import { createMessageSearch } from "./timelineModel";
import { Dot, IconTile, Kbd, Pill, Spinner, tip } from "./widgets";
import { DeleteSessionDialog, RenameSessionDialog } from "./WorkspaceDialogs";

const SUGGESTIONS: { title: string; hint: string; prompt: string; icon: any }[] = [
  {
    title: "梳理这个项目的结构",
    hint: "快速了解目录、入口与技术栈",
    prompt: "请先梳理这个项目的整体结构：目录布局、技术栈、关键入口，以及我接下来最值得关注的三个地方。",
    icon: Sparkles,
  },
  {
    title: "查看当前改动并给出下一步",
    hint: "基于 git 改动总结风险与待办",
    prompt: "请查看当前 git 改动，总结改了什么、潜在风险，以及下一步建议。",
    icon: GitBranch,
  },
  {
    title: "找出最值得补测试的模块",
    hint: "定位高风险路径与测试缺口",
    prompt: "请分析这个项目最需要补测试的模块，说明理由并给出优先补齐的测试清单。",
    icon: MessageSquare,
  },
];

function HomeOverview(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const project = wb.selectedProject;
  const now = Date.now();
  const recent = () => wb.sessions().slice(0, 8);
  const actionStyle = {
    flexGrow: 1,
    flexBasis: LAYOUT.actionMin,
    backgroundColor: p.paper,
    borderWidth: 1,
    borderColor: p.hairline,
    borderRadius: RADIUS.card,
    borderCurve: "continuous",
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
    flexDirection: "row",
    alignItems: "center",
    gap: GAP.related,
    boxShadow: p.shadowCard,
    ...SPRING_SOFT,
  } as const;
  const branch = () => (wb.git.status()?.isRepo ? wb.git.status()?.branch ?? "" : "");

  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ width: "100%", alignItems: "center", paddingHorizontal: LAYOUT.gutter, paddingTop: SPACE.lg, paddingBottom: SPACE.xxl }}>
        <View style={{ width: "100%", maxWidth: LAYOUT.contentMax, gap: GAP.section }}>
          <ReadingSurface wb={wb} />
          <If
            when={project()}
            else={
              <View style={{ gap: GAP.related, paddingTop: SPACE.empty }}>
                <Text style={{ fontSize: 26, lineHeight: 34, fontWeight: 600, letterSpacing: -0.4, fontFamily: FONT_SANS, color: p.inkStrong }}>
                  {tr('还没有项目')}
                </Text>
                <Text style={{ fontSize: 13.5, lineHeight: 22, color: p.graphite }}>
                  {wb.status() === "error"
                    ? tr('读取失败：%{error}', { error: wb.error() })
                    : tr("正在从 PiDeck 数据目录读取项目列表…")}
                </Text>
              </View>
            }
          >
            {(proj) => (
              <View style={{ gap: GAP.block }}>
                <View style={{ gap: GAP.tight }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                    <Text style={{ fontSize: TYPE.micro, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
                      {tr('当前项目')}
                    </Text>
                    <If when={proj().pinned}>
                      <Pill p={p} tone="accent">
                        {tr('已置顶')}
                      </Pill>
                    </If>
                    <If when={!proj().exists}>
                      <Pill p={p} tone="warning">
                        {tr('目录缺失')}
                      </Pill>
                    </If>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 28,
                        lineHeight: 36,
                        fontWeight: 600,
                        letterSpacing: -0.45,
                        fontFamily: FONT_SANS,
                        color: p.inkStrong,
                        numberOfLines: 1,
                      }}
                    >
                      {proj().name}
                    </Text>
                    <If when={!!branch()}>
                      {() => (
                        <View
                          role="button"
                          accessible
                          accessibilityLabel={tr("查看 Git 改动")}
                          tooltip={tip(p, tr("打开 Git 面板"))}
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
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: p.hairlineStrong,
                            backgroundColor: p.paper,
                          }}
                          hoverStyle={{ borderColor: p.hairlineBold }}
                          activeStyle={{ backgroundColor: p.ash }}
                        >
                          <Icon icon={GitBranch} size={12} style={{ color: p.graphite }} />
                          <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.slate, numberOfLines: 1 }}>
                            {branch()}
                          </Text>
                          <If when={!wb.git.status()?.clean}>
                            <Pill p={p} tone="warning">
                              {wb.git.status()?.files.length ?? 0}
                            </Pill>
                          </If>
                        </View>
                      )}
                    </If>
                  </View>
                  <Text style={{ fontSize: 12, lineHeight: 17, color: p.graphite, fontFamily: FONT_MONO, numberOfLines: 1 }}>
                    {proj().path || tr("（无本地路径）")}
                  </Text>
                </View>

                <If when={!proj().exists && proj().kind !== "chat"}>
                  {() => (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "flex-start",
                        gap: GAP.related,
                        backgroundColor: p.warningBg,
                        borderRadius: 10,
                        paddingHorizontal: SPACE.md,
                        paddingVertical: SPACE.md,
                      }}
                    >
                      <Icon icon={CircleAlert} size={15} style={{ color: p.warning }} />
                      <View style={{ flex: 1, gap: GAP.tight }}>
                        <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: 500, color: p.warning }}>
                          {tr('项目目录不存在')}
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: p.warning }}>
                          {tr('文件、Git 与 pi 会话都无法在这个项目上工作，请检查路径：%{path}', { path: proj().path })}
                        </Text>
                      </View>
                    </View>
                  )}
                </If>

                {/* 主入口：新建会话 / 继续最近会话 */}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.group }}>
                  <View
                    role="button"
                    accessible
                    accessibilityLabel={tr("新建会话")}
                    onPress={() => {
                      if (proj().exists || proj().kind === "chat") void wb.startNewSession();
                      else wb.showToast(tr("项目目录不存在，无法开始新会话"), "danger");
                    }}
                    style={{
                      ...actionStyle,
                      opacity: proj().exists || proj().kind === "chat" ? 1 : 0.55,
                    }}
                    hoverStyle={{ borderColor: p.hairlineBold, backgroundColor: p.paper, boxShadow: p.shadowComposer, transform: "translateY(-1px)" }}
                    activeStyle={{ backgroundColor: p.ash }}
                  >
                    <View
                      style={{
                        width: CONTROL.md,
                        height: CONTROL.md,
                        borderRadius: RADIUS.control,
                        borderCurve: "continuous",
                        backgroundColor: p.ink,
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <Icon icon={MessageSquarePlus} size={15} style={{ color: p.paper }} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                      <Text testID="overview-new-session-title" style={{ fontSize: TYPE.body, lineHeight: 20, fontWeight: 600, color: p.inkStrong }}>
                        {tr('新建会话')}
                      </Text>
                      <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.graphite }}>
                        {tr('在当前项目使用 %{backend}', { backend: wb.usesAcp() ? 'ACP' : 'pi' })}
                      </Text>
                    </View>
                    <Kbd p={p}>Ctrl N</Kbd>
                  </View>

                  <View
                    role="button"
                    accessible
                    accessibilityLabel={tr("继续最近会话")}
                    onPress={() => {
                      if (recent().length > 0) wb.selectSession(recent()[0].id);
                    }}
                    style={actionStyle}
                    hoverStyle={{ borderColor: p.hairlineBold, backgroundColor: p.paper, boxShadow: p.shadowComposer, transform: "translateY(-1px)" }}
                    activeStyle={{ backgroundColor: p.ash }}
                  >
                    <View
                      style={{
                        width: CONTROL.md,
                        height: CONTROL.md,
                        borderRadius: RADIUS.control,
                        borderCurve: "continuous",
                        backgroundColor: p.ash,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Icon icon={MessageSquare} size={15} style={{ color: p.slate }} />
                    </View>
                    <View style={{ flex: 1, gap: GAP.tight, minWidth: 0 }}>
                      <Text style={{ fontSize: TYPE.body, lineHeight: 20, fontWeight: 600, color: p.inkStrong }}>
                        {tr('继续最近会话')}
                      </Text>
                      <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.graphite, numberOfLines: 1 }}>
                        {recent().length > 0 ? recent()[0].title : tr("当前项目还没有会话")}
                      </Text>
                    </View>
                    <Icon icon={ArrowRight} size={14} style={{ color: p.mist }} />
                  </View>
                </View>

                {/* 最近会话 */}
                <View style={{ gap: GAP.related }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text style={{ fontSize: TYPE.micro, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.graphite }}>
                      {tr('最近会话')}
                    </Text>
                    <Text style={{ fontSize: TYPE.micro, lineHeight: 14, color: p.graphite }}>
                      {tr('共 %{count} 条 · 全部会话在左侧按日期排列', { count: wb.sessionTotal() })}
                    </Text>
                  </View>
                  <View
                    style={{
                      backgroundColor: p.paper,
                      borderWidth: 1,
                      borderColor: p.hairline,
                      borderRadius: RADIUS.card,
                      borderCurve: "continuous",
                      boxShadow: p.shadowCard,
                      overflow: "hidden",
                    }}
                  >
                    <If
                      when={recent().length > 0}
                      else={
                        <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.lg }}>
                          <Text style={{ fontSize: 12.5, lineHeight: 19, color: p.graphite }}>
                            {tr(wb.sessionStatus() === "loading"
                              ? "正在读取会话目录…"
                              : "当前项目还没有会话，新建一个开始工作。")}
                          </Text>
                        </View>
                      }
                    >
                      {() => (
                        <Each of={recent()} key={(session) => session.id}>
                          {(session, index) => (
                            <View
                              role="button"
                              accessible
                              accessibilityLabel={tr('打开会话 %{title}', { title: session().title })}
                              onPress={() => wb.selectSession(session().id)}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: GAP.group,
                                paddingHorizontal: SPACE.lg,
                                paddingVertical: SPACE.md,
                                borderTopWidth: index() === 0 ? 0 : 1,
                                borderTopColor: p.hairline,
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ backgroundColor: p.ashHover }}
                              activeStyle={{ backgroundColor: p.ashActive }}
                            >
                              <View style={{ flex: 1, gap: GAP.tight, minWidth: 0 }}>
                                <Text
                                  style={{
                                    fontSize: TYPE.body,
                                    lineHeight: 19,
                                    fontWeight: 500,
                                    color: p.charcoal,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {session().title}
                                </Text>
                                <Text style={{ fontSize: TYPE.micro, lineHeight: 15, color: p.graphite, numberOfLines: 1 }}>
                                  {session().model || tr("默认模型")}
                                  {session().provider ? ` · ${session().provider}` : ""}
                                </Text>
                              </View>
                              <If when={session().source !== "pi"}>
                                <Pill p={p} tone="outline" mono>
                                  {session().source}
                                </Pill>
                              </If>
                              <Text style={{ fontSize: TYPE.micro, lineHeight: 15, color: p.graphite, flexShrink: 0 }}>
                                {relTime(session().updatedAt, now)}
                              </Text>
                            </View>
                          )}
                        </Each>
                      )}
                    </If>
                  </View>
                </View>
              </View>
            )}
          </If>
        </View>
      </View>
    </Scroll>
  );
}

function NewSessionHero(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const backendLabel = () => wb.usesAcp() ? tr("ACP 工具") : "pi";
  const project = wb.selectedProject;
  const preparing = wb.chat.preparing;
  const error = wb.chat.error;

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ width: "100%", alignItems: "center", paddingHorizontal: LAYOUT.gutter, paddingTop: SPACE.xxl * 2, paddingBottom: SPACE.xl }}>
          <View style={{ width: "100%", maxWidth: wb.plugins.active().layout.contentMax, gap: GAP.region }}>
            <ReadingSurface wb={wb} />
            {/* 社论风居首引导：克制、呼吸感、与下方 Composer 构成一体焦点 */}
            <View style={{ alignItems: "center", gap: GAP.group }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.tight,
                  paddingHorizontal: SPACE.md,
                  paddingVertical: SPACE.xs,
                  borderRadius: 999,
                  backgroundColor: p.ash,
                }}
              >
                <If when={wb.activeViewIndicator() !== "none"}>
                  {() => {
                    const st = wb.activeViewIndicator();
                    const color = st === "running" ? p.statusRunning : st === "failed" ? p.danger : p.info;
                    return <Dot color={color} size={6} pulse={st === "running"} />;
                  }}
                </If>
                <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: error() && !preparing() ? p.danger : p.slate, fontFamily: FONT_SANS }}>
                  {project() ? `${project()?.name} · ` : ""}
                  {preparing()
                    ? tr("正在准备会话运行时…")
                    : error()
                      ? tr('%{backend} 启动失败', { backend: backendLabel() })
                      : wb.activeViewIndicator() === "completed"
                        ? tr('%{backend} 已就绪', { backend: backendLabel() })
                        : tr('输入消息后启动 %{backend}', { backend: backendLabel() })}
                </Text>
              </View>

              <Text
                style={{
                  fontSize: TYPE.display,
                  lineHeight: 38,
                  fontWeight: 600,
                  letterSpacing: -0.5,
                  fontFamily: FONT_SANS,
                  color: p.inkStrong,
                  textAlign: "center",
                }}
              >
                {tr('开始一个新会话')}
              </Text>

              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: GAP.tight }}>
                <Text style={{ fontSize: 13, lineHeight: 19, color: p.graphite, fontFamily: FONT_SANS }}>
                  {tr('%{backend} 将在以下目录工作：', { backend: backendLabel() })}
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    lineHeight: 18,
                    color: p.slate,
                    fontFamily: FONT_MONO,
                    paddingHorizontal: SPACE.sm,
                    borderRadius: 6,
                    borderCurve: "continuous",
                    backgroundColor: p.ash,
                    numberOfLines: 1,
                  }}
                >
                  {project()?.path ? tailPath(project()?.path ?? "", 2) : tr("当前目录")}
                </Text>
              </View>
            </View>

            <If when={preparing()}>
              {() => (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.related,
                    backgroundColor: p.paper,
                    borderWidth: 1,
                    borderColor: p.hairline,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                  }}
                >
                  <Spinner p={p} size={14} />
                  <Text style={{ fontSize: 12, lineHeight: 17, color: p.graphite }}>
                    {tr('正在启动 %{backend} 会话运行时…', { backend: backendLabel() })}
                  </Text>
                </View>
              )}
            </If>

            <If when={!!error() && !preparing()}>
              {() => (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    gap: GAP.related,
                    backgroundColor: p.dangerBg,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                  }}
                >
                  <Icon icon={CircleAlert} size={14} style={{ color: p.danger }} />
                  <View style={{ flex: 1, gap: GAP.tight }}>
                    <Text style={{ fontSize: 12.5, lineHeight: 18, fontWeight: 500, color: p.danger }}>
                      {tr('无法启动 %{backend} 会话', { backend: backendLabel() })}
                    </Text>
                    <Text style={{ fontSize: 11.5, lineHeight: 17, color: p.danger }}>
                      {error()}
                    </Text>
                  </View>
                </View>
              )}
            </If>

            <View style={{ gap: GAP.block }}>
              <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 500, letterSpacing: 0.2, color: p.graphite, fontFamily: FONT_SANS }}>
                {tr('试试这样开场')}
              </Text>
              <View style={{ flexDirection: "row", gap: GAP.group }}>
                <Each of={SUGGESTIONS} key={(item) => item.title}>
                  {(item) => (
                    <View
                      role="button"
                      accessible
                      accessibilityLabel={tr(item().title)}
                      onPress={() => wb.draft.set(item().prompt)}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        backgroundColor: p.paper,
                        borderWidth: 1,
                        borderColor: p.hairline,
                        borderRadius: 14,
                        borderCurve: "continuous",
                        paddingHorizontal: SPACE.md,
                        paddingVertical: SPACE.md,
                        gap: GAP.related,
                        boxShadow: p.shadowCard,
                        ...SPRING_SOFT,
                      }}
                      hoverStyle={{
                        borderColor: p.hairlineBold,
                        backgroundColor: p.paper,
                        boxShadow: p.shadowComposer,
                        transform: "translateY(-1px)",
                      }}
                      activeStyle={{ backgroundColor: p.ash }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                        <View
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 8,
                            borderCurve: "continuous",
                            backgroundColor: p.ash,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Icon icon={item().icon} size={14} style={{ color: p.slate }} />
                        </View>
                        <Icon icon={ArrowRight} size={13} style={{ color: p.mist }} />
                      </View>
                      <View style={{ gap: GAP.tight }}>
                        <Text style={{ fontSize: 13.5, lineHeight: 19, fontWeight: 600, letterSpacing: -0.1, color: p.inkStrong, fontFamily: FONT_SANS }}>
                          {tr(item().title)}
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 17, fontWeight: 400, color: p.graphite, fontFamily: FONT_SANS }}>
                          {tr(item().hint)}
                        </Text>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </View>
        </View>
      </Scroll>
    </View>
  );
}

function permissionOptionLabel(option: PermissionOption, kind: string): string {
  if (kind.includes("allow_always") || kind.includes("always_allow")) return tr("始终允许");
  if (kind.includes("allow_once")) return tr("允许本次");
  if (kind.includes("reject_always") || kind.includes("always_reject")) return tr("始终拒绝");
  if (kind.includes("reject_once")) return tr("拒绝");
  if (kind.includes("allow") || kind.includes("approve")) return option.name || tr("允许");
  if (kind.includes("reject") || kind.includes("deny")) return option.name || tr("拒绝");
  return option.name || tr("确认");
}

function PermissionCard(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const current = () => wb.chat.permission();
  return (
    <If when={current()}>
      {() => {
        const req = current()!;
        const sending = () => wb.chat.permissionSending();
        return (
          <View style={{ paddingHorizontal: LAYOUT.gutter, paddingBottom: SPACE.sm, alignItems: "center" }}>
            <View
              style={{
                width: "100%",
                maxWidth: wb.plugins.active().layout.contentMax,
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                borderRadius: RADIUS.panel,
                borderCurve: "continuous",
                borderWidth: 1,
                borderColor: p.hairlineStrong,
                backgroundColor: p.paper,
                padding: SPACE.md,
                gap: GAP.group,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexGrow: 1, flexBasis: LAYOUT.actionMin }}>
                <View
                  style={{
                    width: CONTROL.md,
                    height: CONTROL.md,
                    flexShrink: 0,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: RADIUS.control,
                    borderCurve: "continuous",
                    backgroundColor: p.warningBg,
                  }}
                >
                  <If when={sending()} else={<Icon icon={Shield} size={TYPE.title} style={{ color: p.warning }} />}>
                    {() => <Spinner p={p} color={p.warning} size={TYPE.title} />}
                  </If>
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                  <Text style={{ fontSize: TYPE.body, lineHeight: 20, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_SANS }}>
                    {req.title}
                  </Text>
                  <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.graphite, fontFamily: FONT_SANS }}>
                    {tr('ACP 需要你的确认')}{req.toolName ? ` · ${req.toolName}` : ""}
                  </Text>
                </View>
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", flexGrow: 1, maxWidth: "100%", justifyContent: "flex-end", gap: GAP.related }}>
                <Each of={req.options} key={(opt) => opt.optionId}>
                  {(opt) => {
                    const option = opt();
                    const kind = (option.kind ?? "").toLowerCase().replace(/-/g, "_");
                    const label = () => permissionOptionLabel(option, kind);
                    const primary = kind === "allow_once";
                    const reject = kind.includes("reject") || kind.includes("deny");
                    return (
                      <View
                        role="button"
                        focusable
                        accessible
                        accessibilityLabel={label()}
                        onPress={() => {
                          if (!sending()) void wb.respondPermission(option.optionId);
                        }}
                        style={{
                          flexShrink: 0,
                          minWidth: CONTROL.md * 2,
                          minHeight: CONTROL.md,
                          paddingHorizontal: SPACE.md,
                          paddingVertical: SPACE.xs,
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: RADIUS.control,
                          borderCurve: "continuous",
                          borderWidth: 1,
                          borderColor: primary ? p.accent : p.hairlineStrong,
                          backgroundColor: primary ? p.accent : p.paper,
                          opacity: sending() ? 0.55 : 1,
                          ...EASE_OUT,
                        }}
                        hoverStyle={{ backgroundColor: primary ? p.charcoal : reject ? p.dangerBg : p.ash }}
                        activeStyle={{ opacity: 0.8 }}
                      >
                        <Text style={{ fontSize: TYPE.control, lineHeight: 18, fontWeight: 500, color: primary ? p.paper : reject ? p.danger : p.charcoal, fontFamily: FONT_SANS }}>
                          {label()}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          </View>
        );
      }}
    </If>
  );
}

function FindNavButton(props: {
  p: Palette;
  icon: any;
  label: string;
  tipText: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const p = props.p;
  return (
    <View
      role="button"
      accessible
      accessibilityLabel={tr(props.label)}
      tooltip={tip(p, tr(props.tipText))}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        width: 26,
        height: 26,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        opacity: props.disabled ? 0.35 : 1,
      }}
      hoverStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}
    >
      <Icon icon={props.icon} size={14} style={{ color: p.graphite }} />
    </View>
  );
}

function SessionFindBar(props: {
  p: Palette;
  query: () => string;
  onQuery: (value: string) => void;
  total: () => number;
  index: () => number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  partialHistory: boolean;
}) {
  const p = props.p;
  const safeIndex = () => Math.min(props.index(), Math.max(0, props.total() - 1));
  const status = () => {
    if (!props.query().trim()) return tr("输入关键词");
    if (props.total() === 0) return tr("无匹配");
    return `${safeIndex() + 1} / ${props.total()}`;
  };
  const empty = () => props.total() === 0;

  return (
    <View
      style={{
        flexShrink: 0,
        borderBottomWidth: 1,
        borderBottomColor: p.hairline,
        backgroundColor: p.canvasRaised,
        paddingHorizontal: LAYOUT.gutter,
      }}
    >
      <View
        style={{
          height: 46,
          width: "100%",
          maxWidth: LAYOUT.contentMax,
          alignSelf: "center",
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
        }}
      >
        <View
          style={{
            width: 300,
            height: 32,
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.sm,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: p.hairlineStrong,
            backgroundColor: p.paper,
          }}
        >
          <Icon icon={Search} size={13} style={{ color: p.mist, flexShrink: 0 }} />
          <Input
            autoFocus
            accessibilityLabel={tr("会话内搜索")}
            value={props.query()}
            onChange={({ value }) => props.onQuery(value)}
            onSubmit={props.onNext}
            placeholder={tr("在当前会话中查找…")}
            style={{
              flex: 1,
              minWidth: 0,
              height: 28,
              borderWidth: 0,
              backgroundColor: "transparent",
              paddingHorizontal: 0,
              fontSize: 12.5,
              lineHeight: 18,
              fontFamily: FONT_SANS,
              color: p.charcoal,
            }}
          />
          <If when={!!props.query()}>
            {() => (
              <View
                role="button"
                accessible
                accessibilityLabel={tr("清空搜索关键词")}
                onPress={() => props.onQuery("")}
                style={{ width: 18, height: 18, borderRadius: 4, alignItems: "center", justifyContent: "center" }}
                hoverStyle={{ backgroundColor: p.ashHover }}
              >
                <Icon icon={X} size={12} style={{ color: p.mist }} />
              </View>
            )}
          </If>
        </View>

        <Text
          style={{
            fontSize: 11.5,
            lineHeight: 16,
            color: empty() && !!props.query().trim() ? p.warning : p.graphite,
            fontVariant: ["tabular-nums"],
            minWidth: 54,
            textAlign: "center",
          }}
        >
          {status()}
        </Text>

        <FindNavButton
          p={p}
          icon={ChevronUp}
          label={tr("上一个搜索匹配")}
          tipText={tr("上一个匹配")}
          disabled={empty()}
          onPress={props.onPrev}
        />
        <FindNavButton
          p={p}
          icon={ChevronDown}
          label={tr("下一个搜索匹配")}
          tipText={tr("下一个匹配（Enter）")}
          disabled={empty()}
          onPress={props.onNext}
        />
        <FindNavButton
          p={p}
          icon={X}
          label={tr("关闭会话内搜索")}
          tipText={tr("关闭搜索（Ctrl+F）")}
          onPress={props.onClose}
        />
        <If when={props.partialHistory}>
          <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}>
            {tr('仅搜索已加载消息')}
          </Text>
        </If>
      </View>
    </View>
  );
}

/** 判断当前选中会话是否处于只读状态（归档/旧版 ACP/DSH/目录缺失等不可续聊场景）。 */
export function isSelectedSessionReadOnly(wb: Workbench): boolean {
  if (wb.view() !== "session") return false;
  const ses = wb.selectedSession();
  if (!ses) return false;
  const owner = wb.projects().find((item) => item.id === ses.projectId) ?? null;
  const ownerReady = !!owner && (owner.exists !== false || owner.kind === "chat");
  const canChat =
    ownerReady &&
    (((ses.backend === "pi" || ses.source === "pi") && !!ses.filePath) ||
      (ses.backend === "acp" && !!ses.acpResumable));
  return !canChat;
}

export function ChatView(props: { wb: Workbench; p: Palette; scheme: "light" | "dark" }) {
  const wb = props.wb;
  const p = props.p;
  const scheme = props.scheme;
  const session = wb.selectedSession;
  const tabOpacity = tabTransition(wb, () => wb.selectedSessionId() ?? `${wb.view()}:${wb.selectedProjectId()}`);
  const view = () => wb.view();
  const sessionOwner = () => {
    const ses = session();
    if (!ses) return null;
    return wb.projects().find((item) => item.id === ses.projectId) ?? null;
  };
  const sessionOwnerReady = () => {
    const owner = sessionOwner();
    return !!owner && (owner.exists !== false || owner.kind === "chat");
  };

  // 非 pi 直连会话：可只读浏览历史（ACP 归档 / DSH 索引 / 项目不在工作区等），但不能续聊。
  const readOnly = () => isSelectedSessionReadOnly(wb);

  const readOnlyLabel = () => {
    const ses = session();
    if (!ses) return "只读会话";
    if (!sessionOwner()) return "只读历史 · 所属项目已不在当前工作区，可查看历史但无法续聊";
    if (!sessionOwnerReady()) return "只读历史 · 所属项目目录不存在，可查看历史但无法续聊";
    if (ses.backend === "acp" && ses.archivePath) {
      return "只读历史 · 由旧版 ACP 归档恢复，续聊请在当前项目新建会话";
    }
    if (ses.backend === "acp") return "只读会话 · 旧版 ACP 归档缺失，续聊请在当前项目新建会话";
    if (ses.backend === "dsh") return "只读会话 · DSH 后端暂不支持读取历史，续聊请在当前项目新建会话";
    return "只读会话 · 当前来源暂不支持续聊，请在当前项目新建会话";
  };

  // 会话内搜索：切换会话或视图时重置关键词与当前命中。
  const findQuery = linkedSignal(() => {
    void wb.selectedSessionId();
    void view();
    return "";
  });
  const findIndex = linkedSignal(() => {
    void findQuery();
    return 0;
  });
  const searching = computed(() => wb.chatSearchOpen() && !!findQuery().trim());
  const search = computed(() => searching() ? createMessageSearch() : null);
  const findMatches = computed(() => search()?.(wb.timeline(), findQuery()) ?? []);
  const activeMatchIndex = computed(() => {
    const matches = findMatches();
    return matches[Math.min(findIndex(), matches.length - 1)] ?? null;
  });
  const cycleMatch = (delta: number) => {
    const total = findMatches().length;
    if (total === 0) return;
    findIndex.set((Math.min(findIndex(), total - 1) + delta + total) % total);
  };
  const closeFind = () => {
    wb.chatSearchOpen.set(false);
    findQuery.set("");
  };

  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        height: "100%",
        flexDirection: "column",
        backgroundColor: p.canvas,
      }}
    >
      {/* 会话多 Tab 栏（对齐原版 PiDeck：固定前置、按项目聚拢、中键关闭、拖拽排序、右侧紧凑操作） */}
      <SessionTabsBar
        wb={wb}
        p={p}
        readOnly={readOnly}
      />

      <If when={view() === "session" && !!session() && wb.chatSearchOpen()}>
        {() => (
          <SessionFindBar
            p={p}
            query={findQuery}
            onQuery={(value) => findQuery.set(value)}
            total={() => findMatches().length}
            index={findIndex}
            onPrev={() => cycleMatch(-1)}
            onNext={() => cycleMatch(1)}
            onClose={closeFind}
            partialHistory={wb.historyHasMore()}
          />
        )}
      </If>

      {/* 主体 */}
      <View testID="session-tab-content" style={{ flex: 1, minHeight: 0, flexDirection: "column", opacity: tabOpacity }}>
        <Each of={wb.plugins.backgroundSrc() ? [wb.plugins.backgroundSrc()] : []} key={(src) => src}>
          {(src) => (
            <View
              testID="chat-background"
              style={{
                position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
                pointerEvents: "none", opacity: 1 - wb.plugins.active().transparency / 100,
              }}
            >
              <Image src={src()} fadeDuration={0} onError={() => wb.plugins.rejectBackground(src())}
                style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            </View>
          )}
        </Each>
        <If when={view() === "home"}>
          {() => (
            <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
              <HomeOverview wb={wb} p={p} />
              <Composer wb={wb} p={p} scheme={scheme} />
            </View>
          )}
        </If>
        <If when={view() !== "home"}>
          {() => (
            <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
              <If
                when={view() === "new" && wb.timeline().length === 0}
                else={<Timeline wb={wb} p={p} activeMatchIndex={activeMatchIndex} readOnly={readOnly()} />}
              >
                {() => <NewSessionHero wb={wb} p={p} />}
              </If>
              <If
                when={readOnly()}
              >
                {() => (
                  <View style={{ alignItems: "center", paddingBottom: SPACE.sm, paddingHorizontal: SPACE.xl }}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.tight,
                        paddingHorizontal: SPACE.sm,
                        paddingVertical: SPACE.xs,
                        borderRadius: 999,
                        backgroundColor: p.ash,
                      }}
                    >
                      <Icon icon={Archive} size={12} style={{ color: p.graphite }} />
                      <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>
                        {tr(readOnlyLabel())}
                      </Text>
                    </View>
                  </View>
                )}
              </If>
              <PermissionCard wb={wb} p={p} />
              <Composer wb={wb} p={p} scheme={scheme} disabled={readOnly()} />
            </View>
          )}
        </If>
      </View>

      <If when={wb.sessionDialog()?.kind === "rename"}>
        {() => <RenameSessionDialog wb={wb} p={p} />}
      </If>
      <If when={wb.sessionDialog()?.kind === "delete"}>
        {() => <DeleteSessionDialog wb={wb} p={p} />}
      </If>
    </View>
  );
}