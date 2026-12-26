import { cleanup, computed, effect, linkedSignal, Scroll, signal, Text, View, type JSX, type ScrollRef, type ViewRef } from "nsh";
import { TextView } from "nsh/base";
import { ChatImages } from "./ImageStrip";
import { Icon } from "./icon";
import {
  ArrowDown,
  Bot,
  ChevronRight,
  CircleAlert,
  Copy,
  FileCode,
  FilePenLine,
  FilePlus,
  FileText,
  FolderSearch,
  GitBranch,
  Globe,
  History,
  Lightbulb,
  ListTodo,
  Search,
  Terminal,
  Wrench,
} from "nsh-icon-lucide";
import type { ChatImage, MessageBlock, TextBlock, ThinkingBlock, ToolBlock } from "./api";
import type { Palette } from "./theme";
import { EASE_OUT, FONT_MONO, FONT_SANS, formatDuration } from "./theme";
import type { UiMessage, Workbench } from "./workbench";
import { Spinner, tip } from "./widgets";

function toolMeta(name: string): { icon: any; label: string } {
  const n = (name || "tool").toLowerCase();
  if (["bash", "shell", "exec", "run", "terminal", "execute_command"].some((k) => n.includes(k))) {
    return { icon: Terminal, label: "运行命令" };
  }
  if (["read", "cat", "view_file", "open_file"].some((k) => n.includes(k))) {
    return { icon: FileText, label: "读取文件" };
  }
  if (["write", "create_file"].some((k) => n.includes(k))) {
    return { icon: FilePlus, label: "写入文件" };
  }
  if (["edit", "replace", "patch", "apply_patch", "modify"].some((k) => n.includes(k))) {
    return { icon: FilePenLine, label: "编辑文件" };
  }
  if (["grep", "rg", "search", "find_text"].some((k) => n.includes(k))) {
    return { icon: Search, label: "搜索内容" };
  }
  if (["glob", "find", "ls", "list_dir", "list_files"].some((k) => n.includes(k))) {
    return { icon: FolderSearch, label: "查找文件" };
  }
  if (["web", "fetch", "browse", "http", "url"].some((k) => n.includes(k))) {
    return { icon: Globe, label: "访问网络" };
  }
  if (["todo", "plan", "checklist"].some((k) => n.includes(k))) {
    return { icon: ListTodo, label: "任务清单" };
  }
  if (["task", "agent", "subagent"].some((k) => n.includes(k))) {
    return { icon: Bot, label: "子代理" };
  }
  if (["code", "skill"].some((k) => n.includes(k))) {
    return { icon: FileCode, label: name };
  }
  return { icon: Wrench, label: name };
}

function safeStringify(value: unknown, max = 1400): string {
  if (value === undefined || value === null) return "";
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  return text.length > max ? `${text.slice(0, max)}\n…` : text;
}

const toolResultLabels = {
  expand: "展开工具结果", collapse: "收起工具结果", less: "收起",
  more: (count: number) => `展开全部 ${count} 行`,
  copy: "复制工具结果", copied: "已复制工具结果",
};

