import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load as loadYaml } from "js-yaml";
import { resolveReleaseDraft } from "../scripts/release-staging.mjs";

test("new releases are drafts; rerunning uploads retains published or draft visibility", () => {
	assert.equal(
		resolveReleaseDraft("example/app", "v1.2.3", () => ({ status: 1, stderr: "gh: Not Found (HTTP 404)" })),
		true,
	);
	for (const draft of [true, false])
		assert.equal(
			resolveReleaseDraft("example/app", "v1.2.3-beta.1", () => ({ status: 0, stdout: JSON.stringify({ draft }) })),
			draft,
		);
});

test("permission/network errors do not turn an existing published release into a draft", () => {
	for (const stderr of ["HTTP 401", "HTTP 403", "HTTP 429", "network timeout"]) assert.throws(() => resolveReleaseDraft("example/app", "v1.2.3", () => ({ status: 1, stderr })), /refusing/);
	assert.throws(() => resolveReleaseDraft("example/app", "v1.2.3", () => ({ status: 0, stdout: "{}" })), /draft state/);
});

test("stable and dev publish workflows stage uploads and require the merged mac manifest", () => {
	for (const name of ["release.yml", "build-dev.yml"]) {
		const source = readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
		assert.match(source, /id: release-staging/);
		assert.match(source, /run: node scripts\/release-staging\.mjs/);
		assert.match(source, /draft: \$\{\{ steps\.release-staging\.outputs\.draft == 'true' \}\}/);
		assert.match(source, /PIDECK_MAC_REQUIRE_NOTARIZATION:.*1/);
		const finalizer = source.slice(source.indexOf(name === "release.yml" ? "  finalize-release:" : "  publish-dev-release:"));
		assert.match(finalizer, /needs: \[[^\n]*merge-mac-update-manifest/);
		assert.match(finalizer, /gh release edit[^\n]*--draft=false/);
	}
});

test("stable and dev Linux packages rebuild native modules before packaging on both architectures", () => {
	for (const name of ["release.yml", "build-dev.yml"]) {
		const workflow = loadYaml(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8"));
		const job = workflow.jobs[name === "release.yml" ? "build-release" : "build-dev"];
		const targets = job.strategy.matrix.include.filter((target) => target.platform === "linux");
		assert.deepEqual(targets.map((target) => target.native_arch).sort(), ["arm64", "x64"], name);
		const install = job.steps.findIndex((step) => step.run === "npm ci");
		const rebuild = job.steps.findIndex((step) => step.run?.startsWith("node scripts/linux-native-baseline.js rebuild "));
		const pack = job.steps.findIndex((step) => /^Build (?:dev )?packages$/.test(step.name ?? ""));
		assert.ok(install >= 0 && rebuild > install && pack > rebuild, `${name}: rebuild must follow npm ci and precede packaging`);
		const step = job.steps[rebuild];
		assert.equal(step.if, "matrix.platform == 'linux'", name);
		assert.equal(step["continue-on-error"], undefined, name);
		for (const target of targets) {
			assert.equal(step.run.replace("${{ matrix.native_arch }}", target.native_arch), `node scripts/linux-native-baseline.js rebuild --platform linux-${target.native_arch}`, name);
		}
	}
});

test("Intel mac packages install native dependencies on an Intel runner", () => {
	for (const name of ["release.yml", "build-dev.yml"]) {
		const source = readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
		const runner = source.match(/name: macOS x64\s+os: ([^\n]+)/)?.[1];
		assert.match(runner ?? "", /^macos-\d+-intel$/, `${name}: x64 must not inherit arm64 macos-latest native packages`);
	}
	const manual = readFileSync(new URL("../.github/workflows/build-macos.yml", import.meta.url), "utf8");
	assert.match(manual, /runs-on:.*matrix.arch == 'x64'.*macos-\d+-intel/);
});
