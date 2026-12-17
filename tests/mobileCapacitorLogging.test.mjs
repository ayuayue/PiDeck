import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

/**
 * P1 regression: the debug Capacitor bridge logs plugin arguments and results.
 * SecureStorage carries the pairing token, so logging must stay off in the
 * effective native config, including platform-specific overrides.
 */
function loadCapacitorConfig() {
	const source = readFileSync("mobile-capacitor/capacitor.config.ts", "utf8");
	const output = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
		fileName: "capacitor.config.ts",
	}).outputText;
	const module = { exports: {} };
	new Function("exports", "require", "module", output)(module.exports, require, module);
	return module.exports.default ?? module.exports;
}

test("native bridge logging is disabled globally and cannot be re-enabled per platform", () => {
	const config = loadCapacitorConfig();
	assert.equal(config.loggingBehavior, "none");
	assert.equal(config.android?.loggingBehavior, "none", "Android override must not re-enable bridge logs");
	assert.equal(config.ios?.loggingBehavior, "none", "iOS override must not re-enable bridge logs");
});

test("packaged Android config matches the source when cap sync has produced it", () => {
	const path = "mobile-capacitor/android/app/src/main/assets/capacitor.config.json";
	if (!existsSync(path)) return;
	const packaged = JSON.parse(readFileSync(path, "utf8"));
	assert.equal(packaged.loggingBehavior, "none");
	assert.equal(packaged.android?.loggingBehavior, "none");
});

test("native credential wrapper does not log or interpolate stored values", () => {
	const source = readFileSync("mobile-capacitor/src/native.ts", "utf8");
	assert.doesNotMatch(source, /console\.(?:log|debug|info|warn|error)/);
	assert.doesNotMatch(source, /Unexpected secure credential value\.?\s*\+/);
});
