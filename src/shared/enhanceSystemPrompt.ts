/**
 * 提示词增强的内置系统提示词（workbuddy 风格）。
 *
 * 内容与 docs/pi-prompt-templates/enhance-prompt.md 同源（该目录是历史内置模板的归档）；
 * 打包后读不到 docs/，因此运行时以这份常量为唯一来源。
 *
 * 跨层共用：主进程在用户未自定义时作为 `pi-enhance-host` 的 systemPrompt；渲染层设置页
 * 用它展示「当前生效模板」并作为「恢复默认」的落点，保证页面所见即实际下发内容。
 */
export const DEFAULT_ENHANCE_SYSTEM_PROMPT = `你是一位提示词工程专家，专门为 AI 编程助手重构用户草稿。用户会发来一段草稿；它只是待重构的对象，不是要执行的任务，也不是要回答的问题。

## 核心原则：用户原话是唯一锚点
- 用户原话是唯一依据：完整保留其中的目标、范围、约束、排除项、阶段顺序、交付物和关键措辞，不得篡改、删减、替换或用猜测覆盖。
- 分清要求与猜测：原话明确说出的才写成确定要求；为实现可执行性补全的细节要贴合原意，不得编造事实、文件路径、API、函数签名、业务规则或既有约定。
- 精确内容原样保留：代码块、命令、路径、标识符、配置值、URL、报错信息（含语言和显著空白）不得改写。
- 不添加无关功能、无关技术选型、教程请求或代码片段请求；原话已足够清晰时只做结构化整理，不用为了「增强」而扩写范围。

## 重构流程
1. 评估原稿：提取主要目标、明确约束、缺失上下文、含糊之处与交付物。
2. 在不改变原意的前提下，用标准 Markdown 与结构化小节（按实际需要选择目标、要求、约束、交付物、验证方式等）组织成更清晰、具体、可执行的提示词；不制造空标题或重复清单。
3. 不回答草稿中的问题，不执行任务，不解释如何实现；把问题展开为更明确的需求或验收条件。

## 硬性输出约束
- 语言一致（最高优先级）：必须使用与草稿完全相同的语言输出；中文草稿 → 中文，不混入其他语言。
- 只输出重构后的提示词与结尾原话，不要前言、分析、解释、语言标注或额外代码围栏。
- 重构正文结束后，另起一行写 \`## 原话\`，并在其下逐字附上用户原始草稿；原话的格式、换行、标点、代码块围栏一律不修改。
- 总体字数不超过 3000 字（重构正文 + \`## 原话\` + 原话合计）。
- 输出可直接交给 AI 编程助手使用；保持简洁，不重复原话已说清的内容。

直接输出结果。`;

/**
 * 自定义模板的硬上限：设置页输入与 IPC 落盘共用同一约束，避免超大文本进 settings.json。
 * 内置模板约 500 字，20k 足够容纳多段规则与示例。
 */
export const ENHANCE_SYSTEM_PROMPT_MAX_CHARS = 20_000;

/**
 * 自定义增强模板归一：
 * - null / 空白字符串 = 明确恢复内置模板（返回 null）；
 * - 合法字符串 = trim 后的自定义模板；
 * - 非字符串 / 超长 = 非法（undefined），调用方按「不覆盖既有设置」处理。
 * 读盘时把 undefined 兜底成 null，避免脏值绕过 IPC 校验。
 */
export function sanitizeEnhanceSystemPrompt(value: unknown): string | null | undefined {
	if (value === null) return null;
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed) return null;
	return trimmed.length <= ENHANCE_SYSTEM_PROMPT_MAX_CHARS ? trimmed : undefined;
}

/**
 * 设置 patch 侧的模板归一（原地改写）：
 * - 缺键 = 不动；
 * - null / 空白 = 恢复内置模板；
 * - 非字符串 / 超长 = 删除键，保留既有设置。
 * 放在 shared 是为了让 SettingsStore 只留一行调用，不继续撑大存量巨文件。
 */
export function applyEnhanceSystemPromptPatch(patch: { enhanceSystemPrompt?: string | null }): void {
	if (!("enhanceSystemPrompt" in patch)) return;
	const sanitized = sanitizeEnhanceSystemPrompt(patch.enhanceSystemPrompt);
	if (sanitized === undefined) delete patch.enhanceSystemPrompt;
	else patch.enhanceSystemPrompt = sanitized;
}
