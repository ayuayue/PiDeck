import { expect, test } from "nsh/test";
import { coreApi, type ChatImage, type HistoryItem } from "./ui/api";
import { createWorkbench, mergeLiveTurnMessages, type UiMessage } from "./ui/workbench";

const screenshot: ChatImage = {
  type: "image", mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=",
};

function liveUser(text = "看图"): HistoryItem {
  return { id: "live-user-1", kind: "user", text: `${text}\n[图片]`, imageCount: 1 };
}

test("带图实时快照合并后仍用落盘消息 ID 读取当前分支的原图", async () => {
  const calls: string[] = [];
  const wb = createWorkbench({
    ...coreApi,
    messageImages: async (sessionId, messageId) => {
      calls.push(`${sessionId}:${messageId}`);
      if (messageId !== "persisted-user") throw new Error("当前分支未找到该用户消息");
      return [screenshot];
    },
  });
  try {
    wb.selectedSessionId.set("session-a");
    wb.timeline.set(mergeLiveTurnMessages([
      { id: "persisted-user", kind: "user", text: "看图", imageCount: 1 },
    ], [liveUser()]));
    expect(await wb.readImages(wb.timeline()[0])).toEqual([screenshot]);
    expect(calls).toEqual(["session-a:persisted-user"]);
    expect(wb.timeline()[0].id).toBe("persisted-user");
    expect(wb.timeline()[0].images).toEqual([screenshot]);
    expect(wb.toast()).toBe(null);
  } finally { wb.goHome(); }
});

test("实时快照保留已读取原图与渲染标识，不重复查询历史", async () => {
  let reads = 0;
  const wb = createWorkbench({ ...coreApi, messageImages: async () => { reads++; return [screenshot]; } });
  try {
    const previous: UiMessage = {
      id: "persisted-user", renderKey: "local-render", kind: "user", text: "看图", images: [screenshot], imageCount: 1,
    };
    wb.timeline.set(mergeLiveTurnMessages([previous], [liveUser()]));
    expect(wb.timeline()[0].renderKey).toBe("local-render");
    expect(await wb.readImages(wb.timeline()[0])).toEqual([screenshot]);
    expect(reads).toBe(0);
  } finally { wb.goHome(); }
});

test("真实消息回显仍能替换乐观 ID，不将图片附到不同的用户消息", () => {
  const pending: UiMessage = { id: "local-1", kind: "user", text: "看图", images: [screenshot], imageCount: 1 };
  const echoed = mergeLiveTurnMessages([pending], [{ ...liveUser(), id: "echoed-user" }]);
  expect(echoed.length).toBe(1);
  expect(echoed[0].id).toBe("echoed-user");
  expect(echoed[0].images).toEqual([screenshot]);
  const distinct = mergeLiveTurnMessages([pending], [liveUser("另一条提问")]);
  expect(distinct.length).toBe(2);
  expect(distinct[1].id).toBe("live-user-1");
  expect(distinct[1].images).toBe(undefined);
});
