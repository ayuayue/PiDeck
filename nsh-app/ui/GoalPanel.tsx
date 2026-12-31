import { tr } from './i18n';
import { dialogAnimation } from "./plugins/motion";
import { cleanup, effect, Scroll, signal, Text, View } from "nsh";
import { Dialog, Input } from "nsh/base";
import { Icon } from "./icon";
import {
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  Clock,
  Flag,
  History,
  ListTodo,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Target,
  Trash2,
  X,
} from "nsh-icon-lucide";
import {
  computeGoalProgress,
  DEFAULT_GOAL_MAX_TURNS,
  formatStepsText,
  GOAL_MAX_TURN_PRESETS,
  goalElapsedMs,
  goalStatusLabel,
  parseStepsText,
  type GoalHistoryKind,
  type GoalStatus,
  type SessionGoal,
} from "./goalMode";
import type { Palette } from "./theme";
import {
  EASE_OUT,
  FONT_MONO,
  FONT_SANS,
  formatClock,
  formatDuration,
  RADIUS,
  GAP,
  SPACE,
  TABULAR_NUMS,
  TYPE,
} from "./theme";
import type { Workbench } from "./workbench";
import { IconButton, Spinner, tip } from "./widgets";

interface StatusTone {
  fg: string;
  bg: string;
  border: string;
  bar: string;
  icon: string;
}

export function goalStatusTone(p: Palette, status: GoalStatus): StatusTone {
  switch (status) {
    case "active":
      return {
        fg: p.brand,
        bg: p.brandSoft,
        border: p.brandBorder,
        bar: p.brand,
        icon: Target,
      };
    case "completed":
      return {
        fg: p.success,
        bg: p.successBg,
        border: "rgba(21,128,61,0.24)",
        bar: p.success,
        icon: CircleCheck,
      };
    case "blocked":
      return {
        fg: p.warning,
        bg: p.warningBg,
        border: p.warningBorder,
        bar: p.warning,
        icon: CircleAlert,
      };
    case "limit_reached":
      return {
        fg: p.warning,
        bg: p.warningBg,
        border: p.warningBorder,
        bar: p.warning,
        icon: Flag,
      };
    case "paused":
    default:
      return {
        fg: p.graphite,
        bg: p.ash,
        border: p.hairlineStrong,
        bar: p.graphite,
        icon: Pause,
      };
  }
}

function historyKindLabel(kind: GoalHistoryKind): string {
  switch (kind) {
    case "started":
      return "启动";
    case "turn":
      return "推进";
    case "paused":
      return "暂停";
    case "resumed":
      return "继续";
    case "blocked":
      return "阻塞";
    case "restarted":
      return "重启";
    case "completed":
      return "完成";
    case "limit_reached":
      return "上限";
    case "edited":
      return "编辑";
    default:
      return "记录";
  }
}

function CompactActionButton(props: {
  p: Palette;
  icon: string;
  label?: string;
  tooltip?: string;
  accessibilityLabel?: string;
  tone?: "default" | "brand" | "success" | "warning" | "danger";
  disabled?: boolean;
  onPress: () => void;
}) {
  const p = props.p;
  const tone = props.tone ?? "default";
  const fg =
    tone === "brand"
      ? p.brand
      : tone === "success"
        ? p.success
        : tone === "warning"
          ? p.warning
          : tone === "danger"
            ? p.danger
            : p.charcoal;
  const bg =
    tone === "brand"
      ? p.brandSoft
      : tone === "success"
        ? p.successBg
        : tone === "warning"
          ? p.warningBg
          : tone === "danger"
            ? p.dangerBg
            : p.ash;
  const border =
    tone === "brand"
      ? p.brandBorder
      : tone === "warning"
        ? p.warningBorder
        : "transparent";

  return (
    <View
      role="button"
      accessible
      accessibilityLabel={tr(props.accessibilityLabel ?? props.label ?? props.tooltip ?? '')}
      tooltip={props.tooltip ? tip(p, tr(props.tooltip)) : undefined}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        height: 24,
        paddingHorizontal: props.label ? SPACE.sm : SPACE.xs,
        borderRadius: 6,
        borderCurve: "continuous",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: GAP.tight,
        backgroundColor: bg,
        borderWidth: border === "transparent" ? 0 : 1,
        borderColor: border,
        opacity: props.disabled ? 0.5 : 1,
        flexShrink: 0,
        ...EASE_OUT,
      }}
      hoverStyle={props.disabled ? undefined : { opacity: 0.88 }}
      activeStyle={props.disabled ? undefined : { opacity: 0.76 }}
    >
      <Icon icon={props.icon} size={12} style={{ color: fg, flexShrink: 0 }} />
      <If when={!!props.label}>
        <Text
          style={{
            fontSize: 11,
            lineHeight: 14,
            fontWeight: 600,
            color: fg,
            fontFamily: FONT_SANS,
          }}
        >
          {tr(props.label ?? '')}
        </Text>
      </If>
    </View>
  );
}

