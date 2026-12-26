import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { t } from "../../../i18n";
import { sanitizeRenderedOfficeHtml } from "./sanitizeOfficePreview";

/**
 * 旧版 Word（.doc，OLE 复合文档）只读预览：@file-viewer/doc 解析 MS-DOC 后
 * 输出 HTML（段落/表格/图片），解析库只在本 chunk 里按需加载。
 *
 * 安全边界：文档内容不可信——解析库内部用 DOMPurify 清洗，且默认拦截外链与
 * 外链图片（external*Policy: "block"）；挂载后再统一走 sanitizeRenderedOfficeHtml，
 * 点击拦截由容器上的 onClickCapture 负责，预览区永远不会导航或加载第三方资源。
 */
export default function DocPreview(props: { bytes: Uint8Array }) {
	const bodyRef = useRef<HTMLDivElement>(null);
	const [rendering, setRendering] = useState(true);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		const body = bodyRef.current;
		if (!body) return;
		let cancelled = false;
		setRendering(true);
		setError(null);
		body.replaceChildren();
		void (async () => {
			try {
				// 懒加载：只有真正打开 .doc 才加载 @file-viewer/doc 及其 DOMPurify 依赖。
				const { parseMsDoc, renderMsDoc, mountMsDoc } = await import("@file-viewer/doc");
				if (cancelled) return;
				// 传副本：解析器会保留数据引用，避免与其他预览共用同一视图。
				const copy = props.bytes.slice();
				const parsed = parseMsDoc(copy.buffer as ArrayBuffer);
				const rendered = renderMsDoc(parsed, {
					externalLinkPolicy: "block",
					externalResourcePolicy: "block",
				});
				if (cancelled) return;
				mountMsDoc(body, rendered);
				sanitizeRenderedOfficeHtml(body);
				setRendering(false);
			} catch (e) {
				if (cancelled) return;
				setError(e instanceof Error ? e.message : String(e));
				setRendering(false);
			}
		})();
		return () => {
			cancelled = true;
			body.replaceChildren();
		};
	}, [props.bytes]);

	return (
		<div
			className="relative flex h-full w-full flex-col overflow-hidden bg-muted/40"
			onClickCapture={(event) => {
				if ((event.target as HTMLElement).closest("a")) event.preventDefault();
			}}
		>
			{/* mountMsDoc 会往容器里写入 <style> 与 .msdoc-root 正文，自管内部滚动。 */}
			{/* scroll-ok: text——第三方解析器输出的单个文档，非可拆分的重复消息行。 */}
			<div ref={bodyRef} className="h-full w-full overflow-auto" />
			{rendering && !error && (
				<div className="absolute inset-0 grid place-items-center bg-background/60">
					<span className="inline-flex items-center gap-2 text-caption text-muted-foreground">
						<Loader2 size={14} className="animate-pideck-spin" aria-hidden="true" />
						{t("common.loading")}
					</span>
				</div>
			)}
			{error && <div className="absolute inset-0 grid place-items-center p-6 text-center text-caption text-destructive">{t("editor.previewFailed", { error })}</div>}
		</div>
	);
}
