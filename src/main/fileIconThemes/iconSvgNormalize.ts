/**
 * 第三方 SVG 图标清洗与规范化（导入期执行，纯字符串函数）。
 *
 * 安全：剥除 <script>/<foreignObject>/<metadata>、所有 on* 事件属性、javascript: URL、编辑器私有命名空间，
 * 配合运行时 <img> + 自定义协议 CSP script-src 'none' 形成三重隔离。
 * 兼容：用最后一个 </svg> 配对（支持嵌套 <svg> 的图标）；始终声明 xmlns:xlink；保留 viewBox 与根继承 fill/stroke。
 */

export function normalizeIconSvg(svgText: string): string | null {
	const cleanSrc = String(svgText)
		.replace(/<\?xml[\s\S]*?\?>/g, "")
		.replace(/<!--[\s\S]*?-->/g, "");

	const startIdx = cleanSrc.indexOf("<svg");
	const endIdx = cleanSrc.lastIndexOf("</svg>");
	if (startIdx === -1 || endIdx <= startIdx) return null;
	const openEnd = cleanSrc.indexOf(">", startIdx);
	if (openEnd < 0 || openEnd > endIdx) return null;

	const rawAttrs = cleanSrc.slice(startIdx + 4, openEnd);
	let inner = cleanSrc
		.slice(openEnd + 1, endIdx)
		.replace(/<script\b[\s\S]*?(?:<\/script\s*>|\/>)/gi, "")
		.replace(/<foreignObject\b[\s\S]*?(?:<\/foreignObject\s*>|\/>)/gi, "")
		.replace(/<title\b[\s\S]*?<\/title>/gi, "")
		.replace(/<desc\b[\s\S]*?<\/desc>/gi, "")
		.replace(/<metadata\b[\s\S]*?<\/metadata>/gi, "")
		.replace(/<sodipodi:[a-zA-Z-]+\b[\s\S]*?(?:<\/sodipodi:[a-zA-Z-]+>|\/>)/gi, "")
		.replace(/<inkscape:[a-zA-Z-]+\b[\s\S]*?(?:<\/inkscape:[a-zA-Z-]+>|\/>)/gi, "")
		// 编辑器私有属性与任意元素上的事件处理器
		.replace(/\s(?:sodipodi|inkscape|serif):[a-zA-Z0-9_-]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g, "")
		.replace(/\son[a-zA-Z0-9_-]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g, "")
		.replace(/\s(?:xlink:)?href\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*'|\s*javascript:[^\s>]+)/gi, "")
		.replace(/\s+xml:space\s*=\s*("[^"]*"|'[^']*')/g, "")
		.trim();

	if (!inner) return null;
	// 过滤只剩空路径 d="" 的空占位定义
	const drawable = inner.replace(/<path\b[^>]*\bd\s*=\s*""[^>]*\/?>/gi, "");
	if (!/<(?:path|rect|circle|g|polygon|polyline|ellipse|line|use)\b/i.test(drawable)) return null;

	let vb = (rawAttrs.match(/\bviewBox\s*=\s*"([^"]+)"/i) || rawAttrs.match(/\bviewBox\s*=\s*'([^']+)'/i) || [])[1];
	if (!vb || !/^[\d\s.eE+-]+$/.test(vb.trim())) {
		const w = parseFloat((rawAttrs.match(/\bwidth\s*=\s*"([^"]+)"/i) || [])[1] || "");
		const h = parseFloat((rawAttrs.match(/\bheight\s*=\s*"([^"]+)"/i) || [])[1] || "");
		vb = w > 0 && h > 0 ? `0 0 ${w} ${h}` : "0 0 24 24";
	}

	const kept = rawAttrs
		.replace(/\s(width|height|viewBox|xml:space)\s*=\s*("[^"]*"|'[^']*')/gi, "")
		.replace(/\sxmlns(?::[a-zA-Z0-9_-]+)?\s*=\s*("[^"]*"|'[^']*')/gi, "")
		.replace(/\s(?:sodipodi|inkscape|serif):[a-zA-Z0-9_-]+\s*=\s*("[^"]*"|'[^']*')/g, "")
		.replace(/\son[a-zA-Z0-9_-]+\s*=\s*("[^"]*"|'[^']*')/g, "")
		.replace(/\s(?!xlink:)[a-zA-Z][a-zA-Z0-9-]*:[a-zA-Z0-9_-]+\s*=\s*("[^"]*"|'[^']*')/g, "")
		.trim();

	const body = inner.replace(/>\s+</g, "><");
	return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${vb.trim()}"${kept ? " " + kept : ""}>${body}</svg>`;
}
