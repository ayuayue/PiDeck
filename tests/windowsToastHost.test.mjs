/**
 * 进程外 Windows toast 宿主：协议解析、门控，以及生成脚本必须能被 PowerShell 解析。
 * 不在单测里真正 Show()——那会往桌面弹一条。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const host = loadTsCommonJs("src/main/notifications/windowsToastHost.ts");

test("宿主事件行：ready / shown / failed / activated，陌生行忽略", () => {
	// 宿主模块跑在测试 VM 里，对象原型不同，不能 deepEqual。
	const ready = host.parseHostEvent("ready");
	assert.equal(ready.type, "ready");
	const shown = host.parseHostEvent("shown\t7");
	assert.equal(shown.type, "shown");
	assert.equal(shown.id, "7");
	const failed = host.parseHostEvent("failed\t3\tset-aumid=5");
	assert.equal(failed.type, "failed");
	assert.equal(failed.id, "3");
	assert.equal(failed.message, "set-aumid=5");
	const activated = host.parseHostEvent("activated\t3");
	assert.equal(activated.type, "activated");
	assert.equal(activated.id, "3");
	assert.equal(activated.revealed, false);
	const revealed = host.parseHostEvent("activated\t3\tok");
	assert.equal(revealed.revealed, true);
	assert.equal(host.parseHostEvent("System.Runtime.InteropServices.WindowsRuntime.EventRegistrationToken").type, "ignore");
});

test("请求按一行 JSON 编码，XML 走 base64，避免换行打断协议", () => {
	const line = host.encodeShowRequest("4", "<toast>\n  <text>a</text>\n</toast>");
	const parsed = JSON.parse(line);
	assert.equal(parsed.id, "4");
	assert.equal(Buffer.from(parsed.xml, "base64").toString("utf8"), "<toast>\n  <text>a</text>\n</toast>");
	assert.equal(line.includes("\n"), false);
	const withHwnd = JSON.parse(host.encodeShowRequest("4", "<toast/>", "1234"));
	assert.equal(withHwnd.hwnd, "1234");
});

test("宿主弹出去掉 protocol，避免点击再拉起进程", () => {
	const xml = host.toastXmlForHost('<toast activationType="protocol" launch="pideck://session/abc"><visual/></toast>');
	assert.equal(xml.startsWith('<toast activationType="foreground">'), true);
	assert.equal(xml.includes("pideck://"), false);
	const handle = Buffer.alloc(8);
	handle.writeBigUInt64LE(42n);
	assert.equal(host.nativeWindowHandleToken(handle), "42");
	assert.equal(host.nativeWindowHandleToken(Buffer.alloc(8)), undefined);
});

test("toast 宿主只用于打包版 Windows Electron，开发版通过 Electron click 事件唤回窗口", () => {
	assert.equal(host.shouldUseWindowsToastHost({ platform: "win32", electron: "43.8.7", isPackaged: true }), true);
	assert.equal(host.shouldUseWindowsToastHost({ platform: "win32", electron: "43.8.7", isPackaged: false }), false);
	assert.equal(host.shouldUseWindowsToastHost({ platform: "win32", electron: "43.8.7" }), false);
	assert.equal(host.shouldUseWindowsToastHost({ platform: "win32" }), false);
	assert.equal(host.shouldUseWindowsToastHost({ platform: "darwin", electron: "43.8.7", isPackaged: true }), false);
	assert.equal(host.shouldUseWindowsToastHost(), false);
});

test("宿主脚本把 Activated 返回值丢掉，制表符用双引号，且 PowerShell 能解析", () => {
	const script = host.windowsToastHostScript();
	assert.match(script, /\$null = \$toast\.add_Activated\(\$onActivated\)/);
	assert.match(script, /WriteLine\("activated`t\$idCopy`t\$flag"\)/);
	assert.match(script, /PiDeckToastForeground\]::Reveal\(\$hwndCopy\)/);
	assert.doesNotMatch(script, /'shown`t'/);
	assert.doesNotMatch(script, /'activated`t'/);
	if (process.platform !== "win32") return;
	const dir = mkdtempSync(join(tmpdir(), "pideck-toast-host-"));
	const path = join(dir, "host.ps1");
	writeFileSync(path, script, "utf8");
	const probe = ["$errors = $null", "$tokens = $null", "$null = [System.Management.Automation.Language.Parser]::ParseFile($env:PIDECK_TOAST_SCRIPT, [ref]$tokens, [ref]$errors)", "if ($errors -and $errors.Count -gt 0) { $errors | ForEach-Object { $_.ToString() }; exit 1 }", "exit 0"].join("\r\n");
	execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", probe], {
		env: { ...process.env, PIDECK_TOAST_SCRIPT: path },
		stdio: "pipe",
	});
});
