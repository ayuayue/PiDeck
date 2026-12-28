import type { QuickReplyRule } from "./quickReplies";

// 只认提出下一步的措辞，不因正文提到了某个动作就建议执行。
const offer = /是否|要不要|要我|需要我|需不需要|想让我|可以帮你|我可以|要继续|接下来可以|(?:^|[，,]\s*)(?:要|需要|继续)|\b(?:shall i|should i|would you like me to|do you want me to|i can)\b/i;

function gitOffer(ending: string, action: RegExp): boolean {
  const clause = (ending.split(/[，,；;]/).pop()?.trim() ?? "").replace(/要不要|需不需要/g, "是否");
  if (!action.test(clause) || !(offer.test(clause) || /^(?:提交|推送).{0,12}吗$/.test(clause))) return false;
  return !/不(?:要|用|需要|提交|推送)|暂不|别提交|禁止|已(?:经)?(?:提交|推送)|如何|怎么|解释|检查是否|提交(?:表单|申请|订单|反馈|材料|任务)|通知|消息|\b(?:not|already|explain|how)\b/i.test(clause);
}

export const quickReplyRules: readonly QuickReplyRule[] = [
  {
    matches: ({ ending }) => gitOffer(ending, /提交|\bcommit\b/i),
    replies: [
      { label: "提交", prompt: "请检查并仅提交本次任务的改动，不要推送。" },
      { label: "提交并推送", prompt: "请检查并仅提交本次任务的改动，确认分支和远端后推送。如有无关提交，请先停下确认。" },
    ],
  },
  {
    matches: ({ ending }) => gitOffer(ending, /推送|\bpush\b/i),
    replies: [{ label: "推送", prompt: "请核对分支、远端和待推送的提交，只在确认均属于本次任务后推送。" }],
  },
  {
    matches: ({ ending }) => /测试失败|验证未通过|仍然报错|未能复现|tests? failed/i.test(ending),
    replies: [{ label: "排查原因", prompt: "请先复现问题，定位原因并说明最小修复方案。" }],
  },
  {
    matches: ({ ending }) => /尚未测试|未跑测试|未运行测试|未验证|not tested/i.test(ending) ||
      (offer.test(ending) && /测试|验证|\btests?\b/i.test(ending)),
    replies: [
      { label: "运行测试", prompt: "请运行与本次改动直接相关的测试，说明结果和未覆盖的部分。" },
      { label: "补充用例", prompt: "请针对这次改动补充关键边界和回归用例，并运行验证。" },
    ],
  },
  {
    matches: ({ ending }) => /选哪|倾向哪|更喜欢哪|偏好哪|哪个方案|which (?:one|option|approach)/i.test(ending),
    replies: [
      { label: "帮我推荐", prompt: "请根据我的目标推荐一个方案，简要说明理由。" },
      { label: "对比优缺点", prompt: "请对比这些方案的优缺点、成本和适用场景。" },
    ],
  },
  {
    matches: ({ text, ending }) => /配色|排版|布局|视觉|设计稿|界面|原型|深色模式|浅色模式|\b(?:layout|mockup|ui)\b/i.test(text) &&
      /预览|效果图|一版|换个风格|调整|细化|优化|设计稿|preview|variant/i.test(ending),
    replies: [
      { label: "看预览", prompt: "请展示当前设计的实际预览，标出关键变化。" },
      { label: "换个风格", prompt: "请保留功能和信息层级，再给一版视觉风格不同的方案供对比。" },
    ],
  },
  {
    matches: ({ ending }) => offer.test(ending) && /实施|实现|执行计划|开始动手|开始修改|按.{0,12}方案|implement|proceed/i.test(ending),
    replies: [
      { label: "按方案实施", prompt: "请按上述方案实施，完成后验证并说明结果。" },
      { label: "先评估风险", prompt: "先不要改动，请说明方案的主要风险和回退方式。" },
    ],
  },
  {
    matches: ({ ending }) => /润色|改写|调整语气|精简文案|rewrite|rephrase/i.test(ending),
    replies: [
      { label: "更简洁", prompt: "请保留关键信息，改写得更简洁。" },
      { label: "更自然", prompt: "请保持原意，把语气改得更自然、口语化。" },
    ],
  },
  {
    matches: ({ ending }) => offer.test(ending) && /举例|例子|示例|展开|详细解释|example|explain/i.test(ending),
    replies: [
      { label: "举个例子", prompt: "请用一个具体例子说明。" },
      { label: "展开讲讲", prompt: "请展开讲讲关键步骤和背后的原因。" },
    ],
  },
  {
    matches: ({ ending }) => offer.test(ending) && /总结|提炼|整理成|列个清单|summarize|checklist/i.test(ending),
    replies: [
      { label: "总结要点", prompt: "请用三句话总结最重要的结论。" },
      { label: "列成清单", prompt: "请把下一步整理成可执行的清单，按优先级排序。" },
    ],
  },
  {
    matches: ({ ending }) => /是否继续|要不要继续|需要我继续|要我继续|继续吗|shall i continue/i.test(ending),
    replies: [{ label: "继续", prompt: "请从刚才停下的地方继续。" }],
  },
];
