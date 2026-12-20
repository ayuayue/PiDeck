import type { Element, Root } from "hast";
import type { ReactNode } from "react";

// 按排版单元而非源码字符分组。只划分已解析的顶层元素，不切开列表、围栏、引用或表格。
const BLOCKS_PER_PAGE = 16;

/** 在 sanitize 和标题锚点之后执行。组内沿用 Streamdown 段距，屏外仍保留真实尺寸和完整 DOM。 */
export function rehypeReadingBlocks() {
	return (tree: Root) => {
		if (tree.children.length < BLOCKS_PER_PAGE * 2) return;
		const pages: Element[] = [];
		let count = 0;
		for (const child of tree.children) {
			if (child.type === "doctype") return;
			if (!pages.length || (child.type === "element" && count === BLOCKS_PER_PAGE)) {
				pages.push({ type: "element", tagName: "div", properties: { dataReadingBlock: "", className: ["space-y-4"] }, children: [] });
				count = 0;
			}
			pages[pages.length - 1].children.push(child);
			if (child.type === "element") count++;
		}
		if (pages.length > 1) tree.children = pages;
	};
}

/** 仅在硬换行处分组；保留换行符，避免改变 textContent、折行和复制结果。 */
export function plainReadingBlocks(text: string): ReactNode {
	if (text.length < 8192) return text;
	let start = 0;
	const parts: ReactNode[] = [];
	while (start < text.length) {
		const next = text.indexOf("\n", start + 4096);
		const end = next === -1 ? text.length : next + 1;
		if (!start && end === text.length) return text;
		parts.push(
			<span className="block [contain:layout_paint]" key={start}>
				{text.slice(start, end)}
			</span>,
		);
		start = end;
	}
	return parts;
}
