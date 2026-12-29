/**
 * 判断 URL query string 是否启用开发态设计系统画廊（`?ui-gallery=1`）。
 */
export function isUiGallerySearch(search: string): boolean {
	return new URLSearchParams(search).get("ui-gallery") === "1";
}
