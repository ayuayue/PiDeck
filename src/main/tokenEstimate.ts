/**
 * 主进程共享的上下文 token 估算器（pi 会话文件 & DSH 消息流共用同一口径）。
 *
 * 为什么不用「字符数 ÷ 4」：该公式对英文接近成立，但对中文严重高估分母——
 * 中文一个汉字通常就是一个 token（含 BPE 合并后平均略高于 1，取 1.5 已经偏保守），
 * 英文/代码约 4 字符一个 token。混排文本按两类字符分别加权后再求和，
 * 否则中文对话的「对话占比」会被系统性低估，「系统+工具」段被反向放大。
 */

/** CJK 范围：中日韩统一表意 + 扩展A + 全角符号 + 假名 + 谚文。 */
function isCjkChar(code: number): boolean {
	return (
		(code >= 0x4e00 && code <= 0x9fff) || // CJK 统一表意
		(code >= 0x3400 && code <= 0x4dbf) || // 扩展 A
		(code >= 0x3000 && code <= 0x303f) || // CJK 标点
		(code >= 0xff00 && code <= 0xffef) || // 全角/半角形式
		(code >= 0x3040 && code <= 0x30ff) || // 假名
		(code >= 0xac00 && code <= 0xd7af) || // 谚文音节
		(code >= 0x1100 && code <= 0x11ff) // 谚文字母
	);
}

/**
 * 把混排文本折算成 token 估算：中文按 1.5 字/token，其余按 4 字符/token，向上取整。
 * 这是估算而非精确分词——用于圆环「对话/系统+工具」分段展示，误差可接受且方向稳定。
 */
export function estimateTokensFromText(text: string): number {
	if (!text) return 0;
	// 回合结束统计工具输出时，代码/日志常有数 MiB。低于首个 CJK 区间的字符
	// 都是单码元、同一权重，跳过整段前缀，避免逐字符创建字符串。
	const start = text.search(/[\u1100-\uffff]/);
	if (start < 0) return Math.ceil(text.length / 4);
	let cjk = 0;
	let count = text.length;
	for (let i = start; i < text.length; i++) {
		const code = text.codePointAt(i) ?? 0;
		if (code < 0x1100) continue;
		if (isCjkChar(code)) cjk++;
		else if (code > 0xffff) {
			// 补充平面字符（如 emoji）占两个码元，但沿用原来 for…of 的单码点计数。
			count--;
			i++;
		}
	}
	return Math.ceil(cjk / 1.5 + (count - cjk) / 4);
}

/**
 * 估算任意 JSON 值序列化后的 token 数。工具调用参数/工具结果没有纯文本形态，
 * 统一按序列化字符数折算；结果侧超过 bytesCap 就截断采样，避免单个巨型读文件把估算撑爆。
 */
export function estimateTokensFromJsonValue(value: unknown, bytesCap = 64 * 1024): number {
	if (value == null) return 0;
	let text: string;
	try {
		text = typeof value === "string" ? value : JSON.stringify(value);
	} catch {
		return 0;
	}
	if (text.length > bytesCap) text = text.slice(0, bytesCap);
	return estimateTokensFromText(text);
}
