import { test, expect } from "./mock-pi-fixture";
import { settleStartupOverlays } from "./startupOverlays";

test("键入和中文上屏时每帧文字清晰，不重播淡入", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const editor = window.locator(".composer .rich-input");
	await expect(editor).toBeEditable({ timeout: 30_000 });
	await settleStartupOverlays(window);
	await window.emulateMedia({ reducedMotion: "no-preference" });
	await editor.click();
	for (const text of ["abc", "中文"]) {
		const sample = editor.evaluate(async (el) => {
			const start = performance.now();
			do {
				await new Promise(requestAnimationFrame);
				for (const node of el.querySelectorAll("p, p *")) {
					const { opacity, filter } = getComputedStyle(node);
					if (node.textContent && (opacity !== "1" || filter !== "none")) return { opacity, filter };
				}
			} while (performance.now() - start < 250);
			return null;
		});
		if (text === "abc") await window.keyboard.type(text, { delay: 45 });
		else await window.keyboard.insertText(text);
		expect(await sample).toBeNull();
	}
	await expect(editor).toHaveText("abc中文");
	await expect(editor).toBeFocused();
});
