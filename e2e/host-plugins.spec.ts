import { test, expect, _electron as electron, type ElectronApplication, type JSHandle, type Page } from "@playwright/test";
import type { WebContents } from "electron";
import type { HostPluginMount } from "../src/shared/types/hostPlugin";
import { resolveConfig } from "electron-vite";
import { build as viteBuild } from "vite";
import { build as esbuild } from "esbuild";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Build only the plugin host and real preload targets into temporary output, never the entire app. */
let root: string;
let app: ElectronApplication;
let host: Page;
let guest: JSHandle<WebContents>;

/** A webview is not a Playwright window. Run self-contained probes in the guest's main world. */
function inGuest<T>(probe: () => T): Promise<Awaited<T>> {
	return guest.evaluate((contents, code) => contents.executeJavaScript(code), `(${probe.toString()})()`);
}

test.beforeAll(async () => {
	root = await mkdtemp(join(tmpdir(), "pideck-plugin-electron-"));
	const resolved = await resolveConfig({ configFile: "electron.vite.main.mjs", envFile: false }, "build");
	if (!resolved.config?.preload) throw new Error("Missing production preload config");
	await viteBuild({ ...resolved.config.preload, configFile: false, envFile: false, logLevel: "error", build: { ...resolved.config.preload.build, outDir: join(root, "preload"), emptyOutDir: true } });
	await esbuild({ entryPoints: ["e2e/fixtures/host-plugin-main.ts"], bundle: true, platform: "node", format: "cjs", outfile: join(root, "main.cjs"), external: ["electron"], define: { __PIDECK_DEV_BUILD__: "false" }, logLevel: "error" });
	const directory = join(root, "host-plugins", "fixture");
	await mkdir(directory, { recursive: true });
	await writeFile(join(directory, "pideck-plugin.json"), JSON.stringify({ schemaVersion: 1, apiVersion: 1, id: "fixture.viewer", name: "Fixture", version: "1.0.0", permissions: ["sessions.read"], contributes: { panels: [{ id: "viewer", title: "Viewer", entry: "app.html" }], commands: [] } }));
	await writeFile(join(directory, "app.html"), '<!doctype html><html><body><pre id="result">starting</pre><script type="module" src="app.mjs"></script></body></html>');
	await writeFile(
		join(directory, "app.mjs"),
		`try {
		const host = window.pideck;
		const context = await host.context.get();
		const sessions = await host.sessions.list();
		const history = await host.sessions.entries(context.sessionId);
		const worker = new Worker(new URL("./worker.mjs", import.meta.url), { type: "module" });
		const value = await new Promise((resolve) => { worker.onmessage = ({ data }) => resolve(data); worker.postMessage("hello"); });
		worker.terminate();
		document.getElementById("result").textContent = JSON.stringify({ context, sessions, history, value, node: typeof window.require, desktop: typeof window.piDesktop });
	} catch (error) { document.getElementById("result").textContent = "failed:" + error.message; }`,
	);
	await writeFile(join(directory, "worker.mjs"), 'self.onmessage = ({ data }) => self.postMessage("worker:" + data);');
	await writeFile(
		join(root, "session.jsonl"),
		[
			{ type: "session", id: "header", timestamp: "2026-01-01T00:00:00Z" },
			{ type: "message", id: "user", parentId: null, timestamp: "2026-01-01T00:00:01Z", message: { role: "user", content: "Saved, no pi runtime" } },
		]
			.map((entry) => JSON.stringify(entry))
			.join("\n") + "\n",
	);
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.ELECTRON_RENDERER_URL;
	app = await electron.launch({ args: [join(root, "main.cjs"), root, join(root, "preload", "hostPlugin.js")], env, timeout: 15_000 });
	await expect.poll(() => app.evaluate(() => "hostPluginFixture" in globalThis)).toBe(true);
	host = await app.firstWindow();
});

test.beforeEach(async () => {
	const mount: HostPluginMount = await app.evaluate(() => Reflect.get(globalThis, "hostPluginFixture").mount());
	const guestId = await host.evaluate(({ instanceId, entryUrl }) => {
		const view = document.createElement("webview");
		view.setAttribute("partition", `host-plugin:${instanceId}`);
		view.setAttribute("src", entryUrl);
		return new Promise<number>((resolve, reject) => {
			view.addEventListener("dom-ready", () => resolve(document.querySelector<Electron.WebviewTag>("webview")!.getWebContentsId()), { once: true });
			view.addEventListener("did-fail-load", () => reject(new Error("Plugin failed to load")), { once: true });
			document.body.append(view);
		});
	}, mount);
	guest = await app.evaluateHandle(({ webContents }, id) => {
		const contents = webContents.fromId(id);
		if (contents?.getType() !== "webview") throw new Error("Missing plugin guest");
		return contents;
	}, guestId);
	expect(await guest.evaluate((contents) => contents.getURL())).toBe(mount.entryUrl);
});

test.afterEach(async () => {
	await app.evaluate(() => Reflect.get(globalThis, "hostPluginFixture").unmount());
	await host.evaluate(() => document.querySelector("webview")?.remove());
	await guest?.dispose();
});

test.afterAll(async () => {
	await app?.close();
	if (root) await rm(root, { recursive: true, force: true });
});

test("real sandbox preload reads saved history and supports module Workers without exposing Node", async () => {
	const readResult = () => inGuest(() => document.getElementById("result")?.textContent ?? "");
	await expect.poll(readResult).toContain("worker:hello");
	const result = JSON.parse(await readResult());
	expect(result.value).toBe("worker:hello");
	expect(result.context.projectId).toBe("project-a");
	expect(result.sessions.sessions[0].id).toBe("history");
	expect(result.history.entries[0].message.content).toBe("Saved, no pi runtime");
	expect(result.node).toBe("undefined");
	expect(result.desktop).toBe("undefined");
});

test("guest network, external navigation, popups and cross-project reads are denied", async () => {
	const before = await guest.evaluate((contents) => contents.getURL());
	const result = await inGuest(async () => {
		let network = false;
		try {
			await fetch("https://example.invalid/");
			network = true;
		} catch {
			/* denied */
		}
		return { network, popup: window.open("https://example.invalid/") === null };
	});
	expect(result).toEqual({ network: false, popup: true });
	// Observe the policy's decision before checking the URL; an immediate URL read can race navigation.
	const navigation = await guest.evaluate(async (contents) => {
		const decision = new Promise<boolean>((resolve) => contents.once("will-frame-navigate", (event) => resolve(event.defaultPrevented)));
		await contents.executeJavaScript('location.href = "https://example.invalid/"');
		return decision;
	});
	expect(navigation).toBe(true);
	expect(await guest.evaluate((contents) => contents.getURL())).toBe(before);
	await app.evaluate(() => {
		Reflect.get(globalThis, "hostPluginFixture").update("project-b");
	});
	const denial = await inGuest(async () => {
		const api = Reflect.get(window, "pideck");
		try {
			await api.sessions.entries("history");
			return "allowed";
		} catch (error) {
			return error instanceof Error ? error.message : "error";
		}
	});
	expect(denial).toBe("session-not-authorized");
});

test("disabling an approved package destroys its guest and leaves the host running", async () => {
	await app.evaluate(async () => {
		await Reflect.get(globalThis, "hostPluginFixture").disable();
	});
	await expect.poll(() => guest.evaluate((contents) => contents.isDestroyed())).toBe(true);
	expect(await host.title()).toBe("Isolated plugin host");
	expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});
