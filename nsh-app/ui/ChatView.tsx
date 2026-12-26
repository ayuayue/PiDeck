import { computed, createMotion, linkedSignal, Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./icon";
import {
  Archive,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CopyPlus,
  FileDown,
  FolderOpen,
  GitBranch,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Pin,
  Search,
  Sparkles,
  Trash2,
  X,
} from "nsh-icon-lucide";
import type { Palette } from "./theme";
import { EASE_OUT, FONT_MONO, FONT_SANS, FONT_SERIF, relTime, SPRING_SOFT, tailPath } from "./theme";
import type { PermissionOption, UiMessage, Workbench } from "./workbench";
import { Composer } from "./Composer";
import { searchableMessageText, Timeline } from "./Timeline";
import { Dot, IconTile, Kbd, Pill, Spinner, tip } from "./widgets";
import { DeleteSessionDialog, RenameSessionDialog } from "./WorkspaceDialogs";

function HeaderAction(props: {
  p: Palette;
  icon: any;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const p = props.p;
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={props.label}
      tooltip={tip(p, props.label)}
      onPress={() => {
        if (!props.disabled && !props.busy) props.onPress();
      }}
      style={{
        width: 26,
        height: 26,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        opacity: props.disabled ? 0.35 : 1,
        ...EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: props.disabled || props.busy ? "transparent" : p.ashHover }}
      activeStyle={{ backgroundColor: props.disabled || props.busy ? "transparent" : p.ashActive }}
    >
      <If
        when={!!props.busy}
        else={<Icon icon={props.icon} size={13.5} style={{ color: p.graphite }} />}
      >
        {() => <Spinner p={p} color={p.graphite} size={12} />}
      </If>
    </View>
  );
}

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
  const branch = () => (wb.git.status()?.isRepo ? wb.git.status()?.branch ?? "" : "");

  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ width: "100%", alignItems: "center", paddingHorizontal: 28, paddingTop: 44, paddingBottom: 32 }}>
        <View style={{ width: "100%", maxWidth: 720, gap: 28 }}>
          <If
            when={project()}
            else={
              <View style={{ gap: 8, paddingTop: 40 }}>
                <Text style={{ fontSize: 26, lineHeight: 34, fontWeight: 600, letterSpacing: -0.4, fontFamily: FONT_SERIF, color: p.inkStrong }}>
                  还没有项目
                </Text>
                <Text style={{ fontSize: 13.5, lineHeight: 22, color: p.graphite }}>
                  {wb.status() === "error"
                    ? `读取失败：${wb.error()}`
                    : "正在从 PiDeck 数据目录读取项目列表…"}
                </Text>
              </View>
            }
          >
            {(proj) => (
              <View style={{ gap: 22 }}>
                <View style={{ gap: 6 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.mist }}>
                      当前项目
                    </Text>
                    <If when={proj().pinned}>
                      <Pill p={p} tone="accent">
                        已置顶
                      </Pill>
                    </If>
                    <If when={!proj().exists}>
                      <Pill p={p} tone="warning">
                        目录缺失
                      </Pill>
                    </If>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 28,
                        lineHeight: 36,
                        fontWeight: 600,
                        letterSpacing: -0.45,
                        fontFamily: FONT_SERIF,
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
                          accessibilityLabel="查看 Git 改动"
                          tooltip={tip(p, "打开 Git 面板")}
                          onPress={() => {
                            if (!wb.drawerOpen()) wb.toggleDrawer();
                            wb.setDrawerTab("git");
                          }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                            paddingHorizontal: 9,
                            paddingVertical: 5,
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
                    {proj().path || "（无本地路径）"}
                  </Text>
                </View>

                <If when={!proj().exists && proj().kind !== "chat"}>
                  {() => (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "flex-start",
                        gap: 8,
                        backgroundColor: p.warningBg,
                        borderRadius: 10,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                      }}
                    >
                      <Icon icon={CircleAlert} size={15} style={{ color: p.warning, marginTop: 2 }} />
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: 500, color: p.warning }}>
                          项目目录不存在
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: p.warning }}>
                          文件、Git 与 pi 会话都无法在这个项目上工作，请检查路径：{proj().path}
                        </Text>
                      </View>
                    </View>
                  )}
                </If>

                {/* 主入口：新建会话 / 继续最近会话 */}
                <View style={{ flexDirection: "row", gap: 12 }}>
                  <View
                    role="button"
                    accessible
                    accessibilityLabel="新建会话"
                    onPress={() => {
                      if (proj().exists || proj().kind === "chat") void wb.startNewSession();
                      else wb.showToast("项目目录不存在，无法开始新会话", "danger");
                    }}
                    style={{
                      flex: 1,
                      backgroundColor: p.paper,
                      borderWidth: 1,
                      borderColor: p.hairline,
                      borderRadius: 14,
                      borderCurve: "continuous",
                      paddingHorizontal: 15,
                      paddingVertical: 14,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      boxShadow: p.shadowCard,
                      opacity: proj().exists || proj().kind === "chat" ? 1 : 0.55,
                      ...SPRING_SOFT,
                    }}
                    hoverStyle={{ borderColor: p.hairlineBold, backgroundColor: p.paper, boxShadow: p.shadowComposer, transform: "translateY(-1px)" }}
                    activeStyle={{ backgroundColor: p.ash }}
                  >
                    <View
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 9,
                        borderCurve: "continuous",
                        backgroundColor: p.ink,
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      <Icon icon={MessageSquarePlus} size={15} style={{ color: p.paper }} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: 13.5, lineHeight: 19, fontWeight: 600, color: p.inkStrong }}>
                        新建会话
                      </Text>
                      <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite, numberOfLines: 1 }}>
                        在当前项目拉起 pi 直接干活
                      </Text>
                    </View>
                    <Kbd p={p}>Ctrl N</Kbd>
                  </View>

                  <View
                    role="button"
                    accessible
                    accessibilityLabel="继续最近会话"
                    onPress={() => {
                      if (recent().length > 0) wb.selectSession(recent()[0].id);
                    }}
                    style={{
                      flex: 1,
                      backgroundColor: p.paper,
                      borderWidth: 1,
                      borderColor: p.hairline,
                      borderRadius: 14,
                      borderCurve: "continuous",
                      paddingHorizontal: 15,
                      paddingVertical: 14,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      boxShadow: p.shadowCard,
                      ...SPRING_SOFT,
                    }}
                    hoverStyle={{ borderColor: p.hairlineBold, backgroundColor: p.paper, boxShadow: p.shadowComposer, transform: "translateY(-1px)" }}
                    activeStyle={{ backgroundColor: p.ash }}
                  >
                    <View
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 9,
                        borderCurve: "continuous",
                        backgroundColor: p.ash,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Icon icon={MessageSquare} size={15} style={{ color: p.slate }} />
                    </View>
                    <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
                      <Text style={{ fontSize: 13.5, lineHeight: 19, fontWeight: 600, color: p.inkStrong }}>
                        继续最近会话
                      </Text>
                      <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite, numberOfLines: 1 }}>
                        {recent().length > 0 ? recent()[0].title : "当前项目还没有会话"}
                      </Text>
                    </View>
                    <Icon icon={ArrowRight} size={14} style={{ color: p.mist }} />
                  </View>
                </View>

                {/* 最近会话 */}
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.7, color: p.mist }}>
                      最近会话
                    </Text>
                    <Text style={{ fontSize: 11, lineHeight: 14, color: p.mist }}>
                      共 {wb.sessionTotal()} 条 · 全部会话在左侧按日期排列
                    </Text>
                  </View>
                  <View
                    style={{
                      backgroundColor: p.paper,
                      borderWidth: 1,
                      borderColor: p.hairline,
                      borderRadius: 14,
                      borderCurve: "continuous",
                      boxShadow: p.shadowCard,
                      overflow: "hidden",
                    }}
                  >
                    <If
                      when={recent().length > 0}
                      else={
                        <View style={{ paddingHorizontal: 14, paddingVertical: 16 }}>
                          <Text style={{ fontSize: 12.5, lineHeight: 19, color: p.graphite }}>
                            {wb.sessionStatus() === "loading"
                              ? "正在读取会话目录…"
                              : "当前项目还没有会话，新建一个开始工作。"}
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
                              accessibilityLabel={`打开会话 ${session().title}`}
                              onPress={() => wb.selectSession(session().id)}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 10,
                                paddingHorizontal: 14,
                                paddingVertical: 10,
                                borderTopWidth: index() === 0 ? 0 : 1,
                                borderTopColor: p.hairline,
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ backgroundColor: p.ashHover }}
                              activeStyle={{ backgroundColor: p.ashActive }}
                            >
                              <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
                                <Text
                                  style={{
                                    fontSize: 13.5,
                                    lineHeight: 19,
                                    fontWeight: 500,
                                    color: p.charcoal,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {session().title}
                                </Text>
                                <Text style={{ fontSize: 11, lineHeight: 15, color: p.mist, numberOfLines: 1 }}>
                                  {session().model || "默认模型"}
                                  {session().provider ? ` · ${session().provider}` : ""}
                                </Text>
                              </View>
                              <If when={session().source !== "pi"}>
                                <Pill p={p} tone="outline" mono>
                                  {session().source}
                                </Pill>
                              </If>
                              <Text style={{ fontSize: 11, lineHeight: 15, color: p.mist, flexShrink: 0 }}>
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
  const backendLabel = () =>
    wb.settings()?.settings.acpEnabled &&
    wb.settings()?.settings.defaultBackend === "acp" &&
    !!wb.settings()?.settings.defaultAcpToolId
      ? "ACP 工具"
      : "pi";
  const project = wb.selectedProject;
  const preparing = wb.chat.preparing;
  const error = wb.chat.error;
  const enter = createMotion({ enter: "fadeInUp", duration: 360, easing: [0.2, 0.8, 0.2, 1] });
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <Scroll style={{ flex: 1, minHeight: 0 }}>
        <View style={{ width: "100%", alignItems: "center", paddingHorizontal: 28, paddingTop: 124, paddingBottom: 36 }}>
          <View style={{ width: "100%", maxWidth: 720, gap: 32, ...enter.style }}>
            {/* 社论风居首引导：克制、呼吸感、与下方 Composer 构成一体焦点 */}
            <View style={{ alignItems: "center", gap: 11 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 12,
                  paddingVertical: 4.5,
                  borderRadius: 999,
                  backgroundColor: p.ash,
                }}
              >
                <Dot
                  color={preparing() ? p.info : error() ? p.danger : p.success}
                  size={6}
                  pulse={preparing()}
                />
                <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: error() && !preparing() ? p.danger : p.slate, fontFamily: FONT_SANS }}>
                  {project() ? `${project()?.name} · ` : ""}
                  {preparing()
                    ? "正在准备会话运行时…"
                    : error()
                      ? `${backendLabel()} 启动失败`
                      : `${backendLabel()} 就绪，可读写文件、执行命令`}
                </Text>
              </View>

              <Text
                style={{
                  fontSize: 30,
                  lineHeight: 38,
                  fontWeight: 600,
                  letterSpacing: -0.5,
                  fontFamily: FONT_SERIF,
                  color: p.inkStrong,
                  textAlign: "center",
                }}
              >
                开始一个新会话
              </Text>

              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 }}>
                <Text style={{ fontSize: 13, lineHeight: 19, color: p.graphite, fontFamily: FONT_SANS }}>
                  {backendLabel()} 会在
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    lineHeight: 18,
                    color: p.slate,
                    fontFamily: FONT_MONO,
                    paddingHorizontal: 7,
                    paddingVertical: 1.5,
                    borderRadius: 6,
                    borderCurve: "continuous",
                    backgroundColor: p.ash,
                    numberOfLines: 1,
                  }}
                >
                  {project()?.path ? tailPath(project()?.path ?? "", 2) : "当前目录"}
                </Text>
                <Text style={{ fontSize: 13, lineHeight: 19, color: p.graphite, fontFamily: FONT_SANS }}>
                  里工作。
                </Text>
              </View>
            </View>

            <If when={preparing()}>
              {() => (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    backgroundColor: p.paper,
                    borderWidth: 1,
                    borderColor: p.hairline,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                  }}
                >
                  <Spinner p={p} size={14} />
                  <Text style={{ fontSize: 12, lineHeight: 17, color: p.graphite }}>
                    正在启动 {backendLabel()} 会话运行时…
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
                    gap: 8,
                    backgroundColor: p.dangerBg,
                    borderRadius: 10,
                    borderCurve: "continuous",
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                  }}
                >
                  <Icon icon={CircleAlert} size={14} style={{ color: p.danger, marginTop: 2 }} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontSize: 12.5, lineHeight: 18, fontWeight: 500, color: p.danger }}>
                      无法启动 {backendLabel()} 会话
                    </Text>
                    <Text style={{ fontSize: 11.5, lineHeight: 17, color: p.danger }}>
                      {error()}
                    </Text>
                  </View>
                </View>
              )}
            </If>

            <View style={{ gap: 12 }}>
              <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 500, letterSpacing: 0.2, color: p.mist, fontFamily: FONT_SANS, paddingLeft: 2 }}>
                试试这样开场
              </Text>
              <View style={{ flexDirection: "row", gap: 12 }}>
                <Each of={SUGGESTIONS} key={(item) => item.title}>
                  {(item) => (
                    <View
                      role="button"
                      accessible
                      accessibilityLabel={item().title}
                      onPress={() => wb.draft.set(item().prompt)}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        backgroundColor: p.paper,
                        borderWidth: 1,
                        borderColor: p.hairline,
                        borderRadius: 14,
                        borderCurve: "continuous",
                        paddingHorizontal: 16,
                        paddingVertical: 15,
                        gap: 12,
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
                      <View style={{ gap: 4 }}>
                        <Text style={{ fontSize: 13.5, lineHeight: 19, fontWeight: 600, letterSpacing: -0.1, color: p.inkStrong, fontFamily: FONT_SANS }}>
                          {item().title}
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 17, fontWeight: 400, color: p.graphite, fontFamily: FONT_SANS }}>
                          {item().hint}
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

