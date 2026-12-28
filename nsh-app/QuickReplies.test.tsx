import { expect, open, test } from "nsh/test";
import { matchQuickReplies, type QuickReplyRule } from "./ui/quickReplies";
import { quickReplyRules } from "./ui/quickReplyRules";

const labels = (text: string) => matchQuickReplies(text, quickReplyRules).map((item) => item.label);

test("优先响应结尾的提问，区分提交、提交并推送和仅推送", () => {
  expect(labels("已修改两个文件，验证通过。**是否提交？**")).toEqual(["提交", "提交并推送"]);
  expect(labels("Would you like me to commit these changes?")).toEqual(["提交", "提交并推送"]);
  expect(labels("文件改好了，要不要我顺便提交？")).toEqual(["提交", "提交并推送"]);
  expect(labels("已提交，要推送吗？")).toEqual(["推送"]);
  expect(labels("要不要提交？先看下，是否需要我运行测试？")).toEqual(["运行测试", "补充用例"]);
});

test("开发、设计、写作与一般对话只推荐一组相关动作", () => {
  expect(labels("测试失败，复现见上文。 ")).toEqual(["排查原因"]);
  expect(labels("改动已完成，尚未测试。")).toEqual(["运行测试", "补充用例"]);
  expect(labels("方案已列出。要我按这个方案实施吗？")).toEqual(["按方案实施", "先评估风险"]);
  expect(labels("布局和配色已经调整。需要我做个预览吗？")).toEqual(["看预览", "换个风格"]);
  expect(labels("两种布局各有优点，你更喜欢哪一版？")).toEqual(["帮我推荐", "对比优缺点"]);
  expect(labels("要不要再润色一下文案？")).toEqual(["更简洁", "更自然"]);
  expect(labels("需要我举个例子吗？")).toEqual(["举个例子", "展开讲讲"]);
  expect(labels("要不要我把讨论结果整理成清单？")).toEqual(["总结要点", "列成清单"]);
  expect(labels("要我继续吗？")).toEqual(["继续"]);
});

test("无关、否定、引用、思考和代码不生成提交建议", () => {
  for (const text of [
    "你好，很高兴见到你。", "已提交并推送。", "要不要提交表单？", "暂时不要提交。", "要我解释如何提交吗？",
    "提交已经完成。还有什么问题吗？", "`是否提交？`", "> 要我提交吗？", "<think>要我提交吗？</think>",
    "下面是示例：\n```md\n是否提交？\n```", "~~~\n是否提交？", "是否需要检查已提交的代码？",
  ]) expect(labels(text)).toEqual([]);
});

test("可注入新规则，优先级与数量上限由引擎控制", () => {
  const extra: QuickReplyRule = {
    matches: ({ ending }) => ending === "要我继续吗",
    replies: ["一", "二", "三"].map((label) => ({ label, prompt: label })),
  };
  expect(matchQuickReplies("要我继续吗？", [extra, ...quickReplyRules])).toEqual(extra.replies.slice(0, 2));
});

test("只读与启动中不显示，点击后只发送一次完整提示词且保留草稿", async () => {
  const app = await open("./testing/PreparingSendPreview.tsx", { width: 820, height: 520, platform: "windows" });
  const submit = "label:快捷回复：提交";
  await app.press("label:加载回复");
  await app.waitFor(submit);
  expect(app.shows("label:快捷回复：提交并推送")).toBe(true);
  await app.press("label:只读");
  expect(app.shows(submit)).toBe(false);
  await app.press("label:只读");
  await app.type("id:composer-input", "还没写完");
  await app.waitFor("text:prep:1");
  expect(app.shows(submit)).toBe(false);
  await app.press("label:完成启动");
  await app.waitFor(submit);
  await app.press(submit);
  await app.waitFor("text:sent:1");
  expect(app.shows("请检查并仅提交本次任务的改动，不要推送。")).toBe(true);
  expect(app.value("id:composer-input")).toBe("还没写完");
  expect(app.shows(submit)).toBe(false);
});

test("点击提交并推送会走普通消息启动流程，等待期间不重复显示操作", async () => {
  const app = await open("./testing/PreparingSendPreview.tsx", { width: 425, height: 480, platform: "windows" });
  await app.press("label:切换暗色");
  await app.press("label:加载回复");
  const push = "label:快捷回复：提交并推送";
  await app.waitFor(push);
  await app.press(push);
  await app.waitFor("text:prep:1");
  expect(app.shows(push)).toBe(false);
  expect(app.shows("text:sent:0")).toBe(true);
  await app.press("label:完成启动");
  await app.waitFor("text:sent:1");
  expect(app.shows("请检查并仅提交本次任务的改动，确认分支和远端后推送。如有无关提交，请先停下确认。")).toBe(true);
});
