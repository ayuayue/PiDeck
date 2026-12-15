import assert from "node:assert/strict";
import test from "node:test";
import { watchIdleResourceCache } from "../src/preload/idleResourceCache.ts";

test("only clear substantial unused resources after continuous hiding, once per hide", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const page = Object.assign(new EventTarget(), { hidden: false });
	function hide(hidden) {
		page.hidden = hidden;
		page.dispatchEvent(new Event("visibilitychange"));
	}
	const images = { size: 16 * 1024 ** 2, liveSize: 15 * 1024 ** 2 };
	const clearCache = t.mock.fn();
	const getResourceUsage = t.mock.fn(() => ({ images }));
	const dispose = watchIdleResourceCache({ getResourceUsage, clearCache }, page);
	const tick = (ms = 120_000) => t.mock.timers.tick(ms);
	hide(true);
	tick(119_999);
	hide(false);
	tick();
	assert.equal(getResourceUsage.mock.callCount(), 0);
	hide(true);
	tick();
	assert.equal(clearCache.mock.callCount(), 0);
	images.liveSize = 0;
	tick();
	tick();
	assert.equal(clearCache.mock.callCount(), 1);
	hide(false);
	hide(true);
	tick();
	assert.equal(clearCache.mock.callCount(), 2);
	dispose();
	hide(true);
	tick();
	assert.equal(clearCache.mock.callCount(), 2);
});