function ToolRow(props: { wb: Workbench; p: Palette; block: () => ToolBlock }) {
  const p = props.p;
  const block = props.block;
  const expanded = signal(false);
  const showAll = signal(false);
  const output = () => block().result ?? "";
  const lines = computed(() => output().split(/\r?\n/));
  const preview = () => showAll() || lines().length <= 12 ? output() : `${lines().slice(0, 12).join("\n")}\n…`;
  const meta = () => toolMeta(block().name);
  const done = () => block().done ?? true;
  const failed = () => !!block().isError;
  const running = () => !done();
  const statusColor = () => (failed() ? p.danger : running() ? p.info : p.graphite);

  return (
    <View style={{ gap: 0 }}>
      <View
        role="button"
        accessible
        accessibilityLabel={`${meta().label} ${block().summary ?? ""}`}
        accessibilityState={{ expanded: expanded() }}
        onPress={() => expanded.set(!expanded())}
        style={{
          minHeight: 30,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 4,
          paddingRight: 8,
          paddingVertical: 4,
          marginLeft: -4,
          borderRadius: 7,
          borderCurve: "continuous",
          ...EASE_OUT,
        }}
        hoverStyle={{ backgroundColor: p.ashHover }}
        activeStyle={{ backgroundColor: p.ashActive }}
      >
        <Icon icon={meta().icon} size={13.5} style={{ color: statusColor() }} />
        <Text
          style={{
            fontSize: 13,
            lineHeight: 18,
            fontWeight: 500,
            letterSpacing: -0.1,
            color: failed() ? p.danger : p.charcoal,
            fontFamily: FONT_SANS,
            flexShrink: 0,
          }}
        >
          {meta().label}
        </Text>
        <Text
          style={{
            flex: 1,
            fontSize: 12.5,
            lineHeight: 18,
            color: failed() ? p.danger : p.graphite,
            fontFamily: FONT_SANS,
            numberOfLines: 1,
          }}
        >
          {block().summary ?? ""}
        </Text>
        <If when={running()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <Spinner p={p} color={p.info} size={11} />
            <Text style={{ fontSize: 11, lineHeight: 14, color: p.info }}>运行中</Text>
          </View>
        </If>
        <If when={done() && failed()}>
          <Text style={{ fontSize: 11, lineHeight: 14, color: p.danger, flexShrink: 0 }}>失败</Text>
        </If>
        <If when={done() && (block().durationMs ?? 0) > 0}>
          <Text style={{ fontSize: 11, lineHeight: 14, color: p.mist, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
            {formatDuration(block().durationMs ?? 0)}
          </Text>
        </If>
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
      </View>

      <If when={expanded()}>
        {() => (
          <View
            style={{
              marginLeft: 23,
              marginTop: 2,
              marginBottom: 6,
              paddingLeft: 10,
              borderLeftWidth: 2,
              borderLeftColor: failed() ? p.danger : p.hairlineStrong,
              gap: 6,
            }}
          >
            <If when={safeStringify(block().args).trim().length > 2}>
              {() => (
                <View style={{ gap: 3 }}>
                  <Text style={{ fontSize: 10.5, lineHeight: 14, fontWeight: 600, letterSpacing: 0.5, color: p.mist }}>
                    参数
                  </Text>
                  <View style={{ backgroundColor: p.ash, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 6 }}>
                    <Text
                      style={{
                        fontSize: 11.5,
                        lineHeight: 17,
                        fontFamily: FONT_MONO,
                        color: p.slate,
                      }}
                    >
                      {safeStringify(block().args)}
                    </Text>
                  </View>
                </View>
              )}
            </If>
            <View style={{ gap: 3 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ flex: 1, fontSize: 10.5, lineHeight: 14, fontWeight: 600, letterSpacing: 0.5, color: p.mist }}>
                  结果
                </Text>
                <If when={lines().length > 12}>
                  <View
                    role="button"
                    accessible
                    accessibilityLabel={showAll() ? toolResultLabels.collapse : toolResultLabels.expand}
                    accessibilityState={{ expanded: showAll() }}
                    onPress={() => showAll.set(!showAll())}
                    style={{ paddingHorizontal: 6, paddingVertical: 4, borderRadius: 6 }}
                    hoverStyle={{ backgroundColor: p.ashHover }}
                  >
                    <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                      {showAll() ? toolResultLabels.less : toolResultLabels.more(lines().length)}
                    </Text>
                  </View>
                </If>
                <If when={!!output().trim()}>
                  <MessageAction
                    p={p}
                    icon={Copy}
                    label={toolResultLabels.copy}
                    tipText={toolResultLabels.copy}
                    onPress={() => void props.wb.copyText(output(), toolResultLabels.copied)}
                  />
                </If>
              </View>
              <View
                style={{
                  backgroundColor: p.paper,
                  borderWidth: 1,
                  borderColor: p.hairline,
                  borderRadius: 6,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                }}
              >
                <Text
                  style={{
                    fontSize: 11.5,
                    lineHeight: 17,
                    fontFamily: FONT_MONO,
                    color: failed() ? p.danger : p.slate,
                  }}
                >
                  {output().trim() ? preview() : running() ? "等待工具返回…" : "（无输出）"}
                </Text>
              </View>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

function ThinkingBlockView(props: {
  p: Palette;
  text: string;
  live: boolean;
  messageId: string;
  index: number;
}) {
  const p = props.p;
  const override = signal<boolean | null>(null);
  const open = () => override() ?? props.live;
  return (
    <View style={{ gap: 0 }}>
      <View
        role="button"
        accessible
        accessibilityLabel="思考过程"
        accessibilityState={{ expanded: open() }}
        onPress={() => override.set(!open())}
        style={{
          alignSelf: "flex-start",
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingVertical: 4,
          paddingRight: 8,
          paddingLeft: 2,
          marginLeft: -2,
          borderRadius: 6,
          ...EASE_OUT,
        }}
        hoverStyle={{ backgroundColor: p.thinkingBg }}
        activeStyle={{ backgroundColor: p.ashActive }}
      >
        <Icon icon={Lightbulb} size={13} style={{ color: p.thinking }} />
        <Text style={{ fontSize: 12, lineHeight: 17, fontWeight: 500, color: p.thinking }}>
          {props.live ? "正在思考" : "思考过程"}
        </Text>
        <If when={props.live}>
          <Spinner p={p} color={p.thinking} size={11} />
        </If>
        <Icon
          icon={ChevronRight}
          size={12}
          style={{
            color: p.thinking,
            transform: open() ? "rotate(90deg)" : "rotate(0deg)",
            transitionProperty: "transform",
            transitionDuration: 160,
            transitionTimingFunction: "ease-out",
          }}
        />
      </View>
      <If when={open()}>
        {() => (
          <View
            style={{
              marginLeft: 7,
              marginTop: 2,
              marginBottom: 6,
              paddingLeft: 10,
              borderLeftWidth: 2,
              borderLeftColor: p.accentBorder,
            }}
          >
            <Text
              style={{
                fontSize: 13,
                lineHeight: 21,
                color: p.slate,
                fontFamily: FONT_SANS,
              }}
            >
              {props.text}
            </Text>
          </View>
        )}
      </If>
    </View>
  );
}

const codeBlockActions = [{ id: "copy", label: "复制代码" }];

function textViewStyles(p: Palette) {
  return {
    root: { fontFamily: FONT_SANS, fontSize: 15, lineHeight: 26, color: p.charcoal },
    paragraph: { marginBottom: 12 },
    heading: { color: p.inkStrong, fontWeight: 600 },
    heading1: { fontSize: 21, lineHeight: 29, marginTop: 18, marginBottom: 8 },
    heading2: { fontSize: 17.5, lineHeight: 25, marginTop: 15, marginBottom: 6 },
    heading3: { fontSize: 15.5, lineHeight: 23, marginTop: 12, marginBottom: 5 },
    heading4: { fontSize: 14.5, lineHeight: 21, marginTop: 8, marginBottom: 4 },
    strong: { fontWeight: 600, color: p.inkStrong },
    link: { color: p.info, textDecorationLine: "underline" as const },
    code: {
      fontFamily: FONT_MONO,
      fontSize: 13,
      color: p.inkStrong,
      backgroundColor: p.ash,
      borderRadius: 5,
    },
    codeBlock: {
      backgroundColor: p.codeSurface,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: p.hairline,
      padding: 14,
      marginTop: 6,
      marginBottom: 12,
    },
    codeBlockCode: {
      fontFamily: FONT_MONO,
      fontSize: 13,
      lineHeight: 21,
      color: p.codeInk,
    },
    blockquote: { borderLeftColor: p.hairlineBold, color: p.slate },
    list: { marginTop: 4, marginBottom: 10 },
    listItem: { marginBottom: 4 },
    table: { marginTop: 6, marginBottom: 12 },
    tableCell: { fontSize: 13, lineHeight: 20 },
    tableHeaderCell: { fontSize: 13, lineHeight: 20, fontWeight: 600, color: p.inkStrong },
    rule: { backgroundColor: p.hairline },
  };
}

function BlockItem(props: {
  wb: Workbench;
  p: Palette;
  block: () => MessageBlock;
  live: boolean;
  messageId: string;
  index: number;
}) {
  const p = props.p;
  return (
    <If
      when={props.block().type === "thinking"}
      else={
        <If
          when={props.block().type === "tool"}
          else={
            <View style={{ paddingTop: 6 }}>
              <TextView
                markdown={(props.block() as TextBlock).text}
                selectable
                options={{ streaming: props.live }}
                codeBlockActions={codeBlockActions}
                styles={textViewStyles(p)}
                streamingCaret={
                  props.live ? (
                    <View
                      style={{
                        width: 7,
                        height: 15,
                        marginLeft: 3,
                        borderRadius: 2,
                        backgroundColor: p.ink,
                      }}
                    />
                  ) : undefined
                }
                onLinkPress={({ url }) => {
                  props.wb.showToast(`链接：${url}`, "info");
                }}
              />
            </View>
          }
        >
          {() => <ToolRow wb={props.wb} p={p} block={() => props.block() as ToolBlock} />}
        </If>
      }
    >
      {() => (
        <ThinkingBlockView
          p={p}
          text={(props.block() as ThinkingBlock).text}
          live={props.live}
          messageId={props.messageId}
          index={props.index}
        />
      )}
    </If>
  );
}

function AssistantMessage(props: {
  wb: Workbench;
  p: Palette;
  message: () => UiMessage;
  index: number;
  activeMatch?: boolean;
}) {
  const p = props.p;
  const msg = props.message;
  const blocks = () => msg().blocks ?? [];
  const streaming = () => !!msg().streaming;
  const session = () => props.wb.selectedSession();
  const canFork = () => {
    const current = session();
    return (
      !!current &&
      current.backend === "pi" &&
      current.source === "pi" &&
      current.provider !== "imported" &&
      !!current.filePath
    );
  };
  const forkBusy = () => {
    const action = props.wb.sessionAction();
    return !!action && action.sessionId === session()?.id && action.kind === "fork";
  };
  const forkDisabled = () =>
    !!props.wb.sessionAction() || props.wb.chat.streaming() || props.wb.chat.preparing();
  const thinking = () => {
    if (!streaming()) return false;
    if (blocks().length === 0) return true;
    const last = blocks()[blocks().length - 1];
    if (last.type === "text" || last.type === "thinking") return last.text.length === 0;
    return false;
  };

  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        gap: 6,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: props.activeMatch ? p.brandBorder : "transparent",
        backgroundColor: props.activeMatch ? p.brandSoft : "transparent",
        padding: props.activeMatch ? 10 : 0,
        margin: props.activeMatch ? -10 : 0,
      }}
    >
        <Each
          of={blocks()}
          key={(block, index) => {
            if (block.type === "tool") return `tool-${(block as ToolBlock).id || index}`;
            return `${block.type}-${index}`;
          }}
        >
          {(block, index) => (
            <BlockItem
              wb={props.wb}
              p={p}
              block={block}
              live={streaming() && index() === blocks().length - 1}
              messageId={msg().id}
              index={index()}
            />
          )}
        </Each>

        <If when={thinking() && !msg().errorMessage}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}>
            <Spinner p={p} color={p.graphite} size={13} />
            <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite }}>
              {props.wb.chat.retry()
                ? `连接异常，${Math.max(1, Math.round((props.wb.chat.retry()?.delayMs ?? 1000) / 1000))} 秒后重试（${props.wb.chat.retry()?.attempt ?? 1}/${props.wb.chat.retry()?.maxAttempts ?? 3}）`
                : "正在思考…"}
            </Text>
          </View>
        </If>

        <If when={!!msg().errorMessage}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 6,
              backgroundColor: p.dangerBg,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
              marginTop: 2,
            }}
          >
            <Icon icon={CircleAlert} size={14} style={{ color: p.danger, marginTop: 2 }} />
            <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 19, color: p.danger }}>
              {msg().errorMessage}
            </Text>
          </View>
        </If>

        <If when={!streaming() && blocks().length > 0 && msg().stopReason === "length" && !msg().errorMessage}>
          <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.warning, paddingTop: 2 }}>
            回复达到长度上限，已截断。
          </Text>
        </If>

        <If when={!streaming() && (blocks().length > 0 || !!msg().errorMessage)}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 2,
              marginTop: 2,
              marginLeft: -4,
            }}
          >
            <If when={!!formatMessageTime(msg().timestamp)}>
              <Text
                style={{
                  fontSize: 10.5,
                  lineHeight: 15,
                  color: p.mist,
                  fontVariant: ["tabular-nums"],
                  marginRight: 4,
                }}
              >
                {formatMessageTime(msg().timestamp)}
              </Text>
            </If>
            <MessageAction
              p={p}
              icon={Copy}
              label={`复制回复 ${props.index + 1}`}
              tipText="复制这条回复的正文"
              onPress={() => void props.wb.copyText(assistantCopyText(msg()), "已复制回复")}
            />
            <If when={canFork()}>
              {() => (
                <MessageAction
                  p={p}
                  icon={GitBranch}
                  label={`从此处分叉 ${props.index + 1}`}
                  tipText={
                    forkDisabled() ? "正在生成回答，结束后再分叉" : "从这里分叉出一个新会话，继续往下聊"
                  }
                  disabled={forkDisabled()}
                  busy={forkBusy()}
                  onPress={() => {
                    const current = session();
                    if (current) void props.wb.forkSessionAt(current, msg().id);
                  }}
                />
              )}
            </If>
          </View>
        </If>
      </View>
  );
}

