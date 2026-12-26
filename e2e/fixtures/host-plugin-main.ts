/** Isolated Electron host for plugin tests: no PiDeck boot, pi runtime, network or real user data. */
import { app, BrowserWindow, ipcMain, protocol } from "electron";
import { join } from "node:path";
import { AppLogger } from "../../src/main/logging/AppLogger";
import { configureBrowserPanelWebviewHost } from "../../src/main/window/browserPanelHost";
import { setHostPluginWebviewBridge } from "../../src/main/plugins/hostPluginWebviewPolicy";
import type { SessionCatalogEntry } from "../../src/main/sessions/SessionCatalog";
import { HostPluginManager } from "../../src/main/plugins/HostPluginManager";
import { HostPluginBroker } from "../../src/main/plugins/HostPluginBroker";
import { HostPluginStorage } from "../../src/main/plugins/HostPluginStorage";
import { HostPluginSessions } from "../../src/main/plugins/HostPluginSessions";
import { HostPluginViewHost } from "../../src/main/plugins/HostPluginViewHost";
import { preparePreloadPath } from "../../src/main/preloadPath";
import { ipcChannels } from "../../src/shared/ipc";
import type { HostPluginContext } from "../../src/shared/types/hostPlugin";

const root = process.argv[2];
const sourcePreload = process.argv[3];
app.setPath("userData", root);
app.commandLine.appendSwitch("no-sandbox");
protocol.registerSchemesAsPrivileged([{ scheme: "pideck-plugin", privileges: { secure: true, standard: true, supportFetchAPI: true, corsEnabled: false } }]);

void app
	.whenReady()
	.then(async () => {
		const window = new BrowserWindow({ width: 1000, height: 800, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, webviewTag: true, backgroundThrottling: false } });
		// Use the production attach policy: only it may inject the preload and bind a guest to a live instance.
		configureBrowserPanelWebviewHost(window, {
			getAppLogger: () => new AppLogger(),
			getBrowserAgentService: () => null,
			handleWindowZoomShortcut: () => false,
			openExternalUrl: async () => {},
			openLinkLabel: () => "Open link",
		});
		await window.loadURL("data:text/html,<title>Isolated plugin host</title><p>No pi runtime</p>");
		const manager = new HostPluginManager(root);
		await manager.load();
		const entry: SessionCatalogEntry = { id: "history", projectId: "project-a", title: "Saved history", filePath: join(root, "session.jsonl"), source: "pi", status: "active", environment: "native", createdAt: 1700000000000, updatedAt: 1700000000000 };
		const sessions = new HostPluginSessions({ listEntries: () => [entry], get: (id) => (id === entry.id ? entry : undefined) });
		const broker = new HostPluginBroker(manager, sessions, new HostPluginStorage(join(root, "host-plugin-storage")));
		const preload = await preparePreloadPath(sourcePreload, "host-plugin-preload.js");
		const views = new HostPluginViewHost(manager, broker, sessions, preload);
		setHostPluginWebviewBridge(views);
		ipcMain.handle(ipcChannels.hostPluginRequest, (event, request: unknown) => broker.request(event.sender.id, event.senderFrame === event.sender.mainFrame, request));
		const context: HostPluginContext = { projectId: "project-a", sessionId: "history", locale: "zh-CN", theme: "dark" };
		const plugin = manager.catalog().plugins.find(({ manifest }) => manifest.id === "fixture.viewer");
		if (!plugin) throw new Error("Fixture plugin missing");
		const { manifest, fingerprint } = plugin;
		let instanceId: string | undefined;
		Object.assign(globalThis, {
			hostPluginFixture: {
				async mount() {
					await manager.setEnabled(manifest.id, true, fingerprint);
					const result = await views.mount({ pluginId: manifest.id, panelId: manifest.contributes.panels[0].id, context });
					instanceId = result.instanceId;
					return result;
				},
				update(projectId: string, sessionId?: string) {
					if (!instanceId) throw new Error("Fixture not mounted");
					views.update(instanceId, { ...context, projectId, sessionId });
				},
				async disable() {
					await manager.setEnabled(manifest.id, false, fingerprint);
				},
				unmount() {
					if (instanceId) views.unmount(instanceId);
					instanceId = undefined;
				},
			},
		});
		app.once("before-quit", () => {
			ipcMain.removeHandler(ipcChannels.hostPluginRequest);
			setHostPluginWebviewBridge(null);
			views.dispose();
			broker.dispose();
			manager.dispose();
		});
	})
	.catch((error: unknown) => {
		process.stderr.write(`${String(error)}\n`);
		app.exit(1);
	});
