import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

function syncRelease(tag, prerelease) {
	// Mock transport in the child: exercise the real CLI without credentials or network.
	const preload = `
		let created = false;
		globalThis.fetch = async (url, options = {}) => {
			const target = new URL(url);
			if (target.hostname === "api.github.com") {
				if (target.pathname.endsWith("/nsgo-stable")) return new Response("{}", {status: 404});
				return Response.json({tag_name: ${JSON.stringify(tag)}, prerelease: ${prerelease}, assets: []});
			}
			if (target.hostname !== "api.atomgit.com") throw new Error("Unexpected network request");
			if (options.method === "POST") {
				created = true;
				return Response.json({}, {status: 201});
			}
			return created ? Response.json({assets: []}) : new Response("{}", {status: 404});
		};
	`;
	return spawnSync(process.execPath, [
		"--import", "data:text/javascript," + encodeURIComponent(preload),
		"scripts/sync-release-to-atomgit.mjs", "--tags", tag,
	], {
		encoding: "utf8", timeout: 10_000,
		env: {...process.env, ATOMGIT_TOKEN: "test-token", GH_TOKEN: "", GITHUB_TOKEN: ""},
	});
}

test("standalone Android runtime prerelease is mirrored", () => {
	const result = syncRelease("android-runtime-v1", true);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /已创建 AtomGit Release/);
});

test("application dev prereleases remain excluded", () => {
	for (const tag of ["nsgo-dev", "android-runtime-v0", "android-runtime-v1-dev"]) {
		const result = syncRelease(tag, true);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /跳过/);
		assert.doesNotMatch(result.stdout, /已创建 AtomGit Release/);
	}
});

test("stable application releases are still mirrored", () => {
	const result = syncRelease("nsgo-v2.0.0", false);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /已创建 AtomGit Release/);
});
