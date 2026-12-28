export interface QuickReply {
  label: string;
  prompt: string;
}

export interface QuickReplyRule {
  matches: (context: { text: string; ending: string }) => boolean;
  replies: readonly QuickReply[];
}

/** 顺序即优先级。只展示一组，不把不同场景的建议拼成一排。 */
export function matchQuickReplies(markdown: string, rules: readonly QuickReplyRule[]): QuickReply[] {
  const text = markdown
    .replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, " ")
    .replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, " ")
    .replace(/^[ \t]*>.*$/gm, " ")
    .replace(/`[^`\n]+`|\]\([^\n)]*\)/g, " ")
    .replace(/[*_~]/g, "")
    .trim().slice(-600);
  if (!text) return [];
  const ending = text.split(/[。！？!?\n]|\.\s/).map((part) => part.trim()).filter(Boolean).pop() ?? "";
  const rule = rules.find((rule) => rule.matches({ text, ending }));
  return rule ? rule.replies.slice(0, 2) : [];
}