/**
 * 侧边栏与标签栏中使用的轻量目标状态微标。
 */
export function GoalSessionBadge(props: { goal: SessionGoal; p: Palette; compact?: boolean }) {
  const p = props.p;
  const tone = () => goalStatusTone(p, props.goal.status);
  const summaryText = () => {
    const goal = props.goal;
    const progress = computeGoalProgress(goal);
    return [
      tr('目标：%{goal}', { goal: goal.goal }),
      goalStatusLabel(goal.status),
      progress.stepLabel || progress.turnLabel,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  return (
    <View
      testID="goal-session-badge"
      tooltip={tip(p, summaryText())}
      style={{
        width: props.compact ? 16 : 18,
        height: props.compact ? 16 : 18,
        borderRadius: 5,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: tone().bg,
        borderWidth: 1,
        borderColor: tone().border,
        flexShrink: 0,
      }}
    >
      <Icon icon={tone().icon} size={props.compact ? 9.5 : 10.5} style={{ color: tone().fg }} />
    </View>
  );
}

/**
 * 停靠在输入框上方的目标进度条与交互面板。
 */
export function GoalBanner(props: {
  wb: Workbench;
  p: Palette;
  scheme: "light" | "dark";
  disabled?: boolean;
}) {
  const wb = props.wb;
  const p = props.p;
  const expanded = signal(false);
  const historyOpen = signal(false);
  const newStepText = signal("");
  const tickNow = signal(Date.now());

  // 仅当目标处于 active 状态时每秒刷新耗时展示（避免在 effect 内同步写 signal）。
  effect(() => {
    const goal = wb.currentGoal();
    if (!goal || goal.status !== "active") return;
    const timer = setInterval(() => {
      tickNow.set(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  });

  cleanup(() => {
    newStepText.set("");
  });

  const submitNewStep = () => {
    const clean = newStepText().trim();
    if (!clean) return;
    wb.addGoalStep(clean);
    newStepText.set("");
  };

  return (
    <If when={wb.currentGoal() !== null}>
      {() => {
        const goal = () => wb.currentGoal()!;
        const status = () => goal().status;
        const tone = () => goalStatusTone(p, status());
        const progress = () => computeGoalProgress(goal());
        const elapsed = () => {
          tickNow();
          return goalElapsedMs(goal(), Date.now());
        };
        const elapsedText = () => formatDuration(elapsed()) || "0s";
        const barPercent = () => {
          const prog = progress();
          if (prog.indeterminate) return 28;
          return Math.max(0, Math.min(100, prog.percent));
        };
        const reversedHistory = () => [...goal().history].reverse();

        return (
          <View
            testID="goal-banner"
            style={{
              backgroundColor: p.paper,
              borderWidth: 1,
              borderColor:
                status() === "active"
                  ? tone().border
                  : status() === "blocked" || status() === "limit_reached"
                    ? p.warningBorder
                    : p.hairlineStrong,
              borderRadius: RADIUS.card,
              borderCurve: "continuous",
              boxShadow: p.shadowCard,
              overflow: "hidden",
              ...EASE_OUT,
            }}
          >
            {/* 顶部主行：状态徽章 + 目标标题 + 指标 + 快捷控制 */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.group,
                paddingHorizontal: SPACE.md,
                paddingTop: SPACE.sm,
                paddingBottom: SPACE.sm,
              }}
            >
              {/* 状态徽章 */}
              <View
                testID="goal-status-badge"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.tight,
                  paddingHorizontal: SPACE.sm,
                  paddingVertical: SPACE.xs,
                  borderRadius: RADIUS.pill,
                  backgroundColor: tone().bg,
                  borderWidth: 1,
                  borderColor: tone().border,
                  flexShrink: 0,
                }}
              >
                <If
                  when={status() === "active"}
                  else={<Icon icon={tone().icon} size={11} style={{ color: tone().fg, flexShrink: 0 }} />}
                >
                  {() => <Spinner p={p} size={11} color={tone().fg} />}
                </If>
                <Text
                  style={{
                    fontSize: TYPE.micro,
                    lineHeight: 14,
                    fontWeight: 600,
                    color: tone().fg,
                    fontFamily: FONT_SANS,
                  }}
                >
                  {goalStatusLabel(status())}
                </Text>
              </View>

              {/* 目标标题 + 折叠切换 */}
              <View
                role="button"
                accessible
                accessibilityLabel={tr("切换目标详情")}
                onPress={() => expanded.set(!expanded())}
                style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.tight }}
              >
                <Text
                  testID="goal-title-text"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 12.5,
                    lineHeight: 17,
                    fontWeight: 600,
                    color: p.inkStrong,
                    fontFamily: FONT_SANS,
                    numberOfLines: 1,
                  }}
                >
                  {goal().goal}
                </Text>
              </View>

              {/* 进度与耗时指标 */}
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 0 }}>
                <If when={progress().totalSteps > 0}>
                  {() => (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                      <Icon icon={ListTodo} size={11} style={{ color: p.graphite }} />
                      <Text
                        testID="goal-step-counter"
                        style={{
                          fontSize: TYPE.micro,
                          lineHeight: 14,
                          color: p.slate,
                          fontFamily: FONT_MONO,
                          fontVariant: TABULAR_NUMS,
                        }}
                      >
                        {progress().doneSteps}/{progress().totalSteps}
                      </Text>
                    </View>
                  )}
                </If>
                <Text
                  testID="goal-turn-counter"
                  style={{
                    fontSize: TYPE.micro,
                    lineHeight: 14,
                    color: p.graphite,
                    fontFamily: FONT_MONO,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {progress().turnLabel}
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                  <Icon icon={Clock} size={10.5} style={{ color: p.mist }} />
                  <Text
                    style={{
                      fontSize: TYPE.micro,
                      lineHeight: 14,
                      color: p.mist,
                      fontFamily: FONT_MONO,
                      fontVariant: TABULAR_NUMS,
                    }}
                  >
                    {elapsedText()}
                  </Text>
                </View>
              </View>

              {/* 快捷操作区 */}
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
                <If when={status() === "active"}>
                  {() => (
                    <CompactActionButton
                      p={p}
                      icon={Pause}
                      label={tr("暂停")}
                      tooltip={tr("暂停自动推进")}
                      accessibilityLabel={tr("暂停目标")}
                      disabled={props.disabled}
                      onPress={() => void wb.pauseGoal()}
                    />
                  )}
                </If>
                <If when={status() === "paused" || status() === "blocked"}>
                  {() => (
                    <CompactActionButton
                      p={p}
                      icon={Play}
                      label={tr("继续")}
                      tooltip={status() === "blocked" ? "忽略阻塞并继续推进" : "恢复目标推进"}
                      accessibilityLabel={tr("继续目标")}
                      tone="brand"
                      disabled={props.disabled}
                      onPress={() => void wb.resumeGoal()}
                    />
                  )}
                </If>
                <If when={status() === "limit_reached"}>
                  {() => (
                    <CompactActionButton
                      p={p}
                      icon={Play}
                      label={tr("+5 轮")}
                      tooltip={tr("追加 5 轮上限并继续推进")}
                      accessibilityLabel={tr("追加5轮并继续")}
                      tone="brand"
                      disabled={props.disabled}
                      onPress={() => void wb.resumeGoal(5)}
                    />
                  )}
                </If>
                <If when={status() !== "completed"}>
                  {() => (
                    <CompactActionButton
                      p={p}
                      icon={Check}
                      tooltip={tr("标记目标已完成并结束")}
                      accessibilityLabel={tr("标记目标已完成")}
                      tone="success"
                      disabled={props.disabled}
                      onPress={() => void wb.completeGoal()}
                    />
                  )}
                </If>
                <If when={status() !== "active"}>
                  {() => (
                    <CompactActionButton
                      p={p}
                      icon={RotateCcw}
                      tooltip={tr("重置轮数与步骤并重新开始")}
                      accessibilityLabel={tr("重新开始目标")}
                      disabled={props.disabled}
                      onPress={() => void wb.restartGoal()}
                    />
                  )}
                </If>
                <IconButton
                  p={p}
                  icon={Pencil}
                  size={24}
                  iconSize={12}
                  tooltip={tr("编辑目标与步骤")}
                  accessibilityLabel={tr("编辑目标")}
                  onPress={() => wb.openGoalDialog("edit")}
                />
                <IconButton
                  p={p}
                  icon={expanded() ? ChevronUp : ChevronDown}
                  size={24}
                  iconSize={13}
                  tooltip={expanded() ? "收起目标详情" : "展开目标详情与步骤"}
                  accessibilityLabel={expanded() ? "收起目标详情" : "展开目标详情"}
                  onPress={() => expanded.set(!expanded())}
                />
                <IconButton
                  p={p}
                  icon={X}
                  size={24}
                  iconSize={12}
                  tooltip={tr("清除当前目标")}
                  accessibilityLabel={tr("清除目标")}
                  onPress={() => void wb.clearGoal()}
                />
              </View>
            </View>

            {/* 细长进度条 */}
            <View
              style={{
                height: 3,
                width: "100%",
                backgroundColor: p.ash,
                overflow: "hidden",
              }}
            >
              <View
                testID="goal-progress-fill"
                style={{
                  height: "100%",
                  width: `${barPercent()}%`,
                  backgroundColor: tone().bar,
                  borderRadius: 999,
                  ...EASE_OUT,
                }}
              />
            </View>

            {/* 折叠态下也显示的重点提示（阻塞 / 完成 / 达到上限 / 最新进度摘要） */}
            <If when={status() === "blocked"}>
              {() => (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    gap: GAP.related,
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                    backgroundColor: p.warningBg,
                    borderTopWidth: 1,
                    borderTopColor: p.warningBorder,
                  }}
                >
                  <Icon icon={CircleAlert} size={13} style={{ color: p.warning, flexShrink: 0 }} />
                  <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                    <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: 500, color: p.warning }}>
                      {goal().blockedReason || tr("助手需要你的进一步说明或决策")}
                    </Text>
                    <Text style={{ fontSize: TYPE.micro, lineHeight: 15, color: p.slate }}>
                      {tr('直接在下方回复即可自动恢复推进，或点击右上角「继续」重试。')}
                    </Text>
                  </View>
                </View>
              )}
            </If>

            <If when={status() === "completed"}>
              {() => (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.related,
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                    backgroundColor: p.successBg,
                    borderTopWidth: 1,
                    borderTopColor: "rgba(21,128,61,0.18)",
                  }}
                >
                  <Icon icon={CircleCheck} size={13} style={{ color: p.success, flexShrink: 0 }} />
                  <Text
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: TYPE.caption,
                      lineHeight: 16,
                      color: p.success,
                      fontWeight: 500,
                      numberOfLines: expanded() ? 0 : 2,
                    }}
                  >
                    {goal().completionSummary || tr("目标已完成，自动推进已结束。")}
                  </Text>
                </View>
              )}
            </If>

            <If when={status() === "limit_reached"}>
              {() => (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.related,
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                    backgroundColor: p.warningBg,
                    borderTopWidth: 1,
                    borderTopColor: p.warningBorder,
                  }}
                >
                  <Icon icon={Flag} size={13} style={{ color: p.warning, flexShrink: 0 }} />
                  <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.caption, lineHeight: 16, color: p.warning }}>
                    {tr('已达到最大轮数上限（%{turns}/%{max} 轮），已自动暂停。可点击「+5 轮」继续或手动标记完成。', { turns: goal().turns, max: goal().maxTurns })}
                  </Text>
                </View>
              )}
            </If>

            <If
              when={
                !expanded() &&
                (status() === "active" || status() === "paused") &&
                !!goal().progressNote
              }
            >
              {() => (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.related,
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                    backgroundColor: p.canvasRaised,
                    borderTopWidth: 1,
                    borderTopColor: p.hairline,
                  }}
                >
                  <Text
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: TYPE.micro,
                      lineHeight: 15,
                      color: p.graphite,
                      numberOfLines: 1,
                    }}
                  >
                    {tr('最新进展：%{note}', { note: goal().progressNote ?? '' })}
                  </Text>
                  <Text
                    style={{
                      fontSize: TYPE.micro,
                      lineHeight: 15,
                      color: p.mist,
                      fontFamily: FONT_MONO,
                      fontVariant: TABULAR_NUMS,
                      flexShrink: 0,
                    }}
                  >
                    {progress().indeterminate ? "" : `${progress().percent}%`}
                  </Text>
                </View>
              )}
            </If>

            {/* 展开详情区：完整目标、验收标准、交互式步骤列表、执行记录 */}
            <If when={expanded()}>
              {() => (
                <View
                  testID="goal-details"
                  style={{
                    paddingHorizontal: SPACE.md,
                    paddingVertical: SPACE.sm,
                    gap: GAP.group,
                    backgroundColor: p.canvasRaised,
                    borderTopWidth: 1,
                    borderTopColor: p.hairline,
                  }}
                >
                  {/* 目标与验收标准 */}
                  <View style={{ gap: GAP.tight }}>
                    <Text style={{ fontSize: TYPE.caption, lineHeight: 17, color: p.ink, fontWeight: 500 }}>
                      {goal().goal}
                    </Text>
                    <If when={!!goal().criteria}>
                      {() => (
                        <Text style={{ fontSize: TYPE.micro, lineHeight: 16, color: p.slate }}>
                          {tr('验收标准：%{criteria}', { criteria: goal().criteria ?? '' })}
                        </Text>
                      )}
                    </If>
                    <If when={!!goal().progressNote}>
                      {() => (
                        <Text style={{ fontSize: TYPE.micro, lineHeight: 16, color: p.graphite }}>
                          {tr('当前进展：%{note}', { note: goal().progressNote ?? '' })}
                        </Text>
                      )}
                    </If>
                  </View>

                  {/* 步骤清单 */}
                  <View style={{ gap: GAP.related }}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                        <Icon icon={ListTodo} size={12} style={{ color: p.graphite }} />
                        <Text style={{ fontSize: TYPE.micro, lineHeight: 14, fontWeight: 600, color: p.slate }}>
                          {tr('步骤进度')}                        </Text>
                        <If when={progress().totalSteps > 0}>
                          {() => (
                            <Text
                              style={{
                                fontSize: TYPE.micro,
                                lineHeight: 14,
                                color: p.mist,
                                fontFamily: FONT_MONO,
                                fontVariant: TABULAR_NUMS,
                              }}
                            >
                              {progress().doneSteps}/{progress().totalSteps}（{progress().percent}%）
                            </Text>
                          )}
                        </If>
                      </View>
                    </View>

                    <If when={goal().steps.length > 0}>
                      {() => (
                        <Scroll style={{ maxHeight: 140 }}>
                          <View style={{ gap: GAP.tight }}>
                            <Each of={goal().steps} key={(step) => step.id}>
                              {(getStep) => (
                                <View
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: GAP.related,
                                    paddingHorizontal: SPACE.xs,
                                    paddingVertical: SPACE.xs,
                                    borderRadius: 6,
                                    backgroundColor: p.paper,
                                    borderWidth: 1,
                                    borderColor: p.hairline,
                                  }}
                                >
                                  <View
                                    role="button"
                                    accessible
                                    accessibilityLabel={tr(getStep().done ? '取消完成步骤 %{step}' : '标记完成步骤 %{step}', { step: getStep().text })}
                                    onPress={() => wb.toggleGoalStep(getStep().id)}
                                    style={{
                                      width: 16,
                                      height: 16,
                                      borderRadius: 4,
                                      borderCurve: "continuous",
                                      alignItems: "center",
                                      justifyContent: "center",
                                      backgroundColor: getStep().done ? p.success : "transparent",
                                      borderWidth: getStep().done ? 0 : 1,
                                      borderColor: p.hairlineBold,
                                      flexShrink: 0,
                                    }}
                                  >
                                    <If when={getStep().done}>
                                      <Icon icon={Check} size={11} style={{ color: p.paper }} />
                                    </If>
                                  </View>
                                  <View
                                    role="button"
                                    accessible
                                    accessibilityLabel={tr('切换步骤 %{step}', { step: getStep().text })}
                                    onPress={() => wb.toggleGoalStep(getStep().id)}
                                    style={{ flex: 1, minWidth: 0 }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: TYPE.caption,
                                        lineHeight: 16,
                                        color: getStep().done ? p.mist : p.charcoal,
                                        textDecorationLine: getStep().done ? "line-through" : "none",
                                      }}
                                    >
                                      {getStep().text}
                                    </Text>
                                  </View>
                                  <IconButton
                                    p={p}
                                    icon={Trash2}
                                    size={20}
                                    iconSize={11}
                                    tooltip={tr("移除步骤")}
                                    accessibilityLabel={tr('移除步骤 %{step}', { step: getStep().text })}
                                    onPress={() => wb.removeGoalStep(getStep().id)}
                                  />
                                </View>
                              )}
                            </Each>
                          </View>
                        </Scroll>
                      )}
                    </If>

                    {/* 内联添加步骤 */}
                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                      <Input
                        value={newStepText()}
                        placeholder={tr("添加新步骤，回车确认…")}
                        accessibilityLabel={tr("添加新目标步骤")}
                        onChange={({ value }) => newStepText.set(value)}
                        onSubmit={submitNewStep}
                        style={{
                          flex: 1,
                          height: 28,
                          paddingHorizontal: SPACE.sm,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: p.hairlineStrong,
                          backgroundColor: p.paper,
                          color: p.inkStrong,
                          placeholderColor: p.mist,
                          caretColor: p.brand,
                          fontSize: TYPE.caption,
                          lineHeight: 16,
                          fontFamily: FONT_SANS,
                        }}
                      />
                      <CompactActionButton
                        p={p}
                        icon={Plus}
                        label={tr("添加")}
                        accessibilityLabel={tr("确认添加步骤")}
                        disabled={!newStepText().trim()}
                        onPress={submitNewStep}
                      />
                    </View>
                  </View>

                  {/* 执行记录（可折叠） */}
                  <If when={goal().history.length > 0}>
                    {() => (
                      <View style={{ gap: GAP.related }}>
                        <View
                          role="button"
                          accessible
                          accessibilityLabel={tr(historyOpen() ? "收起执行记录" : "查看执行记录")}
                          onPress={() => historyOpen.set(!historyOpen())}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: GAP.tight,
                            alignSelf: "flex-start",
                            paddingVertical: SPACE.xs,
                          }}
                        >
                          <Icon icon={History} size={11.5} style={{ color: p.graphite }} />
                          <Text style={{ fontSize: TYPE.micro, lineHeight: 14, color: p.graphite, fontWeight: 500 }}>
                            {tr('执行记录（%{count}）', { count: goal().history.length })}
                          </Text>
                          <Icon
                            icon={historyOpen() ? ChevronUp : ChevronDown}
                            size={11}
                            style={{ color: p.mist }}
                          />
                        </View>
                        <If when={historyOpen()}>
                          {() => (
                            <Scroll style={{ maxHeight: 112 }}>
                              <View style={{ gap: GAP.tight }}>
                                <Each of={reversedHistory()} key={(item, idx) => `${item.at}-${idx}`}>
                                  {(getEntry) => (
                                    <View
                                      style={{
                                        flexDirection: "row",
                                        alignItems: "flex-start",
                                        gap: GAP.related,
                                        paddingHorizontal: SPACE.xs,
                                        paddingVertical: SPACE.xs,
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontSize: 10.5,
                                          lineHeight: 15,
                                          color: p.mist,
                                          fontFamily: FONT_MONO,
                                          fontVariant: TABULAR_NUMS,
                                          flexShrink: 0,
                                        }}
                                      >
                                        {formatClock(getEntry().at)}
                                      </Text>
                                      <Text
                                        style={{
                                          fontSize: 10.5,
                                          lineHeight: 15,
                                          fontWeight: 600,
                                          color: p.slate,
                                          flexShrink: 0,
                                        }}
                                      >
                                        [{tr(historyKindLabel(getEntry().kind))}]
                                      </Text>
                                      <Text
                                        style={{
                                          flex: 1,
                                          minWidth: 0,
                                          fontSize: TYPE.micro,
                                          lineHeight: 15,
                                          color: p.graphite,
                                        }}
                                      >
                                        {getEntry().note}
                                      </Text>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            </Scroll>
                          )}
                        </If>
                      </View>
                    )}
                  </If>
                </View>
              )}
            </If>
          </View>
        );
      }}
    </If>
  );
}