function permissionOptionLabel(option: PermissionOption): string {
  const kind = (option.kind ?? "").toLowerCase().replace(/-/g, "_");
  if (kind.includes("allow_always") || kind.includes("always_allow")) return "始终允许";
  if (kind.includes("allow_once")) return "允许本次";
  if (kind.includes("reject_always") || kind.includes("always_reject")) return "始终拒绝";
  if (kind.includes("reject_once")) return "拒绝";
  if (kind.includes("allow") || kind.includes("approve")) return option.name || "允许";
  if (kind.includes("reject") || kind.includes("deny")) return option.name || "拒绝";
  return option.name || "确认";
}

function permissionOptionIsReject(option: PermissionOption): boolean {
  const kind = (option.kind ?? "").toLowerCase();
  return kind.includes("reject") || kind.includes("deny");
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
          <View style={{ paddingHorizontal: 24, paddingBottom: 8, alignItems: "center" }}>
            <View
              style={{
                width: "100%",
                maxWidth: 780,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: p.warningBorder,
                backgroundColor: p.warningBg,
                paddingHorizontal: 14,
                paddingVertical: 11,
                gap: 9,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon icon={CircleAlert} size={14} style={{ color: p.warning }} />
                <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, color: p.warning }}>
                  需要你的确认{req.toolName ? ` · ${req.toolName}` : ""}
                </Text>
              </View>
              <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: 500, color: p.inkStrong }}>
                {req.title}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <Text style={{ flex: 1, fontSize: 11, lineHeight: 14, color: p.graphite }}>
                  ACP 代理已暂停执行，选择后继续。
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Each of={req.options} key={(opt) => opt.optionId}>
                    {(opt) => {
                      const option = opt();
                      const reject = permissionOptionIsReject(option);
                      return (
                        <View
                          role="button"
                          focusable
                          accessible
                          accessibilityLabel={permissionOptionLabel(option)}
                          onPress={() => {
                            if (!sending()) void wb.respondPermission(option.optionId);
                          }}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: reject ? p.hairlineStrong : p.accent,
                            backgroundColor: reject ? p.paper : p.accent,
                            opacity: sending() ? 0.55 : 1,
                          }}
                          hoverStyle={{ opacity: sending() ? 0.55 : 0.86 }}
                        >
                          <Text
                            style={{
                              fontSize: 12,
                              lineHeight: 16,
                              fontWeight: 500,
                              color: reject ? p.danger : p.paper,
                            }}
                          >
                            {permissionOptionLabel(option)}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                  <If when={sending()}>
                    {() => <Spinner p={p} color={p.graphite} size={11} />}
                  </If>
                </View>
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
      accessibilityLabel={props.label}
      tooltip={tip(p, props.tipText)}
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
    if (!props.query().trim()) return "输入关键词";
    if (props.total() === 0) return "无匹配";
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
      }}
    >
      <View
        style={{
          height: 46,
          width: "100%",
          maxWidth: 780,
          alignSelf: "center",
          paddingHorizontal: 24,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        }}
      >
        <View
          style={{
            width: 300,
            height: 32,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 9,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: p.hairlineStrong,
            backgroundColor: p.paper,
          }}
        >
          <Icon icon={Search} size={13} style={{ color: p.mist, flexShrink: 0 }} />
          <Input
            autoFocus
            accessibilityLabel="会话内搜索"
            value={props.query()}
            onChange={({ value }) => props.onQuery(value)}
            onSubmit={props.onNext}
            placeholder="在当前会话中查找…"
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
                accessibilityLabel="清空搜索关键词"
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
          label="上一个搜索匹配"
          tipText="上一个匹配"
          disabled={empty()}
          onPress={props.onPrev}
        />
        <FindNavButton
          p={p}
          icon={ChevronDown}
          label="下一个搜索匹配"
          tipText="下一个匹配（Enter）"
          disabled={empty()}
          onPress={props.onNext}
        />
        <FindNavButton
          p={p}
          icon={X}
          label="关闭会话内搜索"
          tipText="关闭搜索（Ctrl+F）"
          onPress={props.onClose}
        />
        <If when={props.partialHistory}>
          <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}>
            仅搜索已加载消息
          </Text>
        </If>
      </View>
    </View>
  );
}

