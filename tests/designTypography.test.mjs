import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { compile } from "@tailwindcss/node";

test("语义字号 utility 同时绑定可缩放的字号和行高，不能继承父级行高", async () => {
	const base = resolve("src/renderer/src/styles");
	const compiler = await compile(await readFile(resolve(base, "tailwind.css"), "utf8"), { base, onDependency() {} });
	const roles = ["micro", "caption", "control", "body", "title", "heading", "tab", "chat", "chat-row", "chat-detail", "composer"];
	const output = compiler.build(roles.map((role) => `text-${role}`));
	for (const role of roles) {
		const rule = output.match(new RegExp(`\\.text-${role}\\s*\\{[^}]+\\}`))?.[0];
		const token = role === "composer" ? "input" : role;
		assert.ok(rule?.includes(`var(--font-size-${token})`), `text-${role} 缺少字号`);
		assert.ok(rule.includes(`var(--line-height-${token})`), `text-${role} 缺少行高`);
	}
});
