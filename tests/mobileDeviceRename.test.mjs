import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { MobilePairing } = loadTsCommonJs("src/main/web/MobilePairing.ts");
const digest = createHash("sha256").update("token").digest("hex");

async function pairing() {
	const folder = await mkdtemp(join(tmpdir(), "pideck-mobile-rename-"));
	const file = join(folder, "devices.json");
	await writeFile(file, JSON.stringify([{ deviceId: "phone-1", deviceName: "安卓设备", createdAt: 1, digest }]));
	return {
		folder,
		file,
		host: new MobilePairing(
			file,
			async () => undefined,
			async () => false,
		),
	};
}

test("rename updates only the stored display name", async () => {
	const { folder, file, host } = await pairing();
	try {
		const status = await host.manage({ action: "rename", deviceId: "phone-1", deviceName: "  客厅手机  " }, null);
		assert.equal(status.devices[0].deviceName, "客厅手机");
		const saved = JSON.parse(await readFile(file, "utf8"));
		assert.equal(saved[0].deviceName, "客厅手机");
		assert.equal(saved[0].digest, digest);
		assert.equal(saved[0].deviceId, "phone-1");
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

test("paired phone list names the channel and does not expose the stored origin", async () => {
	const { folder, host } = await pairing();
	try {
		const idle = await host.manage({ action: "status" }, null);
		assert.equal(idle.devices[0].channel, "tailscale");
		assert.equal("origin" in idle.devices[0], false);
		await host.selectChannel(true);
		assert.equal((await host.manage({ action: "status" }, null)).devices.length, 0);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

test("relay phones report the fixed-domain channel only after that origin is selected", async () => {
	const folder = await mkdtemp(join(tmpdir(), "pideck-mobile-channel-"));
	const file = join(folder, "devices.json");
	await writeFile(file, JSON.stringify([{ deviceId: "phone-1", deviceName: "安卓设备", createdAt: 1, digest, origin: "https://phone.example" }]));
	const host = new MobilePairing(
		file,
		async () => undefined,
		async () => false,
	);
	try {
		assert.equal((await host.manage({ action: "status" }, null)).devices.length, 0);
		await host.selectChannel(false, "https://phone.example");
		const listed = await host.manage({ action: "status" }, null);
		assert.equal(listed.devices[0].channel, "cloudflareRelay");
		assert.equal("origin" in listed.devices[0], false);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

test("rename rejects a control character and an unknown device", async () => {
	const { folder, host } = await pairing();
	try {
		await assert.rejects(() => host.manage({ action: "rename", deviceId: "phone-1", deviceName: "bad\nname" }, null), /Invalid mobile device name/);
		await assert.rejects(() => host.manage({ action: "rename", deviceId: "missing", deviceName: "other" }, null), /Unknown mobile device/);
		assert.equal((await host.manage({ action: "status" }, null)).devices[0].deviceName, "安卓设备");
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});
