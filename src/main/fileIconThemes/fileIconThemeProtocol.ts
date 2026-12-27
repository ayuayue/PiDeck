/**
 * pideck-icon-theme://<packKey>/assets/xxx 本地图标资源协议。
 * 只读取 userData/file-icon-themes/<key>/ 下真实存在的 .svg/.png 文件；响应头强制 CSP script-src 'none'，
 * 配合渲染层 <img> 加载使任何第三方 SVG 都无法执行脚本。
 */
import { protocol } from "electron";
import { iconThemesDir } from "./FileIconThemeStore";
import { readIconAssetForProtocol } from "./iconThemeDisk";

export const FILE_ICON_THEME_SCHEME = "pideck-icon-theme";

let registered = false;

export function registerFileIconThemeProtocol(): void {
	if (registered) return;
	registered = true;
	protocol.handle(FILE_ICON_THEME_SCHEME, async (request) => {
		try {
			const url = new URL(request.url);
			let key = "";
			let rel = "";
			try {
				key = decodeURIComponent(url.host);
				rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
			} catch {
				return new Response("bad path", { status: 400 });
			}
			const asset = await readIconAssetForProtocol(iconThemesDir(), key, rel);
			if (!asset) return new Response("not found", { status: 404 });
			return new Response(new Uint8Array(asset.data), {
				headers: {
					"Content-Type": asset.mime,
					"Cache-Control": "public, max-age=3600",
					"Content-Security-Policy": "default-src 'none'; script-src 'none'",
				},
			});
		} catch {
			return new Response("not found", { status: 404 });
		}
	});
}
