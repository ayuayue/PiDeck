import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "../helpers/loadTsCommonJs.mjs";

const electronStub = { nativeImage: { createFromBuffer: () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) }) } };
const { BrowserAnnotationService } = loadTsCommonJs("src/main/browser/BrowserAnnotationService.ts", { stubs: { electron: electronStub } });
const { BrowserAgentError } = loadTsCommonJs("src/main/browser/browserErrors.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));

const PAGE_STATE = {
	url: "http://localhost:5173/app?token=secret",
	title: "App",
	viewport: { width: 800, height: 600 },
	scroll: { x: 0, y: 25 },
	scrollHeight: 1000,
	scrollWidth: 800,
	devicePixelRatio: 1,
	iframeCount: 0,
};
const RAW_INSPECT = {
	url: "http://localhost:5173/app?token=secret",
	title: "App",
	viewport: { width: 800, height: 600 },
	scroll: { x: 0, y: 25 },
	devicePixelRatio: 1,
	target: {
		kind: "element",
		tag: "button",
		role: "button",
		selector: "#go",
		elementPath: "body > button",
		name: "Go",
		rect: { x: 10, y: 20, width: 80, height: 30 },
		documentRect: { x: 10, y: 45, width: 80, height: 30 },
	},
};
const CAPTURE_RESULT = { source: "cdp", image: { data: "AAAA", mimeType: "image/jpeg", width: 110, height: 70, cssWidth: 110, cssHeight: 70 } };

function makeGuest(overrides = {}) {
	const calls = [];
	const evaluate =
		typeof overrides.result === "function"
			? overrides.result
			: (code) => {
					if (code.includes("collectBrowserAnnotationInPage")) return RAW_INSPECT;
					if (code.includes("window.innerWidth")) return PAGE_STATE;
					return true;
				};
	const guest = {
		id: 7,
		calls,
		isDestroyed: () => false,
		getURL: () => "http://localhost:5173/app",
		getTitle: () => "App",
		executeJavaScriptInIsolatedWorld: async (worldId, scripts) => {
			calls.push({ worldId, code: scripts[0].code });
			if (overrides.failIsolated) throw new Error("isolated unavailable");
			return evaluate(scripts[0].code);
		},
		executeJavaScript: async (code) => {
			calls.push({ main: code });
			return evaluate(code);
		},
	};
	return Object.assign(guest, overrides);
}

function makeCdp({ throwError = null, handler = null } = {}) {
	const calls = [];
	return {
		calls,
		withGuest: async (guest, run) => {
			if (throwError) throw throwError;
			return run(async (method, params) => {
				calls.push({ method, params });
				if (handler) return handler(method, params);
				return { data: "AAAA" };
			});
		},
	};
}

function makeService({ guest = makeGuest(), cdp = makeCdp(), capture = async () => CAPTURE_RESULT } = {}) {
	const registry = { resolve: () => (guest ? { guest, id: guest.id, url: guest.getURL(), title: guest.getTitle() } : null) };
	const service = new BrowserAnnotationService({ registry, cdp, capture });
	return { service, guest, cdp };
}

test("inspect prefers isolated world, clamps fractions and sanitizes page URL", async () => {
	const { service, guest } = makeService();
	const result = await service.inspect({ kind: "point", x: 1.4, y: -0.2, compact: true });
	assert.equal(result.ok, true);
	assert.equal(result.page.url, "http://localhost:5173/app?token=redacted");
	assert.equal(result.page.scroll.y, 25);
	assert.equal(result.target.kind, "element");
	assert.equal(result.target.selector, "#go");
	assert.equal(guest.calls.length, 1);
	assert.equal(guest.calls[0].worldId, 1002);
	assert.ok(guest.calls[0].code.includes('{"kind":"point","x":1,"y":0,"compact":true}'));
});

test("inspect falls back to main world and maps missing guest / invalid input to stable failures", async () => {
	const { service, guest } = makeService({ guest: makeGuest({ failIsolated: true }) });
	const result = await service.inspect({ kind: "point", x: 0.5, y: 0.5 });
	assert.equal(result.ok, true);
	assert.equal(guest.calls.length, 2);
	assert.ok(guest.calls[1].main.includes("collectBrowserAnnotationInPage"));

	const invalid = await service.inspect({ kind: "selector", selector: "", direction: "self" });
	assert.equal(invalid.ok, false);
	assert.equal(invalid.code, "invalid_input");

	const noGuest = makeService({ guest: null }).service;
	const missing = await noGuest.inspect({ kind: "point", x: 0.5, y: 0.5 });
	assert.equal(missing.ok, false);
	assert.equal(missing.code, "browser_not_open");

	const goneService = makeService({ guest: makeGuest({ failIsolated: true, isDestroyed: () => true }) }).service;
	const gone = await goneService.inspect({ kind: "point", x: 0.5, y: 0.5 });
	assert.equal(gone.ok, false);
	assert.equal(gone.code, "browser_guest_gone");
});

test("setPins filters invalid pins and writes a sanitized expression", async () => {
	const { service, guest } = makeService();
	const result = await service.setPins({
		pins: [
			{ index: 1, rect: { x: 5, y: 6, width: 7, height: 8 } },
			{ index: 2, rect: { x: 5, y: 6, width: 7, height: 8 }, fixed: true },
			{ index: 0, rect: { x: 1, y: 1, width: 1, height: 1 } },
			{ index: 3, rect: { x: Number.NaN, y: 1, width: 1, height: 1 } },
		],
	});
	assert.equal(result.ok, true);
	assert.ok(guest.calls[0].code.includes("renderBrowserAnnotationPinsInPage"));
	assert.ok(guest.calls[0].code.includes('"index":2'));
	assert.ok(!guest.calls[0].code.includes('"index":0'));
	const bad = await service.setPins({ pins: "nope" });
	assert.equal(bad.ok, false);
	assert.equal(bad.code, "invalid_input");
});

test("scrollAt dispatches CDP mouseWheel event and falls back to page scroll when CDP is busy", async () => {
	const { service, cdp } = makeService();
	const ok = await service.scrollAt({ xFrac: 0.5, yFrac: 0.25, deltaX: 0, deltaY: 120 });
	assert.equal(ok.ok, true);
	assert.deepEqual(plain(cdp.calls[0]), { method: "Input.dispatchMouseEvent", params: { type: "mouseWheel", x: 400, y: 150, deltaX: 0, deltaY: 120, modifiers: 0 } });

	const { service: fallbackService, guest: fallbackGuest } = makeService({ cdp: makeCdp({ throwError: new BrowserAgentError("cdp_busy", "busy") }) });
	const fallback = await fallbackService.scrollAt({ xFrac: 0.5, yFrac: 0.25, deltaX: 0, deltaY: -80 });
	assert.equal(fallback.ok, true);
	assert.ok(fallbackGuest.calls.some((call) => (call.code ?? call.main ?? "").includes("scrollBrowserAnnotationInPage")));

	const invalid = await service.scrollAt({ xFrac: Number.NaN, yFrac: 0, deltaX: 0, deltaY: 0 });
	assert.equal(invalid.ok, false);
	assert.equal(invalid.code, "invalid_input");
});

test("captureRegion clips the target in the viewport and returns the captured image", async () => {
	const captureCalls = [];
	const capture = async (guest, send, request) => {
		captureCalls.push(request);
		return CAPTURE_RESULT;
	};
	const { service } = makeService({ capture });
	const result = await service.captureRegion({ rect: { x: 10, y: 20, width: 80, height: 30 }, targetKind: "element" });
	assert.equal(result.ok, true);
	assert.equal(result.image.data, "AAAA");
	assert.deepEqual(plain(captureCalls[0]), { clip: { x: 0, y: 0, width: 110, height: 70 }, viewport: { width: 800, height: 600 }, quality: 80, maxLongEdge: 1280 });

	const { service: busyService } = makeService({ cdp: makeCdp({ throwError: new BrowserAgentError("cdp_busy", "busy") }), capture });
	const busy = await busyService.captureRegion({ rect: { x: 10, y: 20, width: 80, height: 30 }, targetKind: "region" });
	assert.equal(busy.ok, true);
	assert.equal(captureCalls.length, 2);

	const invalid = await service.captureRegion({ rect: { x: 0, y: 0, width: 0, height: 10 }, targetKind: "element" });
	assert.equal(invalid.ok, false);
	assert.equal(invalid.code, "invalid_input");

	const { service: failingService } = makeService({
		capture: async () => {
			throw new BrowserAgentError("screenshot_failed", "no pixels");
		},
	});
	const failed = await failingService.captureRegion({ rect: { x: 10, y: 20, width: 80, height: 30 }, targetKind: "element" });
	assert.equal(failed.ok, false);
	assert.equal(failed.code, "screenshot_failed");
});

test("captureBrowserAnnotationScreenshot avoids CDP clip and crops full PNG in physical pixels for 150% DPI", async () => {
	const crops = [];
	const makeImage = (width, height) => ({
		isEmpty: () => false,
		getSize: () => ({ width, height }),
		crop: (rect) => {
			crops.push(rect);
			return makeImage(rect.width, rect.height);
		},
		resize: ({ width: w, height: h }) => makeImage(w, h),
		toJPEG: () => Buffer.from("JPEGDATA"),
	});
	const { captureBrowserAnnotationScreenshot } = loadTsCommonJs("src/main/browser/browserAnnotationScreenshot.ts", {
		stubs: { electron: { nativeImage: { createFromBuffer: () => makeImage(797, 1106) } } },
	});
	const cdpCalls = [];
	const guest = { capturePage: async () => makeImage(797, 1106) };
	const res = await captureBrowserAnnotationScreenshot(
		guest,
		async (method, params) => {
			cdpCalls.push({ method, params });
			return { data: Buffer.from("PNGDATA").toString("base64") };
		},
		{ clip: { x: 20, y: 133, width: 150, height: 78 }, viewport: { width: 531, height: 737 }, quality: 80, maxLongEdge: 1280 },
	);
	assert.equal(res.source, "cdp");
	assert.deepEqual(plain(cdpCalls), [{ method: "Page.captureScreenshot", params: { format: "png" } }]);
	assert.equal(crops.length, 1);
	assert.deepEqual(plain(crops[0]), { x: 30, y: 199, width: 225, height: 117 });
	assert.equal(res.image.width, 225);
	assert.equal(res.image.height, 117);
	assert.equal(res.image.data, Buffer.from("JPEGDATA").toString("base64"));

	// CDP 失败时回退 guest.capturePage，并复用相同的物理像素裁剪。
	crops.length = 0;
	const fallback = await captureBrowserAnnotationScreenshot(
		guest,
		async () => {
			throw new Error("cdp failed");
		},
		{ clip: { x: 20, y: 133, width: 150, height: 78 }, viewport: { width: 531, height: 737 }, quality: 80, maxLongEdge: 1280 },
	);
	assert.equal(fallback.source, "capturePage");
	assert.deepEqual(plain(crops[0]), { x: 30, y: 199, width: 225, height: 117 });
});
