import type { BrowserAnnotation, BrowserAnnotationDevice, BrowserAnnotationInspectInput, BrowserAnnotationInspectResult } from "../../../../../shared/types/browserAnnotation";

export type AnnotationInspectFn = (input: BrowserAnnotationInspectInput) => Promise<BrowserAnnotationInspectResult>;

/**
 * 页面刷新/设备切换/进入批注模式时按 selector 重新定位元素：
 * - 设备模式变化时，旧视口下的区域框选坐标已失效 → 标记 stale；
 * - tag 或名称明显变化 → 标记 stale（不把旧评论错绑到新元素）；
 * - inspect 本身失败（页面正在加载/未就绪）→ 保留原状，不误判失效。
 */
export async function revalidateBrowserAnnotationItems(inspect: AnnotationInspectFn, items: readonly BrowserAnnotation[], currentDevice?: BrowserAnnotationDevice): Promise<BrowserAnnotation[]> {
	return Promise.all(
		items.map(async (annotation): Promise<BrowserAnnotation> => {
			if (annotation.target.kind !== "element") {
				if (currentDevice && annotation.page.device !== currentDevice) return { ...annotation, stale: true };
				return annotation;
			}
			const result = await inspect({ kind: "selector", selector: annotation.target.selector, direction: "self" });
			if (!result.ok) return annotation;
			if (!result.target || result.target.kind !== "element") return { ...annotation, stale: true };
			if (result.target.tag !== annotation.target.tag) return { ...annotation, stale: true };
			const oldName = (annotation.target.name || "").trim();
			const nextName = (result.target.name || "").trim();
			if (oldName && nextName && oldName.slice(0, 20) !== nextName.slice(0, 20)) return { ...annotation, stale: true };
			return { ...annotation, stale: false, target: result.target, page: { ...annotation.page, ...result.page, ...(currentDevice ? { device: currentDevice } : {}) } };
		}),
	);
}