function dialogStyle(p: Palette, width: number) {
  return {
    width,
    alignSelf: "center" as const,
    marginHorizontal: "auto" as const,
    marginVertical: "auto" as const,
    backgroundColor: p.paper,
    borderWidth: 1,
    borderColor: p.hairlineStrong,
    borderRadius: 16,
    borderCurve: "continuous" as const,
    overflow: "hidden" as const,
    boxShadow: p.shadowModal,
  };
}

function fieldInputStyle(p: Palette, height: number) {
  return {
    width: "100%" as const,
    height,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    borderRadius: RADIUS.control,
    borderWidth: 1,
    borderColor: p.hairlineStrong,
    backgroundColor: p.canvasRaised,
    color: p.inkStrong,
    placeholderColor: p.mist,
    caretColor: p.brand,
    fontSize: 13,
    lineHeight: 19,
    fontFamily: FONT_SANS,
  };
}

function DialogButton(props: {
  p: Palette;
  label: string;
  accessibilityLabel?: string;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const p = props.p;
  const bg = props.primary ? p.brand : props.danger ? p.dangerBg : p.paper;
  const fg = props.primary ? p.onBrand : props.danger ? p.danger : p.charcoal;
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={tr(props.accessibilityLabel ?? props.label)}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      hoverStyle={{ opacity: props.disabled ? 0.5 : 0.9 }}
      activeStyle={{ opacity: props.disabled ? 0.5 : 0.8 }}
      style={{
        height: 32,
        paddingHorizontal: SPACE.md,
        borderRadius: RADIUS.control,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: bg,
        borderWidth: props.primary || props.danger ? 0 : 1,
        borderColor: p.hairlineStrong,
        opacity: props.disabled ? 0.5 : 1,
        ...EASE_OUT,
      }}
    >
      <Text style={{ fontSize: 12.5, lineHeight: 16, fontWeight: 600, color: fg, fontFamily: FONT_SANS }}>
        {tr(props.label)}
      </Text>
    </View>
  );
}

