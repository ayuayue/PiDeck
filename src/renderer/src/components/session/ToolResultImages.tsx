import { memo, useEffect, useState } from "react";
import { Image as ImageIcon, Loader2 } from "lucide-react";
import type { ImageContent } from "../../../../shared/types";
import { imageContentSrc } from "../../../../shared/imageContentSrc";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { ImageLightbox } from "./ImageLightbox";
import { ImageActionButtons } from "./imageActions";

/** 大图历史只在展开后按文件条目取回；切换会话或折叠后忽略旧请求。 */
type ToolImageOccurrence = { sessionId: string; entryId: string };

export function DeferredToolImages(props: ToolImageOccurrence) {
	// An address change must discard both the pending read and already painted images.
	return <ToolImageOccurrenceView key={JSON.stringify([props.sessionId, props.entryId])} {...props} />;
}

function ToolImageOccurrenceView({ sessionId, entryId }: ToolImageOccurrence) {
	const [images, setImages] = useState<ImageContent[]>();
	const [attempt, retry] = useState(0);
	useEffect(() => {
		let disposed = false;
		void desktopApi.sessions
			.readRecordMessagePage(sessionId, undefined, 1, { beforeEntryId: entryId, includeBeforeEntry: true, entryOnly: true })
			.then((page) => {
				if (!disposed) setImages(page.messages.find((m) => m.meta?.entryId === entryId)?.images ?? []);
			})
			.catch(() => {
				if (!disposed) setImages([]);
			});
		return () => {
			disposed = true;
		};
	}, [sessionId, entryId, attempt]);
	if (!images) return <Loader2 className="size-4 animate-pideck-spin" aria-label={t("tool.loadingFullOutput")} />;
	if (!images.length)
		return (
			<Button
				type="button"
				onClick={() => {
					setImages(undefined);
					retry((n) => n + 1);
				}}
			>
				{t("tool.retry")}
			</Button>
		);
	return <ToolResultImages images={images} />;
}

/** 普通图片保持折叠态可见，两种来源共享预览和保存。 */
export const ToolResultImages = memo(function ToolResultImages(props: { images: ImageContent[] }) {
	const [preview, setPreview] = useState<{ image: ImageContent; index: number } | null>(null);
	const previewSrc = preview ? imageContentSrc(preview.image) : null;
	return (
		<>
			<div className="mt-1 ml-5 flex flex-wrap gap-2 pl-3">
				{props.images.map((image, index) => {
					const src = imageContentSrc(image);
					if (!src) return null;
					const label = t("app.imageAlt", { index: index + 1 });
					return (
						<button key={`${image.mimeType}:${index}`} type="button" className="group/img relative size-24 shrink-0 overflow-hidden rounded-md border border-border-subtle bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-[var(--space-1)]" onClick={() => setPreview({ image, index })} aria-label={label}>
							<img src={src} alt={label} loading="lazy" decoding="async" className="size-full object-cover" />
							<span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity duration-fast group-hover/img:opacity-100">
								<ImageIcon size={18} className="text-white" aria-hidden="true" />
							</span>
						</button>
					);
				})}
			</div>
			{preview && previewSrc ? <ImageLightbox src={previewSrc} alt={t("app.imageAlt", { index: preview.index + 1 })} onClose={() => setPreview(null)} actions={<ImageActionButtons image={preview.image} />} /> : null}
		</>
	);
});
