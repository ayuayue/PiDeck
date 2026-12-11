import { test, expect } from "./fixtures";
import { openSettings } from "./open-session";

/** Exercise the mounted settings UI, including toggling and listener cleanup, without hardware access. */
test("voice devices are observed only while voice input is enabled", async ({ window }) => {
	await window.addInitScript(() => {
		const devices = new EventTarget();
		let enumerations = 0;
		Object.defineProperty(navigator, "mediaDevices", {
			value: Object.assign(devices, {
				enumerateDevices: async () => {
					enumerations++;
					return [{ kind: "audioinput", deviceId: "test-mic", label: "Test microphone" }];
				},
			}),
			configurable: true,
		});
		Object.defineProperty(window, "voiceDeviceProbe", { value: { count: () => enumerations, change: () => devices.dispatchEvent(new Event("devicechange")) } });
	});
	await window.reload();
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	const settings = await openSettings(window);
	const section = settings.locator("#settings-section-common-voice-input");
	const enabled = section.getByRole("switch").first();
	await expect(enabled).toBeEnabled();
	await expect(enabled).toHaveAttribute("aria-checked", "false");
	const count = () => window.evaluate(() => Reflect.get(window, "voiceDeviceProbe").count());
	const change = () => window.evaluate(() => Reflect.get(window, "voiceDeviceProbe").change());
	await change();
	expect(await count()).toBe(0);

	await enabled.click();
	await expect.poll(count).toBe(1);
	await section.getByRole("combobox").nth(1).click();
	await expect(window.getByRole("option", { name: "Test microphone", exact: true })).toBeVisible();
	await window.keyboard.press("Escape");
	await change();
	await expect.poll(count).toBe(2);

	await enabled.click();
	await expect(enabled).toHaveAttribute("aria-checked", "false");
	await change();
	expect(await count()).toBe(2);
	await enabled.click();
	await expect.poll(count).toBe(3);
	await window.getByRole("tab", { name: "外观设置", exact: true }).click();
	await expect(section).toHaveCount(0);
	await change();
	expect(await count()).toBe(3);
});
