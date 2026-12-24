import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { type ModelVendorBrand, resolveModelVendorBrand } from "./modelVendorBrand";
import { MODEL_VENDOR_MARKS } from "./modelVendorMarks";

/**
 * 模型行首的厂商图标：浅色画布用彩色版，深色画布用单色遮罩（跟随所在行的文字色）。
 * 深浅切换走 `dark:` 变体，不订阅主题状态——图标是纯装饰，不该让列表为它重渲染。
 */

const dataUrlCache = new Map<string, string>();

function svgDataUrl(svg: string): string {
	let url = dataUrlCache.get(svg);
	if (url === undefined) {
		url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
		dataUrlCache.set(svg, url);
	}
	return url;
}

function monoMaskStyle(url: string): CSSProperties {
	return { maskImage: `url("${url}")`, maskRepeat: "no-repeat", maskPosition: "center", maskSize: "contain" };
}

interface ModelVendorMarkProps {
	/** 直接指定厂商；不给就按 modelId / modelName 解析。 */
	brand?: ModelVendorBrand | null;
	modelId?: string;
	modelName?: string;
	className?: string;
}

/** 认不出厂商时渲染 null：宁可少一个图标，也不给错一个。 */
export function ModelVendorMark({ brand, modelId, modelName, className }: ModelVendorMarkProps) {
	const id = brand ?? resolveModelVendorBrand(modelId, modelName);
	const mark = id ? MODEL_VENDOR_MARKS[id] : undefined;
	if (!id || !mark) return null;
	const colorUrl = svgDataUrl(mark.color);
	if (!mark.mono) return <img src={colorUrl} alt="" aria-hidden="true" draggable={false} className={cn("size-4 shrink-0 object-contain", className)} />;
	return (
		<>
			<img src={colorUrl} alt="" aria-hidden="true" draggable={false} className={cn("size-4 shrink-0 object-contain dark:hidden", className)} />
			<span aria-hidden="true" className={cn("hidden size-4 shrink-0 bg-current dark:block", className)} style={monoMaskStyle(svgDataUrl(mark.mono))} />
		</>
	);
}
