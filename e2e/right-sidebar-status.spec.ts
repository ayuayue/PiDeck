import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject, openSettings } from "./open-session";

// 下半区分隔条已退役。使用同一份真实待办快照，区分「只在概要」与「概要和输入框都显示」。
const project = makeSeedProject("SidebarStatus");
const name = "会话状态位置回归";
const task = "核对概要和输入框的待办";
const timestamp = new Date(Date.now() - 60_000).toISOString();
const entries = [
	{ type: "session", version: 3, id: "s", parentId: null, name, cwd: project.path, timestamp },
	{ type: "message", id: "u", parentId: "s", timestamp, message: { role: "user", content: [{ type: "text", text: "安排检查" }] } },
	{ type: "message", id: "a", parentId: "u", timestamp, message: { role: "assistant", content: [{ type: "text", text: "已安排检查" }] } },
	{ type: "custom", id: "t", parentId: "a", timestamp, customType: "pi-deck-todo", data: { version: 3, activePlan: { id: 1, todos: [{ id: 1, text: task, status: "in_progress" }] } } },
];

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }] });

for (const placement of [undefined, "sidebar", "both", "overview-only"]) {
	test.describe(placement ?? "默认", () => {
		test.use({ seedSettings: { standbyRuntimeEnabled: false, sessionStatusPlacement: placement } });
		test("概要保留同一待办，设置只决定输入框上方是否同时显示", async ({ window }) => {
			test.setTimeout(120_000);
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			await window
				.getByRole("button", { name: new RegExp(project.name) })
				.first()
				.press("Enter");
			await window.locator(".conversation", { hasText: name }).first().click();
			await window.locator(".header-drawer-toggle").first().click();
			await window.getByTestId("drawer-launcher-overview").click();
			const overview = window.getByTestId("session-overview-panel");
			const strip = window.getByTestId("session-todo-strip");
			const check = async (only: boolean) => {
				await expect(window.getByTestId("drawer-rail-overview")).toHaveAttribute("aria-selected", "true");
				await expect(overview.getByText(task, { exact: true })).toBeVisible();
				await expect(window.locator('.shell-panel-drawer [role="separator"][aria-orientation="horizontal"]')).toHaveCount(0);
				if (only) await expect(strip).toHaveCount(0);
				else {
					await expect(strip).toBeVisible();
					const toggle = strip.locator("button[aria-expanded]");
					if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
					await expect(strip.locator("ul").getByText(task, { exact: true })).toBeVisible();
				}
			};
			const only = placement === "sidebar" || placement === "overview-only";
			await check(only);
			const modal = window.locator(".settings-modal");
			const toggle = modal.locator("#settings-section-appearance-session-status-placement").getByRole("switch");
			for (const current of [only, !only]) {
				await openSettings(window);
				await modal.getByText("外观设置", { exact: true }).first().click();
				expect(await toggle.isChecked()).toBe(current);
				await toggle.click();
				await modal.getByRole("button", { name: "保存", exact: true }).click();
				await modal.getByRole("button", { name: "关闭", exact: true }).first().click();
				await expect(modal).toHaveCount(0);
				await check(!current);
			}
		});
	});
}
