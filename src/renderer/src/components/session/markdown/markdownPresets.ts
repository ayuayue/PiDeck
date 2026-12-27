/**
 * Static Markdown plugin presets kept behind the lazy `MarkdownStreamImpl` boundary.
 *
 * Why separate: FileDiffViewer and ScratchPadPanel are mounted/referenced on the
 * initial chunk graph. Importing rehype-katex / remark-* directly from those panels
 * pulls the entire `vendor-markdown` chunk (~1.7 MB) into index.html modulepreload.
 */
import rehypeKatex from "rehype-katex";
import remarkBreaks from "remark-breaks";
import remarkMath from "remark-math";
import type { Streamdown } from "streamdown";
import type { Plugin } from "unified";
import type { Element, Root, Text } from "hast";
import { remarkInlineMathGuard } from "../../../utils/markdownInlineMath";
import { remarkGfmNoSingleTilde, remarkRecoverBoldAutolinks } from "../../../utils/markdownPlugins";
import { UNTRUSTED_MARKDOWN_REHYPE_PLUGINS } from "../markdownSanitize";

export type MarkdownStreamPreset = "file-preview" | "scratch-pad";

/*
 * 自写 rehype 插件：把文本节点里的 ==text== 模式转成 <mark>text</mark>。
 * 这是 unified v11 / remark v14+ 环境下的稳定方案。
 */
const rehypeHighlightMark: Plugin<[], Root> = () => {
	return (tree) => {
		const walker = (nodes: Root["children"]) => {
			for (let i = 0; i < nodes.length; i++) {
				const node = nodes[i];
				if (node.type === "element" && node.children) {
					walker(node.children as (Text | Element)[]);
				}
				if (node.type === "text") {
					const textNode = node as Text;
					const { value } = textNode;
					const regex = /==([^=\n]+)==/g;
					const children: (Text | Element)[] = [];
					let match: RegExpExecArray | null;
					let lastIndex = 0;

					while ((match = regex.exec(value)) !== null) {
						if (match.index > lastIndex) {
							children.push({ type: "text", value: value.slice(lastIndex, match.index) });
						}
						children.push({
							type: "element",
							tagName: "mark",
							properties: {},
							children: [{ type: "text", value: match[1] }],
						});
						lastIndex = regex.lastIndex;
					}

					if (children.length === 0) continue;
					if (lastIndex < value.length) {
						children.push({ type: "text", value: value.slice(lastIndex) });
					}
					nodes.splice(i, 1, ...children);
					i += children.length - 1;
				}
			}
		};
		walker(tree.children);
	};
};

// 模块级稳定常量：内联数组会让 MarkdownStream memo 失效并重复整篇解析。
const FILE_PREVIEW_REMARK_PLUGINS: Parameters<typeof Streamdown>[0]["remarkPlugins"] = [remarkGfmNoSingleTilde, remarkRecoverBoldAutolinks];
// 文件预览同样渲染不可信内容：复用统一净化序列，KaTeX 产物在 sanitize 之后生成。
const FILE_PREVIEW_REHYPE_PLUGINS: Parameters<typeof Streamdown>[0]["rehypePlugins"] = [...UNTRUSTED_MARKDOWN_REHYPE_PLUGINS, rehypeKatex];

const SCRATCH_PAD_REMARK_PLUGINS: Parameters<typeof Streamdown>[0]["remarkPlugins"] = [remarkGfmNoSingleTilde, remarkRecoverBoldAutolinks, remarkInlineMathGuard, remarkMath, remarkBreaks];
const SCRATCH_PAD_REHYPE_PLUGINS: Parameters<typeof Streamdown>[0]["rehypePlugins"] = [rehypeKatex, rehypeHighlightMark];

const PRESETS: Record<
	MarkdownStreamPreset,
	{
		remarkPlugins: Parameters<typeof Streamdown>[0]["remarkPlugins"];
		rehypePlugins: Parameters<typeof Streamdown>[0]["rehypePlugins"];
	}
> = {
	"file-preview": {
		remarkPlugins: FILE_PREVIEW_REMARK_PLUGINS,
		rehypePlugins: FILE_PREVIEW_REHYPE_PLUGINS,
	},
	"scratch-pad": {
		remarkPlugins: SCRATCH_PAD_REMARK_PLUGINS,
		rehypePlugins: SCRATCH_PAD_REHYPE_PLUGINS,
	},
};

export function resolveMarkdownPresetPlugins(preset?: MarkdownStreamPreset): {
	remarkPlugins?: Parameters<typeof Streamdown>[0]["remarkPlugins"];
	rehypePlugins?: Parameters<typeof Streamdown>[0]["rehypePlugins"];
} {
	return preset ? PRESETS[preset] : {};
}