export function searchableMessageText(message: UiMessage): string {
  if (message.kind === "user") return message.text ?? "";
  if (message.kind === "assistant") {
    return (message.blocks ?? [])
      .filter((block): block is TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n");
  }
  return "";
}

function formatMessageTime(timestamp?: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function assistantCopyText(message: UiMessage): string {
  return (message.blocks ?? [])
    .filter((block): block is TextBlock => block.type === "text")
    .map((block) => block.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

function MessageAction(props: {
  p: Palette;
  icon: any;
  label: string;
  tipText: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const p = props.p;
  return (
    <View
      role="button"
      accessible
      accessibilityLabel={props.label}
      tooltip={tip(p, props.busy ? "正在处理…" : props.tipText)}
      onPress={() => {
        if (!props.disabled && !props.busy) props.onPress();
      }}
      style={{
        width: 24,
        height: 24,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        opacity: props.disabled ? 0.35 : 1,
        ...EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}
    >
      <If when={!!props.busy} else={<Icon icon={props.icon} size={13} style={{ color: p.graphite }} />}>
        {() => <Spinner p={p} size={11} />}
      </If>
    </View>
  );
}

function NoticeRow(props: { p: Palette; message: () => UiMessage }) {
  const p = props.p;
  const tone = () => props.message().tone ?? "muted";
  const isAlert = () => tone() === "danger" || tone() === "warning";
  return (
    <If
      when={isAlert()}
      else={
        <View style={{ alignItems: "center", paddingVertical: 2 }}>
          <View style={{ paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, backgroundColor: p.ash }}>
            <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>{props.message().text}</Text>
          </View>
        </View>
      }
    >
      {() => (
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 7,
            backgroundColor: tone() === "danger" ? p.dangerBg : p.warningBg,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
            alignSelf: "center",
            maxWidth: "92%",
          }}
        >
          <Icon
            icon={CircleAlert}
            size={14}
            style={{ color: tone() === "danger" ? p.danger : p.warning, marginTop: 2 }}
          />
          <Text style={{ fontSize: 12.5, lineHeight: 19, color: tone() === "danger" ? p.danger : p.warning }}>
            {props.message().text}
          </Text>
        </View>
      )}
    </If>
  );
}

const reeditLabel = "重新编辑";

// 历史图片按需读取：未点开时只显示数量，不把原图塞进时间线或草稿。
function HistoryImages(props: { wb: Workbench; p: Palette; message: () => UiMessage }) {
  const p = props.p;
  const items = signal<ChatImage[] | null>(null);
  const loading = signal(false);
  const load = async () => {
    if (loading()) return;
    loading.set(true);
    const res = await props.wb.readImages(props.message());
    loading.set(false);
    if (res) items.set(res);
  };
  return (
    <If when={!!items()} else={
      <View
        role="button"
        accessible
        accessibilityLabel={"查看历史图片 " + (props.message().imageCount ?? 0) + " 张"}
        tooltip={tip(p, "点开后读取原图")}
        onPress={() => void load()}
        style={{ alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: p.ash, opacity: loading() ? 0.6 : 1 }}
        hoverStyle={{ backgroundColor: p.ashHover }}
        activeStyle={{ backgroundColor: p.ashActive }}
      >
        <Text style={{ fontSize: 12, lineHeight: 17, color: p.inkStrong }}>
          {loading() ? "正在读取图片…" : "查看图片 · " + (props.message().imageCount ?? 0) + " 张"}
        </Text>
      </View>
    }>
      {() => <ChatImages p={p} images={items() ?? []} />}
    </If>
  );
}

function ReeditRequest(props: { wb: Workbench; p: Palette; readOnly?: boolean }) {
  const { wb, p } = props;
  const reediting = signal(false);
  const request = computed(() => {
    const items = wb.timeline();
    const last = items[items.length - 1];
    const failed = last?.kind === "assistant" ? !!last.errorMessage && !last.streaming
      : last?.kind === "notice" && last.tone === "danger";
    if (!failed || props.readOnly || wb.busy() || wb.chat.retry() || wb.draft() || wb.images().length) return null;
    if (wb.historyStatus() === "loading" || wb.historyStatus() === "error") return null;
    for (let i = items.length - 2; i >= 0; i--) {
      if (items[i].kind === "user") return items[i];
    }
    return null;
  });
  const fill = async (item: UiMessage) => {
    let attached = item.images ?? [];
    if (!attached.length && item.imageCount) {
      reediting.set(true);
      const res = await wb.readImages(item);
      reediting.set(false);
      if (!res) return;
      if (wb.draft() || wb.images().length) {
        wb.showToast("草稿已修改，未回填原消息", "info");
        return;
      }
      attached = res;
    }
    wb.draft.set(item.text ?? "");
    wb.setImages(attached);
  };
  return (
    <If when={!!request()}>
      {() => (
        <View
          role="button"
          accessible
          accessibilityLabel={reeditLabel}
          tooltip={tip(p, reediting() ? "正在读取图片…" : "把这条消息放回输入框")}
          onPress={() => {
            const item = request();
            if (item && !reediting()) void fill(item);
          }}
          style={{ alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: p.ash, opacity: reediting() ? 0.6 : 1 }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Text style={{ fontSize: 12, lineHeight: 17, color: p.inkStrong }}>{reediting() ? "正在读取图片…" : reeditLabel}</Text>
        </View>
      )}
    </If>
  );
}

// 让命中行在布局完成后自行定位，避免缓存旧会话坐标或在流式消息改名后丢失定位。
function SearchableRow(props: { active: boolean; children?: JSX.Element }) {
  let row: ViewRef | undefined;
  effect(() => {
    if (props.active) row?.reveal({ vertical: "start", animated: false });
  });
  return <View ref={(ref) => { row = ref; }}>{props.children}</View>;
}

export function Timeline(props: {
  wb: Workbench;
  p: Palette;
  activeMatchId?: () => string | null;
  readOnly?: boolean;
}) {
  const wb = props.wb;
  const p = props.p;
  let scrollRef: ScrollRef | undefined;
  let followFrame: number | undefined;
  cleanup(() => cancelAnimationFrame(followFrame));
  // 是否跟随最新消息：用户向上翻历史时暂停自动滚动，回到底部或点「回到最新」后恢复。
  // 会话切换时通过 linkedSignal 自动恢复跟随，避免在 effect 里写信号。
  const contextKey = computed(() => `${wb.selectedSessionId() ?? ""}|${wb.view()}`);
  const follow = linkedSignal(() => {
    void contextKey();
    return true;
  });
  const scrollOffset = signal(0);
  const contentHeight = signal(0);
  const viewportHeight = signal(0);
  let pendingAnchor: { offset: number; height: number } | null = null;
  let lastContext = "";

  // 加载更早消息并前插后，用内容高度差补回滚动偏移，保持当前阅读位置不跳动。
  effect(() => {
    const height = contentHeight();
    if (!pendingAnchor || height <= 0) return;
    const anchor = pendingAnchor;
    if (Math.abs(height - anchor.height) < 0.5) return;
    pendingAnchor = null;
    const target = Math.max(0, anchor.offset + (height - anchor.height));
    requestAnimationFrame(() => {
      scrollRef?.scrollTo({ y: target, animated: false });
    });
  });

  effect(() => {
    const context = contextKey();
    if (context !== lastContext) {
      lastContext = context;
      pendingAnchor = null;
    }
    void wb.timeline();
    void wb.chat.retry();
    void wb.historyStatus();
    void wb.historyStart();
    // 历史消息排版和输入区布局可能晚于数据到达，按最终尺寸再次对齐。
    void contentHeight();
    void viewportHeight();
    // 一帧内的增量共用一次滚动；执行前再检查，避免抢走刚发生的上翻或查找。
    if (pendingAnchor || !follow() || props.activeMatchId?.() || followFrame !== undefined) return;
    followFrame = requestAnimationFrame(() => {
      followFrame = undefined;
      if (!pendingAnchor && follow() && !props.activeMatchId?.()) scrollRef?.scrollToEnd({ animated: false });
    });
  });

  const loadEarlier = () => {
    if (wb.historyLoadingMore() || !wb.historyHasMore()) return;
    follow.set(false);
    pendingAnchor = { offset: scrollOffset(), height: contentHeight() };
    const anchor = pendingAnchor;
    setTimeout(() => {
      if (pendingAnchor === anchor) pendingAnchor = null;
    }, 1500);
    void wb.loadEarlier();
  };

  const jumpToLatest = () => {
    follow.set(true);
    pendingAnchor = null;
    scrollRef?.scrollToEnd({ animated: true });
  };

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <Scroll
        ref={(ref) => {
          scrollRef = ref;
        }}
        onLayout={(e) => viewportHeight.set(e.bounds.size.height)}
        onScroll={(e) => {
          const movedUp = e.offset.y < scrollOffset();
          scrollOffset.set(e.offset.y);
          contentHeight.set(e.contentSize.height);
          const distance = e.contentSize.height - (e.offset.y + e.size.height);
          // 尺寸变化也会触发 onScroll，离底变远不等于用户主动上翻。
          if (!pendingAnchor && (movedUp || distance <= 56)) follow.set(distance <= 56);
        }}
        style={{ flex: 1, minHeight: 0 }}
      >
        <View
          onLayout={(e) => {
            if (e.bounds.size.height > 0) contentHeight.set(e.bounds.size.height);
          }}
          style={{
            width: "100%",
            alignItems: "center",
            paddingHorizontal: 28,
            paddingTop: 30,
            paddingBottom: 28,
          }}
        >
          <View style={{ width: "100%", maxWidth: 720, gap: 28 }}>
            <If when={wb.historyHasMore()}>
              <View style={{ alignItems: "center" }}>
                <View
                  role="button"
                  accessible
                  accessibilityLabel="加载更早消息"
                  onPress={loadEarlier}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: p.hairlineStrong,
                    backgroundColor: p.paper,
                  }}
                  hoverStyle={{ borderColor: p.hairlineBold }}
                  activeStyle={{ backgroundColor: p.ash }}
                >
                  <If when={wb.historyLoadingMore()} else={<Icon icon={History} size={12} style={{ color: p.graphite }} />}>
                    {() => <Spinner p={p} size={12} />}
                  </If>
                  <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                    {wb.historyLoadingMore() ? "正在加载更早消息…" : "加载更早消息"}
                  </Text>
                </View>
              </View>
            </If>

            <If
              when={wb.timeline().length > 0}
              else={
                <View style={{ alignItems: "center", paddingTop: 40, gap: 8 }}>
                  <If when={wb.historyStatus() === "loading"}>
                    {() => (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Spinner p={p} />
                        <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.graphite }}>正在读取会话历史…</Text>
                      </View>
                    )}
                  </If>
                  <If when={wb.historyStatus() !== "loading"}>
                    {() => (
                      <Text style={{ fontSize: 13, lineHeight: 20, color: p.mist }}>
                        这个会话还没有消息，发送第一条指令开始。
                      </Text>
                    )}
                  </If>
                </View>
              }
            >
              {() => (
                <Each of={wb.timeline()} key={(message) => message.renderKey ?? message.id}>
                  {(message, index) => (
                    <SearchableRow active={props.activeMatchId?.() === message().id}>
                    <If
                      when={message().kind !== "notice"}
                      else={<NoticeRow p={p} message={message} />}
                    >
                      <If
                        when={message().kind === "user"}
                        else={
                          <AssistantMessage
                            wb={wb}
                            p={p}
                            message={message}
                            index={index()}
                            activeMatch={props.activeMatchId?.() === message().id}
                          />
                        }
                      >
                        <View style={{ alignItems: "flex-end", gap: 4 }}>
                          <View
                            style={{
                              maxWidth: "76%",
                              backgroundColor: props.activeMatchId?.() === message().id ? p.brandSoft : p.bubbleBg,
                              borderWidth: 1,
                              borderColor: props.activeMatchId?.() === message().id ? p.brandBorder : p.hairline,
                              borderRadius: 18,
                              borderCurve: "continuous",
                              borderBottomRightRadius: 6,
                              paddingHorizontal: 16,
                              paddingVertical: 10,
                            }}
                          >
                            <If when={!!message().images?.length}>
                              {() => <ChatImages p={p} images={message().images ?? []} />}
                            </If>
                            <If when={!message().images?.length && !!message().imageCount}>
                              {() => <HistoryImages wb={wb} p={p} message={message} />}
                            </If>
                            <If when={!!message().text}>
                              <Text
                                style={{
                                  fontSize: 14.5,
                                  lineHeight: 23,
                                  color: p.charcoal,
                                  fontFamily: FONT_SANS,
                                }}
                              >
                                {message().text}
                              </Text>
                            </If>
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 2, marginRight: -4 }}>
                            <If when={!!formatMessageTime(message().timestamp)}>
                              <Text
                                style={{
                                  fontSize: 10.5,
                                  lineHeight: 15,
                                  color: p.mist,
                                  fontVariant: ["tabular-nums"],
                                  marginRight: 4,
                                }}
                              >
                                {formatMessageTime(message().timestamp)}
                              </Text>
                            </If>
                            <If when={!!message().text}>
                              {() => (
                                <MessageAction
                                  p={p}
                                  icon={Copy}
                                  label={`复制消息 ${index() + 1}`}
                                  tipText="复制消息文字"
                                  onPress={() => void wb.copyText(message().text ?? "", "已复制消息")}
                                />
                              )}
                            </If>
                          </View>
                        </View>
                      </If>
                    </If>
                    </SearchableRow>
                  )}
                </Each>
              )}
            </If>
            <ReeditRequest wb={wb} p={p} readOnly={props.readOnly} />
          </View>
        </View>
      </Scroll>

      <If when={!follow() && !(props.activeMatchId?.() ?? null) && wb.timeline().length > 0}>
        {() => (
          <View style={{ position: "absolute", bottom: 14, right: 24 }}>
            <View
              role="button"
              accessible
              accessibilityLabel="回到最新消息"
              tooltip={tip(p, "跳到最新消息")}
              onPress={jumpToLatest}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 11,
                paddingVertical: 7,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: p.hairlineStrong,
                backgroundColor: p.paper,
                boxShadow: p.shadowPopover,
              }}
              hoverStyle={{ borderColor: p.hairlineBold }}
              activeStyle={{ backgroundColor: p.ash }}
            >
              <Icon icon={ArrowDown} size={13} style={{ color: p.ink }} />
              <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 500, color: p.inkStrong }}>回到最新</Text>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}