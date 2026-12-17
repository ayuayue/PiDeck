import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

/** 通过检查脚本的公开入口验证文档，负样本只改临时副本。 */
function checkDocs(...args) {
	const result = spawnSync(process.execPath, ["scripts/skills/pideck/check-doc.mjs", ...args], { encoding: "utf8" });
	assert.ifError(result.error);
	return result;
}

test("Web API docs keep ACP configuration fields separate from runtime actions", () => {
	const result = checkDocs();
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("moving a field between runtime and ACP docs fails both endpoint checks", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pideck-web-api-docs-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	cpSync("resources/skills/pideck", dir, { recursive: true });
	const docs = join(dir, "references", "web-api");
	const actions = join(docs, "actions.md");
	const endpoints = join(docs, "endpoints.md");
	writeFileSync(actions, readFileSync(actions, "utf8").replace("`prompt?`", "`optionId`"));
	writeFileSync(endpoints, readFileSync(endpoints, "utf8").replace("`optionId`", "`prompt?`"));
	const result = checkDocs(actions);
	assert.equal(result.status, 1, result.stdout + result.stderr);
	assert.match(result.stdout, /7\.1 漏了字段 prompt/);
	assert.match(result.stdout, /7\.1 多写了字段 optionId/);
	assert.match(result.stdout, /acp-config 漏了字段 optionId/);
	assert.match(result.stdout, /acp-config 多写了字段 prompt/);
});
