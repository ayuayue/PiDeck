/**
 * 中文 / 标点边界友好的双星号强调插件（原生 micromark `attentionMarkers` 扩展）。
 *
 * 根因：CommonMark §6.2 规定：
 * - 开 `**` 若紧跟标点（`「`/`（`/`"`/`\`` 等）且前接非空白非标点字符（如 `这是**「引用」**`），
 *   不构成 left-flanking delimiter；
 * - 闭 `**` 若前接标点（`」`/`）`/`：`/`:`/`\`` 等）且后接非空白非标点字符（如 `**加粗：**后面`、
 *   `**文字（说明）**紧跟中文`），不构成 right-flanking delimiter；
 * - 同一段连续多个带标点的加粗（如 `看**（括号）**和**测试（1）**吧`）甚至会被 CommonMark
 *   反向错配成把中间的「和」加粗、把两端留成字面量 `**`。
 *
 * 做法：直接通过 `this.data().micromarkExtensions` 扩展 micromark 内置的 `attentionMarkers.null`，
 * 让 CJK 与常见行内标点在词法阶段即可正常作为 `*`/`**` 的开闭边界。
 * - 不影响 `_` 词内下划线（`micromark` 对 `_` 仍执行 `before || !close` 守卫，`snake_case` 零误伤）；
 * - 不影响反斜杠转义（`\*\*`）、行内代码（`` `**...**` ``）、代码块与内侧空白（`a ** b ** c`）；
 * - 零后置 AST 遍历、零额外依赖，兼容流式与静态两套 Streamdown 管线。
 */

const CJK_FRIENDLY_ATTENTION_CHARS = "「」『』（）【】《》〈〉〔〕“”‘’：；，。！？、·—…～()[]\"'`:;!?%.,+-$@#&~";
const CJK_FRIENDLY_ATTENTION_CODES = Array.from(new Set(Array.from(CJK_FRIENDLY_ATTENTION_CHARS, (ch) => ch.codePointAt(0) ?? 0).filter((code) => code > 0)));

type ProcessorData = {
	micromarkExtensions?: unknown[];
};

export function remarkRecoverCjkBold(this: unknown) {
	const data = (this as { data: () => ProcessorData }).data();
	if (!Array.isArray(data.micromarkExtensions)) {
		data.micromarkExtensions = [];
	}
	data.micromarkExtensions.push({
		attentionMarkers: {
			null: CJK_FRIENDLY_ATTENTION_CODES,
		},
	});
}
