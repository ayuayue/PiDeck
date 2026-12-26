/**
 * Office（docx / 旧版 doc）预览渲染后的统一净化。
 *
 * 安全边界：文档内容不可信——剥掉所有可导航的外链属性、只保留 data:/blob: 图片，
 * 并给图片加懒加载与 no-referrer；点击拦截由预览容器的 onClickCapture 负责。
 */
export function sanitizeRenderedOfficeHtml(root: HTMLElement): void {
	root.querySelectorAll("a[href]").forEach((anchor) => {
		// 保留原地址给悬停提示，但去掉可导航属性（含 target）。
		anchor.setAttribute("title", anchor.getAttribute("href") ?? "");
		anchor.removeAttribute("href");
		anchor.removeAttribute("target");
		anchor.removeAttribute("rel");
	});
	root.querySelectorAll("img").forEach((img) => {
		const src = img.getAttribute("src") ?? "";
		if (!/^(?:data:|blob:)/i.test(src)) img.removeAttribute("src");
		img.setAttribute("loading", "lazy");
		img.setAttribute("referrerpolicy", "no-referrer");
	});
}
