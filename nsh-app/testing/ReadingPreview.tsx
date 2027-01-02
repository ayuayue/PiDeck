import { mount, signal, Text, View } from "nsh";
import { applyLanguage } from "../ui/i18n";

applyLanguage("zh-CN");
import { coreApi } from "../ui/api";
import { EditorPane } from "../ui/EditorPane";
import { Timeline } from "../ui/Timeline";
import { LIGHT } from "../ui/theme";
import { createWorkbench, type UiMessage } from "../ui/workbench";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=";
const imageReads = signal(0);
const wb = createWorkbench({
  ...coreApi,
  async readLocalImage({ path }) {
    imageReads.update((n) => n + 1);
    return { path, name: path, dataUrl: `data:image/png;base64,${png}`, mimeType: "image/png", size: 68 };
  },
  async fileReadPath({ path }) {
    const content = "// 完整文件";
    return { path, absolutePath: path, name: path.split("/").pop()!, content, size: content.length,
      binary: false, truncated: false, writable: true };
  },
  async history(file, limit, _archive, before, turns) {
    const start = before === undefined ? 80 : Math.max(0, before - Math.min(turns ?? 200, limit ?? 200));
    return { sessionId: file, cwd: "", total: 98, start, hasMore: start > 0,
      items: rows(start + 1, (before ?? 98) - start),
      earlierTurns: before === undefined ? rows(1, 80).map(({ id, text }, offset) => ({ id, preview: text!, offset })) : undefined };
  },
  async messageImages(_sessionId, messageId) {
    if (messageId === "history-image") return [{ type: "image", mimeType: "image/png", data: png }];
    throw new Error("unavailable");
  },
});
const match = signal<number | null>(null);
const rows = (from: number, count: number): UiMessage[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${from + i}`, kind: "user", text: `消息 ${from + i}` }));
wb.timeline.set(rows(1, 18));

function think(text: string, done = false) {
  wb.timeline.set([{
    id: done ? "final" : "live", renderKey: "live", kind: "assistant", streaming: !done,
    blocks: [{ type: "thinking", text }, ...(done ? [{ type: "text" as const, text: "结果\n\n```ts\nconst n = 42;\n```" }] : [])],
  }]);
}

const readOnly = signal(false);
const composerExtraHeight = signal(0);
let previewSendSeq = 0;
let lastPreviewSendKey = "";
function fail(notice: boolean) {
  wb.timeline.set([
    ...rows(1, 2),
    notice ? { id: "notice", kind: "notice", tone: "danger", text: "连接失败" }
      : { id: "error", kind: "assistant", errorMessage: "回答中断", blocks: [{ type: "text", text: "部分回复" }] },
  ]);
}

function switchHistory(id: string, load: () => UiMessage[]) {
  wb.selectedSessionId.set(id);
  wb.chat.lastSend.set(null);
  wb.chat.sending.set(false);
  wb.chat.streaming.set(false);
  wb.timeline.set([]);
  wb.historyStatus.set("loading");
  setTimeout(() => {
    wb.timeline.set(load());
    wb.historyStatus.set("ready");
  }, 5);
}

const mixedRows = (turns: number, repeats = 6) => rows(1, turns).flatMap<UiMessage>((user) => [
  user,
  { id: `answer-${user.id}`, kind: "assistant", blocks: [{ type: "text",
    text: `回答 ${user.id}\n\n${"这一段随正文宽度换行。".repeat(repeats)}` }] },
]);

const actions = {
  many: () => wb.timeline.set(rows(1, 300)),
  mixed: () => wb.timeline.set(mixedRows(32)),
  imageHistory: () => wb.timeline.set(rows(1, 32).flatMap<UiMessage>((user) => [
    { ...user, images: [{ type: "image", mimeType: "image/png", data: png }] },
    { id: `image-${user.id}`, kind: "assistant", blocks: [
      { type: "text", text: `![示意图 ${user.id}](images/chart-${user.id}.png)` },
    ] },
  ])),
  toolHistory: () => wb.timeline.set(rows(1, 32).flatMap<UiMessage>((user) => [
    user,
    { id: `tools-${user.id}`, kind: "assistant", blocks: [
      { type: "tool", id: `read-${user.id}`, name: "read", summary: `input-${user.id}.ts`, done: true, result: `读取结果 ${user.id}` },
      ...Array.from({ length: user.id === "1" ? 8 : user.id === "2" ? 7 : 6 }, (_, i) => {
        const path = `src/module-${user.id}-${i}.ts`;
        return { type: "tool" as const, id: `edit-${user.id}-${i}`, name: "edit", summary: path, done: true,
          args: { path, oldText: "return 0;", newText: "return 1;" } };
      }),
      { type: "text", text: `已更新模块 ${user.id}。` },
    ] },
  ])),
  revise: () => wb.timeline.set(wb.timeline().map((message) => message.id === "answer-12"
    ? { ...message, blocks: [{ type: "text" as const, text: "改写后的回答需要重新测量。".repeat(50) }] }
    : message)),
  history: () => {
    wb.selectedSessionId.set("history");
    wb.timeline.set([]);
    wb.historyStatus.set("loading");
    requestAnimationFrame(() => {
      wb.timeline.set([
        { id: "long", kind: "user", text: "会话中的长消息，窗口变窄后会重新换行。".repeat(30) },
        ...rows(19, 18),
      ]);
      wb.historyStatus.set("ready");
    });
  },
  paged: () => {
    wb.sessions.set([{ id: "paged", title: "paged", projectId: "p", source: "pi", backend: "pi", filePath: "paged.jsonl",
      archivePath: "", status: "ready", updatedAt: 1, model: "", provider: "" }]);
    wb.selectSession("paged");
  },
  fail: () => fail(false),
  historyImages: () => {
    wb.selectedSessionId.set("s1");
    wb.draft.set("");
    wb.setImages([]);
    wb.timeline.set([
      ...rows(1, 2),
      { id: "history-image", kind: "user", text: "看图", imageCount: 1 },
      { id: "error", kind: "assistant", errorMessage: "回答中断", blocks: [{ type: "text", text: "部分回复" }] },
    ]);
  },
  notice: () => fail(true),
  longNotice: () => wb.timeline.set([
    ...rows(1, 2),
    {
      id: "long-notice", kind: "notice", tone: "danger",
      text: `API error (403): {"message":"The requested model is unavailable for this account. Please check the selected model and try again.","requestId":"${"abcd1234".repeat(16)}"}`,
    },
  ]),
  lock: () => readOnly.set(!readOnly()),
  busy: () => wb.chat.streaming.set(!wb.chat.streaming()),
  draft: () => wb.draft.set("未发送的草稿"),
  append: () => wb.timeline.set([...wb.timeline(), ...rows(wb.timeline().length + 1, 4)]),
  shortSession: () => {
    wb.selectedSessionId.set("short");
    wb.chat.lastSend.set(null);
    wb.chat.sending.set(false);
    wb.chat.streaming.set(false);
    wb.timeline.set([{ id: "short-1", kind: "user", text: "短会话首条消息" }]);
  },
  switchLong: () => switchHistory("switch-long", () => rows(1, 60)),
  switchShort: () => switchHistory("switch-short", () => rows(101, 16)),
  switchPage: () => switchHistory("switch-page", () => mixedRows(24)),
  brief: () => switchHistory("brief", () => mixedRows(8, 1)),
  verbose: () => switchHistory("verbose", () => mixedRows(8, 36)),
  tallComposer: () => {
    composerExtraHeight.set(120);
  },
  sendShrink: () => {
    composerExtraHeight.set(0);
    actions.send();
  },
  newSessionLong: () => {
    wb.projects.set([{
      id: "p1", name: "p1", kind: "local", path: "p1", environment: "local", exists: true, pinned: false,
      sortOrder: 0, lastOpenedAt: null, sessionCount: 0, activeSessionCount: 0,
    }]);
    void wb.startNewSessionFor("p1").then(() => {
      wb.chat.lastSend.set(null);
      wb.chat.sending.set(false);
      wb.chat.streaming.set(false);
      wb.timeline.set(rows(1, 16));
    });
  },
  adoptNew: () => {
    wb.selectedSessionId.set("adopted-1");
  },
  send: () => {
    previewSendSeq += 1;
    const key = `local-send-${previewSendSeq}`;
    lastPreviewSendKey = key;
    wb.chat.sending.set(true);
    wb.timeline.set([
      ...wb.timeline(),
      { id: key, renderKey: key, kind: "user", text: `新发消息 ${previewSendSeq}` },
    ]);
    wb.chat.lastSend.set({ seq: previewSendSeq, key });
  },
  confirm: () => {
    if (!lastPreviewSendKey) return;
    const confirmedId = `confirmed-${previewSendSeq}`;
    wb.timeline.set(
      wb.timeline().map((item) =>
        item.id === lastPreviewSendKey ? { ...item, id: confirmedId, renderKey: item.renderKey ?? item.id } : item,
      ),
    );
    wb.chat.sending.set(false);
  },
  replyShort: () => {
    wb.chat.sending.set(false);
    wb.chat.streaming.set(true);
    wb.timeline.set([
      ...wb.timeline(),
      {
        id: `reply-${previewSendSeq}`,
        renderKey: `reply-${previewSendSeq}`,
        kind: "assistant",
        streaming: true,
        blocks: [{ type: "text", text: "收到，正在处理这条新消息。" }],
      },
    ]);
  },
  extendReply: () => {
    const rows = wb.timeline().slice();
    const last = rows[rows.length - 1];
    if (last?.kind !== "assistant") return;
    const blocks = last.blocks?.slice() ?? [];
    const tail = blocks[blocks.length - 1];
    if (tail?.type === "text") blocks[blocks.length - 1] = { type: "text", text: tail.text + "继续。" };
    else blocks.push({ type: "text", text: "继续。" });
    wb.chat.streaming.set(true);
    rows[rows.length - 1] = { ...last, streaming: true, blocks };
    wb.timeline.set(rows);
  },
  replyLong: () => {
    wb.chat.sending.set(false);
    wb.chat.streaming.set(false);
    const body = Array.from({ length: 18 }, (_, i) => `第 ${i + 1} 行流式回复正文，持续占满视口高度。`).join("\n\n") + "\n\n回复结尾标记";
    const list = wb.timeline();
    const replyId = `reply-${previewSendSeq}`;
    const idx = list.findIndex((item) => item.id === replyId);
    const next: UiMessage = {
      id: replyId,
      renderKey: replyId,
      kind: "assistant",
      streaming: false,
      blocks: [{ type: "text", text: body }],
    };
    if (idx >= 0) {
      const copy = list.slice();
      copy[idx] = next;
      wb.timeline.set(copy);
    } else {
      wb.timeline.set([...list, next]);
    }
  },
  pair: () => wb.timeline.set([
    ...rows(1, 3),
    { id: "first", kind: "assistant", blocks: [{ type: "text", text: "命中第一段" }] },
    { id: "second", kind: "assistant", blocks: [{ type: "text", text: "命中第二段" }] },
    ...rows(4, 297),
  ]),
  find: () => match.update(index => index === null ? 3 : index + 1),
  close: () => match.set(null),
  think: () => think("思路一"),
  delta: () => think("思路二"),
  done: () => think("思路三", true),
  process: () => {
    wb.chat.streaming.set(false);
    wb.timeline.set([
      { id: "u-proc", kind: "user", text: "帮我检查并修改配置" },
      {
        id: "a-step-1",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "thinking", text: "第一步先读配置。" },
          { type: "tool", id: "t-read", name: "read", summary: "config.json", done: true, isError: false, durationMs: 120, result: "{}" },
        ],
      },
      {
        id: "a-step-2",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "thinking", text: "第二步修改字段。" },
          { type: "tool", id: "t-edit", name: "edit", summary: "config.json", done: true, isError: false, durationMs: 280, result: "ok" },
          { type: "text", text: "配置已修改完成。" },
        ],
      },
    ]);
  },
  manySteps: () => {
    wb.chat.streaming.set(false);
    wb.timeline.set([{
      id: "many-steps", kind: "assistant",
      blocks: Array.from({ length: 50 }, (_, i) => ({
        type: "tool" as const, id: `read-${i}`, name: "read", summary: `step-${i}.ts`, done: true,
      })),
    }]);
  },
  toolGap: () => {
    wb.selectedSessionId.set("tool-gap");
    wb.chat.lastSend.set(null);
    wb.chat.sending.set(false);
    wb.chat.streaming.set(true);
    wb.timeline.set([
      { id: "u-gap", kind: "user", text: "检查并更新配置" },
      {
        id: "a-gap-1",
        renderKey: "a-gap-1",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "thinking", text: "第一步先读配置。" },
          { type: "tool", id: "t-gap-1", name: "read", summary: "config.json", done: true, isError: false, durationMs: 12, result: "{}" },
        ],
      },
    ]);
  },
  toolNext: () => {
    wb.chat.streaming.set(true);
    wb.timeline.set([
      { id: "u-gap", kind: "user", text: "检查并更新配置" },
      {
        id: "a-gap-1",
        renderKey: "a-gap-1",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "thinking", text: "第一步先读配置。" },
          { type: "tool", id: "t-gap-1", name: "read", summary: "config.json", done: true, isError: false, durationMs: 12, result: "{}" },
        ],
      },
      {
        id: "a-gap-2",
        renderKey: "a-gap-2",
        kind: "assistant",
        streaming: true,
        blocks: [{ type: "thinking", text: "第二步继续分析。" }],
      },
    ]);
  },
  toolDone: () => {
    wb.chat.streaming.set(false);
    wb.timeline.set([
      { id: "u-gap", kind: "user", text: "检查并更新配置" },
      {
        id: "a-gap-1",
        renderKey: "a-gap-1",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "thinking", text: "第一步先读配置。" },
          { type: "tool", id: "t-gap-1", name: "read", summary: "config.json", done: true, isError: false, durationMs: 12, result: "{}" },
        ],
      },
      {
        id: "a-gap-2",
        renderKey: "a-gap-2",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "thinking", text: "第二步继续分析。" },
          { type: "text", text: "全部更新完成。" },
        ],
      },
    ]);
  },
  longTool: () => {
    wb.selectedSessionId.set("long-live");
    wb.chat.lastSend.set(null);
    wb.chat.sending.set(false);
    wb.chat.streaming.set(true);
    const intro = Array.from({ length: 14 }, (_, i) => `第 ${i + 1} 段较长回复正文，用来模拟多屏内容把顶部过程摘要推离视口。`).join("\n\n");
    wb.timeline.set([
      { id: "u-long", kind: "user", text: "帮我完整排查并验证全部模块" },
      {
        id: "a-long-1",
        renderKey: "a-long-1",
        kind: "assistant",
        streaming: true,
        blocks: [
          { type: "text", text: intro },
          { type: "tool", id: "lt-1", name: "read", summary: "nsh-app/ui/Timeline.tsx", done: true, isError: false, durationMs: 32, result: "ok" },
          { type: "tool", id: "lt-2", name: "grep", summary: "scrollToEnd", done: true, isError: false, durationMs: 18, result: "ok" },
          { type: "tool", id: "lt-3", name: "bash", summary: "node --test tests/timeline.test.mjs", done: false, isError: false, result: "" },
        ],
      },
    ]);
  },
  longGap: () => {
    wb.chat.streaming.set(true);
    const intro = Array.from({ length: 14 }, (_, i) => `第 ${i + 1} 段较长回复正文，用来模拟多屏内容把顶部过程摘要推离视口。`).join("\n\n");
    wb.timeline.set([
      { id: "u-long", kind: "user", text: "帮我完整排查并验证全部模块" },
      {
        id: "a-long-1",
        renderKey: "a-long-1",
        kind: "assistant",
        streaming: false,
        blocks: [
          { type: "text", text: intro },
          { type: "tool", id: "lt-1", name: "read", summary: "nsh-app/ui/Timeline.tsx", done: true, isError: false, durationMs: 32, result: "ok" },
          { type: "tool", id: "lt-2", name: "grep", summary: "scrollToEnd", done: true, isError: false, durationMs: 18, result: "ok" },
          { type: "tool", id: "lt-3", name: "bash", summary: "node --test tests/timeline.test.mjs", done: true, isError: false, durationMs: 640, result: "ok" },
        ],
      },
    ]);
  },
  restoredGap: () => {
    actions.longGap();
    const now = Date.now();
    const [user, tail] = wb.timeline();
    wb.timeline.set([
      user,
      { id: "a-first", kind: "assistant", timestamp: now - 310_000, blocks: [{ type: "text", text: "开始检查。" }] },
      { ...tail, timestamp: now - 19_000 },
    ]);
  },
  longDone: () => {
    wb.chat.streaming.set(false);
    wb.timeline.set(
      wb.timeline().map((m) =>
        m.kind === "assistant" ? { ...m, streaming: false } : m,
      ),
    );
  },
  textGap: () => {
    wb.selectedSessionId.set("text-gap");
    wb.chat.lastSend.set(null);
    wb.chat.sending.set(false);
    wb.chat.streaming.set(true);
    wb.timeline.set([
      { id: "u-tg", kind: "user", text: "继续分析" },
      {
        id: "a-tg-1",
        renderKey: "a-tg-1",
        kind: "assistant",
        streaming: false,
        blocks: [{ type: "text", text: "第一段阶段性结论已输出。" }],
      },
      {
        id: "a-tg-2",
        renderKey: "a-tg-2",
        kind: "assistant",
        streaming: true,
        blocks: [],
      },
    ]);
  },
  filesLive: () => {
    wb.selectedSessionId.set("files-demo");
    wb.chat.lastSend.set(null);
    wb.chat.sending.set(false);
    wb.chat.streaming.set(true);
    wb.timeline.set([
      { id: "u-files", kind: "user", text: "帮我重构这批文件" },
      {
        id: "a-files-1",
        renderKey: "a-files-1",
        kind: "assistant",
        streaming: true,
        blocks: [
          {
            type: "tool",
            id: "tf-1",
            name: "edit",
            summary: "nsh-app/ui/Timeline.tsx",
            args: {
              path: "nsh-app/ui/Timeline.tsx",
              oldText: "const oldVal = 1;\nconst keep = true;",
              newText: "const nextVal = 2;\nconst extra = 3;\nconst keep = true;",
            },
            done: true,
            isError: false,
            durationMs: 24,
            result: "ok",
          },
          {
            type: "tool",
            id: "tf-2",
            name: "write",
            summary: "nsh-app/ui/NewHelper.ts",
            args: {
              path: "nsh-app/ui/NewHelper.ts",
              content: "export const VERSION = 1;\nexport function greet() {\n  return 'hi';\n}",
            },
            done: false,
            isError: false,
            result: "",
          },
        ],
      },
    ]);
  },
  filesDone: () => {
    wb.selectedSessionId.set("files-demo");
    wb.chat.lastSend.set(null);
    wb.chat.sending.set(false);
    wb.chat.streaming.set(false);
    wb.timeline.set([
      { id: "u-files", kind: "user", text: "帮我重构这批文件" },
      {
        id: "a-files-1",
        renderKey: "a-files-1",
        kind: "assistant",
        streaming: false,
        blocks: [
          {
            type: "tool",
            id: "tf-1",
            name: "edit",
            summary: "nsh-app/ui/Timeline.tsx",
            args: {
              path: "nsh-app/ui/Timeline.tsx",
              oldText: "const oldVal = 1;\nconst keep = true;",
              newText: "const nextVal = 2;\nconst extra = 3;\nconst keep = true;",
            },
            done: true,
            isError: false,
            durationMs: 24,
            result: "ok",
          },
          {
            type: "tool",
            id: "tf-1b",
            name: "edit",
            summary: "nsh-app/ui/Timeline.tsx",
            args: {
              path: "nsh-app/ui/Timeline.tsx",
              oldText: "return null;",
              newText: "return <TurnFileChangesBar />;",
            },
            done: true,
            isError: false,
            durationMs: 18,
            result: "ok",
          },
          {
            type: "tool",
            id: "tf-2",
            name: "write",
            summary: "nsh-app/ui/NewHelper.ts",
            args: {
              path: "nsh-app/ui/NewHelper.ts",
              content: "export const VERSION = 1;\nexport function greet() {\n  return 'hi';\n}",
            },
            done: true,
            isError: false,
            durationMs: 12,
            result: "ok",
          },
          {
            type: "tool",
            id: "tf-3",
            name: "edit",
            summary: "src/a/index.ts",
            args: { path: "src/a/index.ts", oldText: "export const a = 1;", newText: "export const a = 2;" },
            done: true,
            isError: false,
          },
          {
            type: "tool",
            id: "tf-4",
            name: "edit",
            summary: "src/b/index.ts",
            args: { path: "src/b/index.ts", oldText: "export const b = 1;", newText: "export const b = 2;" },
            done: true,
            isError: false,
          },
          {
            type: "tool",
            id: "tf-5",
            name: "edit",
            summary: "nsh-app/ui/modelAlpha.ts",
            args: { path: "nsh-app/ui/modelAlpha.ts", oldText: "a", newText: "a1\na2" },
            done: true,
            isError: false,
          },
          {
            type: "tool",
            id: "tf-6",
            name: "edit",
            summary: "nsh-app/ui/modelBeta.ts",
            args: { path: "nsh-app/ui/modelBeta.ts", oldText: "b", newText: "b1\nb2" },
            done: true,
            isError: false,
          },
          {
            type: "tool",
            id: "tf-7",
            name: "edit",
            summary: "nsh-app/ui/modelGamma.ts",
            args: { path: "nsh-app/ui/modelGamma.ts", oldText: "c", newText: "c1" },
            done: true,
            isError: false,
          },
          {
            type: "tool",
            id: "tf-8",
            name: "edit",
            summary: "nsh-app/ui/modelDelta.ts",
            args: { path: "nsh-app/ui/modelDelta.ts" },
            done: true,
            isError: false,
          },
          {
            type: "tool",
            id: "tf-err",
            name: "edit",
            summary: "nsh-app/ui/ignoredFailed.ts",
            args: { path: "nsh-app/ui/ignoredFailed.ts", oldText: "x", newText: "y" },
            done: true,
            isError: true,
            result: "oldText not found",
          },
          { type: "text", text: "已完成所有模块的文件更新与整理。" },
        ],
      },
    ]);
  },
};

function Preview() {
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        <Each of={Object.keys(actions)}>
          {(name) => (
            <View role="button" accessible accessibilityLabel={name()} onPress={() => actions[name() as keyof typeof actions]()}>
              <Text style={{ fontSize: 10, lineHeight: 13 }}>{name()}</Text>
            </View>
          )}
        </Each>
      </View>
      <View style={{ flex: 1, flexDirection: "row" }}>
        <View testID="reader" style={{ flex: 1, minWidth: 0 }}>
          <Timeline wb={wb} p={LIGHT} activeMatchIndex={match} readOnly={readOnly()} />
        </View>
        <If when={wb.editorPane.open()}>
          {() => <EditorPane wb={wb} p={LIGHT} />}
        </If>
      </View>
      <View style={{ height: composerExtraHeight() }} />
      <Text testID="draft">{wb.draft()}</Text>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Text testID="images">{String(wb.images().length)}</Text>
        <If when={imageReads() > 0}>
          <Text testID="reads">{String(imageReads())}</Text>
          <Text testID="previewPath">{wb.lightbox.images()[0]?.rawSrc ?? ""}</Text>
        </If>
      </View>
    </View>
  );
}
mount(Preview);
