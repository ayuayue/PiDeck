import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { readSessionCatalogSources } from "./helpers/sessionCatalogSources.mjs";
import { sessionIpcSource } from "./helpers/sessionIpcSources.mjs";

const { resolveProjectWslIdentity } = loadTsCommonJs("src/main/wsl/WslProjectEnvironment.ts");
const HOST = "0f1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";

test("built-in Chat follows the enabled global WSL profile before and after project storage round trips", () => {
	const { encodeProjectStoreSnapshot, decodeProjectStoreSnapshot } = loadTsCommonJs("src/main/projects/projectStoreCodec.ts");
	const chat = { id: "builtin-chat", kind: "chat", path: "C:\\Chat", name: "Chat", lastOpenedAt: 1 };
	const saved = decodeProjectStoreSnapshot(encodeProjectStoreSnapshot([chat], 1)).projects[0];
	const settings = { wslEnabled: true, wslDistro: " Debian ", wslUser: " hmy " };
	for (const project of [chat, saved]) {
		assert.deepEqual({ ...resolveProjectWslIdentity(project, settings) }, { distro: "Debian", user: "hmy" });
		assert.equal(resolveProjectWslIdentity(project, { ...settings, wslEnabled: false }), undefined);
		assert.equal(resolveProjectWslIdentity(project, { ...settings, wslUser: " " }), undefined);
	}
	assert.equal(resolveProjectWslIdentity({ id: "local" }, settings), undefined);
	assert.equal(resolveProjectWslIdentity({ id: "local", environment: "windows" }, settings), undefined);
	assert.equal(resolveProjectWslIdentity({ id: "remote", locator: { kind: "ssh" } }, settings), undefined);
	assert.equal(resolveProjectWslIdentity({ ...chat, environment: "wsl", wslDistro: "Ubuntu", wslUser: "ops" }, settings).distro, "Ubuntu");
});

test("project identity wins over the global settings", () => {
	const identity = resolveProjectWslIdentity({ environment: "wsl", wslDistro: "Debian", wslUser: "ops", wslHostId: HOST }, { wslDistro: "Ubuntu", wslUser: "dev" });
	assert.deepEqual({ ...identity }, { distro: "Debian", user: "ops", hostId: HOST });
});

test("legacy projects fall back to the global WSL settings", () => {
	const identity = resolveProjectWslIdentity({ environment: "wsl" }, { wslDistro: "Ubuntu", wslUser: "dev" });
	assert.equal(identity.distro, "Ubuntu");
	assert.equal(identity.user, "dev");
	assert.equal(identity.hostId, undefined);
});

test("non-WSL projects and incomplete identities have no WSL environment", () => {
	assert.equal(resolveProjectWslIdentity({ environment: "windows" }, { wslDistro: "Ubuntu", wslUser: "dev" }), undefined);
	assert.equal(resolveProjectWslIdentity(undefined, { wslDistro: "Ubuntu", wslUser: "dev" }), undefined);
	assert.equal(resolveProjectWslIdentity({ environment: "wsl", wslDistro: "Ubuntu" }, {}), undefined);
});

test("session creation and scanning use the resolver instead of raw settings", () => {
	const source = sessionIpcSource;
	assert.match(source, /const projectWsl = resolveProjectWslIdentity\(project, settings\);/);
	assert.match(source, /mergeScanned\(projectId, summaries, projectWsl !== undefined/);
	assert.match(source, /environment: projectWsl !== undefined \? "wsl" : "native"/);
	assert.match(source, /wslDistro: projectWsl\.distro, wslUser: projectWsl\.user/);
	// 读整片 catalog 域：会话创建的两条路径（createAnonymous / createDraft）都要按注入身份取 WSL 参数。
	const catalog = readSessionCatalogSources();
	assert.match(catalog, /input\.wslDistro \?\? this\.identityContext\.wslDistro/);
});
