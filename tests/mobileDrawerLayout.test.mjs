import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const drawer = readFileSync(new URL("../src/renderer/src/web/WebMobileDrawer.tsx", import.meta.url), "utf8");
const webCss = readFileSync(new URL("../src/renderer/src/web/web.css", import.meta.url), "utf8");

test("phone drawer uses the three sidebar tabs and keeps footer actions in settings", () => {
	assert.match(drawer, /data-testid=\{`mobile-drawer-tab-\$\{item\.id\}`\}/);
	assert.match(drawer, /id: "active"/);
	assert.match(drawer, /id: "chats"/);
	assert.match(drawer, /id: "projects"/);
	assert.match(drawer, /labelKey: "app\.sidebarActive"/);
	assert.match(drawer, /labelKey: "app\.sidebarChats"/);
	assert.match(drawer, /labelKey: "app\.sidebarProjects"/);
	assert.match(drawer, /data-testid="mobile-drawer-settings"/);
	assert.match(drawer, /data-testid="mobile-drawer-compose"/);
	assert.match(drawer, /title=\{t\("settings\.title"\)\}/);
	assert.match(drawer, /mobile-drawer-settings/);
	const footer = drawer.slice(drawer.indexOf("<footer"), drawer.indexOf("</footer>"));
	assert.doesNotMatch(footer, /mobileAccessory/);
	assert.doesNotMatch(drawer, /min-h-14/);
	assert.match(webCss, /\.mobile-drawer-settings button/);
});