/**
 * 创建 / 编辑目标模式对话框。
 */
export function GoalDialog(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const dialog = wb.goalDialog();
  if (!dialog) return null;

  const existing = wb.currentGoal();
  const isEdit = dialog.mode === "edit" && !!existing;
  const goalText = signal(isEdit ? existing!.goal : "");
  const criteriaText = signal(isEdit ? existing!.criteria ?? "" : "");
  const stepsText = signal(isEdit ? formatStepsText(existing!.steps) : "");
  const maxTurns = signal<number>(isEdit ? existing!.maxTurns : DEFAULT_GOAL_MAX_TURNS);
  const startPaused = signal(false);
  const error = signal("");
  const saving = signal(false);

  const close = () => wb.closeGoalDialog();

  const submit = async () => {
    const cleanGoal = goalText().trim();
    if (!cleanGoal) {
      error.set(tr("请先输入清晰的目标描述"));
      return;
    }
    error.set("");
    saving.set(true);
    try {
      if (isEdit && existing) {
        const parsedSteps = parseStepsText(stepsText());
        await wb.updateGoal({
          goal: cleanGoal,
          criteria: criteriaText().trim() || undefined,
          steps: parsedSteps,
          maxTurns: maxTurns(),
        });
      } else {
        const rawSteps = stepsText()
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        await wb.startGoal({
          goal: cleanGoal,
          criteria: criteriaText().trim() || undefined,
          steps: rawSteps.length > 0 ? rawSteps : undefined,
          maxTurns: maxTurns(),
          startPaused: startPaused(),
        });
      }
      close();
    } finally {
      saving.set(false);
    }
  };

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr(isEdit ? "编辑目标模式" : "开启目标模式")}
      backdropStyle={{ backgroundColor: p.overlay }}
      style={dialogStyle(p, 540)}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <View style={{ width: "100%" }}>
        {/* 标题栏 */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.group,
            paddingHorizontal: SPACE.lg,
            paddingTop: SPACE.lg,
            paddingBottom: SPACE.md,
            borderBottomWidth: 1,
            borderBottomColor: p.hairline,
          }}
        >
          <View
            style={{
              width: 30,
              height: 30,
              borderRadius: RADIUS.control,
              borderCurve: "continuous",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: p.brandSoft,
              borderWidth: 1,
              borderColor: p.brandBorder,
            }}
          >
            <Icon icon={Target} size={15} style={{ color: p.brand }} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
            <Text style={{ fontSize: 14, lineHeight: 19, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_SANS }}>
              {tr(isEdit ? "编辑目标" : "开启目标模式")}
            </Text>
            <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.mist, fontFamily: FONT_SANS, numberOfLines: 1 }}>
              {tr('设置目标与验收标准后，助手将自动推进、汇报进度，并在完成时自动结束')}
            </Text>
          </View>
          <IconButton p={p} icon={X} size={26} iconSize={13} tooltip={tr("关闭")} onPress={close} />
        </View>

        {/* 表单主体 */}
        <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, gap: GAP.block }}>
          <View style={{ gap: GAP.tight }}>
            <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: 600, color: p.ink }}>
              {tr('目标描述 *')}            </Text>
            <Input
              multiline
              autoFocus
              value={goalText()}
              placeholder={tr("例如：排查并修复登录态过期问题，补充回归测试并确认全部测试通过")}
              accessibilityLabel={tr("目标描述")}
              onChange={({ value }) => {
                goalText.set(value);
                if (error()) error.set("");
              }}
              style={fieldInputStyle(p, 74)}
            />
          </View>

          <View style={{ gap: GAP.tight }}>
            <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: 600, color: p.ink }}>
              {tr('验收标准（可选）')}            </Text>
            <Input
              multiline
              value={criteriaText()}
              placeholder={tr("例如：类型检查零错误、单测全绿、不引入无关改动")}
              accessibilityLabel={tr("验收标准")}
              onChange={({ value }) => criteriaText.set(value)}
              style={fieldInputStyle(p, 56)}
            />
          </View>

          <View style={{ gap: GAP.tight }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: 600, color: p.ink }}>
                {tr('步骤清单（可选，每行一步）')}              </Text>
              <Text style={{ fontSize: TYPE.micro, lineHeight: 14, color: p.mist }}>
                {tr('支持 [x] 标记已完成；留空将由助手自动拆解')}
              </Text>
            </View>
            <Input
              multiline
              value={stepsText()}
              placeholder={tr("定位根因\n实现修复方案\n运行验证并确认通过")}
              accessibilityLabel={tr("目标步骤清单")}
              onChange={({ value }) => stepsText.set(value)}
              style={{ ...fieldInputStyle(p, 74), fontFamily: FONT_MONO, fontSize: 12 }}
            />
          </View>

          {/* 最大轮数上限 */}
          <View style={{ gap: GAP.related }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ fontSize: TYPE.caption, lineHeight: 16, fontWeight: 600, color: p.ink }}>
                {tr('自动推进轮数上限')}              </Text>
              <Text style={{ fontSize: TYPE.micro, lineHeight: 14, color: p.mist }}>
                {tr('触达上限后自动暂停，可随时追加轮数')}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexWrap: "wrap" }}>
              <Each of={[...GOAL_MAX_TURN_PRESETS]} key={(n) => String(n)}>
                {(getPreset) => {
                  const preset = getPreset();
                  const selected = () => maxTurns() === preset;
                  const label = () => preset === 0 ? tr("不限") : tr('%{count} 轮', { count: preset });
                  return (
                    <View
                      role="button"
                      accessible
                      accessibilityLabel={tr('轮数上限 %{label}', { label: label() })}
                      onPress={() => maxTurns.set(preset)}
                      style={{
                        height: 28,
                        minWidth: 52,
                        paddingHorizontal: SPACE.md,
                        borderRadius: RADIUS.control,
                        borderCurve: "continuous",
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                        backgroundColor: selected() ? p.brandSoft : p.ash,
                        borderWidth: 1,
                        borderColor: selected() ? p.brandBorder : "transparent",
                        ...EASE_OUT,
                      }}
                      hoverStyle={{ backgroundColor: selected() ? p.brandSoft : p.ashHover }}
                    >
                      <Text
                        style={{
                          fontSize: TYPE.caption,
                          lineHeight: 15,
                          fontWeight: selected() ? 600 : 500,
                          color: selected() ? p.brand : p.charcoal,
                          fontFamily: FONT_SANS,
                          numberOfLines: 1,
                        }}
                      >
                        {label()}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          <If when={!isEdit}>
            {() => (
              <View
                role="button"
                accessible
                accessibilityLabel={tr("先保存为暂停状态")}
                onPress={() => startPaused.set(!startPaused())}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: GAP.related,
                  paddingVertical: SPACE.xs,
                  alignSelf: "flex-start",
                }}
              >
                <View
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 4,
                    borderCurve: "continuous",
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: startPaused() ? p.brand : "transparent",
                    borderWidth: startPaused() ? 0 : 1,
                    borderColor: p.hairlineBold,
                  }}
                >
                  <If when={startPaused()}>
                    <Icon icon={Check} size={11} style={{ color: p.onBrand }} />
                  </If>
                </View>
                <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.slate }}>
                  {tr('先保存为暂停状态，稍后手动开始推进')}
                </Text>
              </View>
            )}
          </If>

          <If when={!!error()}>
            {() => (
              <Text style={{ fontSize: TYPE.caption, lineHeight: 16, color: p.danger }}>
                {error()}
              </Text>
            )}
          </If>
        </View>

        {/* 底部操作栏 */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: SPACE.lg,
            paddingVertical: SPACE.md,
            borderTopWidth: 1,
            borderTopColor: p.hairline,
            backgroundColor: p.canvasRaised,
          }}
        >
          <View>
            <If when={isEdit}>
              {() => (
                <DialogButton
                  p={p}
                  label={tr("清除目标")}
                  danger
                  disabled={saving()}
                  onPress={() => {
                    void wb.clearGoal();
                    close();
                  }}
                />
              )}
            </If>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
            <DialogButton p={p} label={tr("取消")} disabled={saving()} onPress={close} />
            <DialogButton
              p={p}
              label={isEdit ? "保存修改" : startPaused() ? "保存为暂停" : "开始推进"}
              primary
              disabled={saving()}
              onPress={() => void submit()}
            />
          </View>
        </View>
      </View>
    </Dialog>
  );
}
