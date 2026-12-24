import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "../helpers/loadTsCommonJs.mjs";

const { normalizeAllowedLocalFileHtmlUrl, isAllowedLocalFileHtmlUrl, windowsPathToFileUrl } = loadTsCommonJs("src/shared/browserLocalFile.ts");
const { isAllowedBrowserPanelUrl, isAllowedBrowserPanelFrameUrl, isAllowedBrowserPanelGuestNavigation } = loadTsCommonJs("src/main/browser/browserSecurity.ts");

test("local file allowlist accepts only local top-level html files", () => {
	assert.equal(normalizeAllowedLocalFileHtmlUrl("file:///C:/Users/me/My%20Page.html"), "file:///C:/Users/me/My%20Page.html");
	assert.equal(normalizeAllowedLocalFileHtmlUrl("file:///home/me/page.HTM"), "file:///home/me/page.HTM");
	assert.equal(normalizeAllowedLocalFileHtmlUrl("file://localhost/C:/work/index.xhtml#app"), "file:///C:/work/index.xhtml#app");
	for (const url of ["file:///C:/secret.txt", "file:///C:/work/", "file://server/share/page.html", "file:///C:/work/a%2Fb.html", "file:///C:/work/a%5Cb.html", "file:///C:/work/page.html/", "javascript:alert(1)", "http://localhost/page.html", "data:text/html,<h1>x</h1>"]) {
		assert.equal(isAllowedLocalFileHtmlUrl(url), false, `${url} must be rejected`);
	}
});

test("windowsPathToFileUrl converts drive paths cleanly and ignores non-drive inputs", () => {
	assert.equal(windowsPathToFileUrl("C:\\Users\\me\\My Page.html"), "file:///C:/Users/me/My%20Page.html");
	assert.equal(windowsPathToFileUrl("d:/work/中文.xhtml#top"), "file:///D:/work/%E4%B8%AD%E6%96%87.xhtml#top");
	assert.equal(windowsPathToFileUrl("C:\\Users\\me\\secret.txt"), "file:///C:/Users/me/secret.txt");
	assert.equal(windowsPathToFileUrl("https://example.test/"), null);
	assert.equal(windowsPathToFileUrl("file:///C:/a.html"), null);
	assert.equal(windowsPathToFileUrl("\\\\server\\share\\a.html"), null);
});

test("browser navigation policy allows file HTML only as a top-level panel document, never for Agent MCP, subframes or redirects", () => {
	for (const url of ["http://127.0.0.1:5173/", "https://example.test/app", "about:blank"]) {
		assert.equal(isAllowedBrowserPanelUrl(url), true, url);
		assert.equal(isAllowedBrowserPanelFrameUrl(url, true), true, url);
	}
	for (const url of ["file:///C:/work/page.html", "file:///home/me/page.htm"]) {
		// Agent MCP 的 browser_navigate 共用 isAllowedBrowserPanelUrl，必须保持拒绝本地 file://。
		assert.equal(isAllowedBrowserPanelUrl(url), false, `${url} must stay blocked for Agent navigation`);
		assert.equal(isAllowedBrowserPanelFrameUrl(url, true), true, `${url} allowed in panel main frame`);
		assert.equal(isAllowedBrowserPanelFrameUrl(url, false), false, `${url} must not load inside a child frame`);
	}
	for (const url of ["file:///C:/work/secret.txt", "file://server/share/page.html", "chrome://settings", "devtools://devtools/bundled/inspector.html", "javascript:alert(1)"]) {
		assert.equal(isAllowedBrowserPanelUrl(url), false, url);
		assert.equal(isAllowedBrowserPanelFrameUrl(url, true), false, url);
	}
	assert.equal(isAllowedBrowserPanelFrameUrl("http://127.0.0.1:5173/frame", false), true);

	// guest 导航/重定向矩阵
	assert.equal(isAllowedBrowserPanelGuestNavigation("about:blank", "file:///C:/work/page.html", true, "navigate"), true);
	assert.equal(isAllowedBrowserPanelGuestNavigation("http://127.0.0.1:5173/", "file:///C:/work/page.html", false, "navigate"), false);
	assert.equal(isAllowedBrowserPanelGuestNavigation("http://127.0.0.1:5173/", "file:///C:/work/page.html", true, "redirect"), false);
	assert.equal(isAllowedBrowserPanelGuestNavigation("pideck-html://browser/demo.html/11111111-1111-1111-1111-111111111111", "https://example.test/", true, "navigate"), false);
	assert.equal(isAllowedBrowserPanelGuestNavigation("file:///C:/work/a.html", "https://example.test/", true, "navigate"), true);
});
