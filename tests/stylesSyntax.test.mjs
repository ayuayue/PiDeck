import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import tailwindcss from "@tailwindcss/vite";
import postcss from "postcss";
import { build, createLogger, createServer } from "vite";
import { readRendererStyles } from "./helpers/rendererStyles.mjs";

test("renderer stylesheet has no nested style rules", async () => {
	const stylesheet = readRendererStyles();
	const root = postcss.parse(stylesheet);
	const nestedRules = [];

	root.walkRules((rule) => {
		if (rule.parent?.type === "rule") nestedRules.push(rule.selector);
	});

	assert.deepEqual(nestedRules, [], "A missing closing brace can make ordinary selectors children of another selector.");
});

test("sidebar canvas logo keeps the main dev dimensions", async () => {
	const stylesheet = readRendererStyles();
	const root = postcss.parse(stylesheet);
	const rule = root.nodes.find((node) => node.type === "rule" && node.selector === ".pi-logo-canvas");

	assert.ok(rule, "sidebar canvas logo rule must exist");
	const declarations = Object.fromEntries(rule.nodes.filter((node) => node.type === "decl").map((node) => [node.prop, node.value]));
	assert.equal(declarations.width, "34px");
	assert.equal(declarations.height, "34px");
	assert.equal(declarations["image-rendering"], "pixelated");
});

test("renderer stylesheet passes the real Vite CSS pipeline", async () => {
	const server = await createServer({
		root: resolve("src/renderer"),
		configFile: false,
		plugins: [tailwindcss()],
		logLevel: "silent",
		// 只做一次 transformRequest，不需要 HMR；默认 watcher 会 crawl 整个工作区，
		// 撞上 .alma 下 Portable/Chromium 的锁文件（Cookies）即 EBUSY。
		server: { middlewareMode: true, watch: null },
	});

	try {
		const result = await server.transformRequest("/src/styles.css");
		assert.ok(result, "Vite should transform the renderer stylesheet");
	} finally {
		await server.close();
	}

	const cssWarnings = [];
	const logger = createLogger("silent");
	logger.warn = (message) => cssWarnings.push(String(message));
	logger.warnOnce = logger.warn;

	await build({
		root: resolve("src/renderer"),
		configFile: false,
		plugins: [tailwindcss()],
		customLogger: logger,
		build: {
			cssMinify: "esbuild",
			write: false,
			rolldownOptions: {
				input: resolve("src/renderer/src/styles.css"),
				// Keep CSS diagnostics independent of host load. Rolldown otherwise emits
				// plugin timing tables as warnings when Tailwind dominates this CSS-only build.
				checks: { bundlerTimings: false },
			},
		},
	});

	assert.deepEqual(cssWarnings, [], `CSS build warnings:\n${cssWarnings.join("\n")}`);
});