export function ChatView(props: { wb: Workbench; p: Palette; scheme: "light" | "dark" }) {
  const wb = props.wb;
  const p = props.p;
  const scheme = props.scheme;
  const session = wb.selectedSession;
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
  const project = () => (view() === "session" ? sessionOwner() ?? wb.selectedProject() : wb.selectedProject());
  const gitStatus = wb.git.status;
  const now = Date.now();

  const canChat = () =>
    view() === "session" &&
    !!session() &&
    sessionOwnerReady() &&
    ((session()?.backend === "pi" || session()?.source === "pi") && !!session()?.filePath ||
      (session()?.backend === "acp" && !!session()?.acpResumable));

  // 非 pi 直连会话：可只读浏览历史（ACP 归档 / DSH 索引 / 项目不在工作区等），但不能续聊。
  const readOnly = () => view() === "session" && !!session() && !canChat();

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
  const findMatches = computed(() => {
    const q = findQuery().trim().toLowerCase();
    if (!q) return [] as UiMessage[];
    return wb
      .timeline()
      .filter(
        (message) => message.kind !== "notice" && searchableMessageText(message).toLowerCase().includes(q),
      );
  });
  const activeMatchId = computed(() => {
    if (!wb.chatSearchOpen() || !findQuery().trim()) return null;
    const matches = findMatches();
    if (matches.length === 0) return null;
    return matches[Math.min(findIndex(), matches.length - 1)]?.id ?? null;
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

  const title = () =>
    view() === "session"
      ? session()?.title || "会话"
      : view() === "new"
        ? "新会话"
        : project()
          ? "项目总览"
          : "PiDeck";

  const subtitle = () => {
    if (view() === "session") {
      const ses = session();
      const backend = ses?.backend && ses.backend !== "pi" && ses.backend !== ses.source ? ` · ${ses.backend}` : "";
      const updated = ses ? ` · 更新于 ${relTime(ses.updatedAt, now)}` : "";
      return `${project()?.name ?? "未归属项目"} · ${ses?.source ?? "pi"}${backend}${updated}`;
    }
    return view() === "new"
      ? (wb.settings()?.settings.acpEnabled &&
        wb.settings()?.settings.defaultBackend === "acp" &&
        !!wb.settings()?.settings.defaultAcpToolId
          ? `${project()?.name ?? "未选择项目"} · 新 ACP 会话`
          : `${project()?.name ?? "未选择项目"} · 新 pi 会话`)
      : project()
        ? "会话、文件与 Git"
        : "选择一个项目开始";
  };

  const streaming = wb.chat.streaming;
  const preparing = wb.chat.preparing;
  const chatError = wb.chat.error;
  const headerActive = () => !readOnly() && (streaming() || preparing() || wb.chat.sending());
  const headerError = () => !readOnly() && !!chatError();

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
      {/* 会话头部：与右侧抽屉 48px 对齐，去重去噪、轻盈克制 */}
      <View
        style={{
          height: 48,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: 20,
          borderBottomWidth: 1,
          borderBottomColor: p.hairline,
          backgroundColor: p.canvas,
        }}
      >
        <Icon
          icon={view() === "session" ? MessageSquare : view() === "new" ? Sparkles : FolderOpen}
          size={14.5}
          style={{ color: view() === "new" ? p.brand : p.graphite, flexShrink: 0 }}
        />

        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            style={{
              fontSize: 14,
              lineHeight: 19,
              fontWeight: 600,
              letterSpacing: -0.15,
              color: p.inkStrong,
              fontFamily: FONT_SANS,
              numberOfLines: 1,
              flexShrink: 1,
            }}
          >
            {title()}
          </Text>
          <If
            when={view() === "session" && !!session()}
            else={
              <Text style={{ fontSize: 12, lineHeight: 16, color: p.mist, numberOfLines: 1, flexShrink: 1 }}>
                · {subtitle()}
              </Text>
            }
          >
            {() => {
              const ses = () => session() as NonNullable<ReturnType<typeof session>>;
              return (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, flexShrink: 1 }}>
                  <Text style={{ fontSize: 12, lineHeight: 16, color: p.mist, numberOfLines: 1, maxWidth: 140 }}>
                    · {view() === "session" && !!session() ? sessionOwner()?.name ?? "未归属项目" : project()?.name ?? "工作区"}
                  </Text>
                  <View
                    style={{
                      paddingHorizontal: 5,
                      paddingVertical: 1,
                      borderRadius: 4,
                      borderCurve: "continuous",
                      backgroundColor: p.ash,
                      flexShrink: 0,
                    }}
                  >
                    <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 500, color: p.graphite, fontFamily: FONT_MONO }}>
                      {ses().source || "pi"}
                    </Text>
                  </View>
                  <If when={!!ses().pinned}>
                    {() => <Icon icon={Pin} size={11} style={{ color: p.graphite, flexShrink: 0 }} />}
                  </If>
                  <If when={readOnly()}>
                    {() => (
                      <Pill p={p} tone="warning">
                        只读
                      </Pill>
                    )}
                  </If>
                  <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.mist, numberOfLines: 1 }}>
                    更新于 {relTime(ses().updatedAt, now)}
                  </Text>
                </View>
              );
            }}
          </If>
        </View>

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
                gap: 5,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 7,
                borderCurve: "continuous",
                backgroundColor: p.ash,
                maxWidth: 180,
                flexShrink: 0,
                ...EASE_OUT,
              }}
              hoverStyle={{ backgroundColor: p.ashHover }}
              activeStyle={{ backgroundColor: p.ashActive }}
            >
              <Icon icon={GitBranch} size={12} style={{ color: p.graphite }} />
              <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.slate, numberOfLines: 1 }}>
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

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: 999,
            backgroundColor: headerActive()
              ? p.accentSoft
              : headerError()
                ? p.dangerBg
                : "transparent",
            flexShrink: 0,
          }}
        >
          <If when={headerActive()}>
            {() => <Spinner p={p} color={streaming() ? p.info : p.graphite} size={11} />}
          </If>
          <If when={!headerActive()}>
            {() => (
              <Dot
                color={readOnly() ? p.mist : headerError() ? p.danger : view() === "home" ? p.mist : p.success}
                size={6}
              />
            )}
          </If>
          <Text
            style={{
              fontSize: 11,
              lineHeight: 14,
              fontWeight: 500,
              color: headerActive() && streaming() ? p.info : headerError() ? p.danger : p.graphite,
            }}
          >
            {readOnly()
              ? "只读"
              : headerActive()
                ? streaming()
                  ? "运行中"
                  : preparing()
                    ? "启动中"
                    : "发送中"
                : headerError()
                  ? "出错"
                  : view() === "home"
                    ? "待命"
                    : "就绪"}
          </Text>
        </View>

        <If when={view() === "session" && !!session()}>
          {() => {
            const ses = () => session() as NonNullable<ReturnType<typeof session>>;
            const canCopy = () =>
              ses().backend === "pi" &&
              ses().source === "pi" &&
              ses().provider !== "imported" &&
              !!ses().filePath &&
              !!sessionOwner() &&
              sessionOwner()?.exists !== false;
            const hasFile = () => !!(ses().filePath || ses().archivePath);
            const actionBusy = (kind: "copy" | "export") => {
              const current = wb.sessionAction();
              return current?.sessionId === ses().id && current.kind === kind;
            };
            return (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 0,
                  flexShrink: 0,
                }}
              >
                <HeaderAction
                  p={p}
                  icon={Search}
                  label="在会话中查找"
                  onPress={() => wb.chatSearchOpen.set(!wb.chatSearchOpen())}
                />
                <HeaderAction
                  p={p}
                  icon={CopyPlus}
                  label="复制会话"
                  disabled={!canCopy() || !!wb.sessionAction()}
                  busy={actionBusy("copy")}
                  onPress={() => void wb.copySession(ses())}
                />
                <HeaderAction
                  p={p}
                  icon={FileDown}
                  label="导出会话 HTML"
                  disabled={!hasFile() || !!wb.sessionAction()}
                  busy={actionBusy("export")}
                  onPress={() => void wb.exportSession(ses())}
                />
                <View style={{ width: 1, height: 14, backgroundColor: p.hairline, marginHorizontal: 2 }} />
                <HeaderAction
                  p={p}
                  icon={Pencil}
                  label="重命名会话"
                  onPress={() => wb.openSessionDialog("rename", ses())}
                />
                <HeaderAction
                  p={p}
                  icon={Archive}
                  label="归档会话"
                  onPress={() => void wb.archiveSession(ses(), true)}
                />
                <HeaderAction
                  p={p}
                  icon={Trash2}
                  label="删除会话"
                  onPress={() => wb.openSessionDialog("delete", ses())}
                />
              </View>
            );
          }}
        </If>
      </View>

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
      <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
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
                else={<Timeline wb={wb} p={p} activeMatchId={activeMatchId} readOnly={readOnly()} />}
              >
                {() => <NewSessionHero wb={wb} p={p} />}
              </If>
              <If
                when={readOnly()}
              >
                {() => (
                  <View style={{ alignItems: "center", paddingBottom: 8, paddingHorizontal: 24 }}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 999,
                        backgroundColor: p.ash,
                      }}
                    >
                      <Icon icon={Archive} size={12} style={{ color: p.graphite }} />
                      <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>
                        {readOnlyLabel()}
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