import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { load } from "js-yaml";

const workflow = load(readFileSync(".github/workflows/mobile-ios-signing-check.yml", "utf8"));
const job = workflow.jobs.check;
const [step] = job.steps;

test("only manual main checks can use the three signing secrets; no checkout or artifact steps", () => {
	assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
	assert.deepEqual(workflow.permissions, {});
	assert.equal(job.if, "github.repository == 'ayuayue/PiDeck' && github.ref == 'refs/heads/main'");
	assert.equal(job.steps.length, 1);
	assert.equal(step.shell, "node {0}");
	assert.deepEqual(Object.keys(step.env).sort(), ["APPLE_TEAM_ID", "MAC_CSC_KEY_PASSWORD", "MAC_CSC_LINK"]);
});

// Execute the workflow itself with disposable inputs. Replace only the macOS tools and certificate decoding.
function probe(t, scenario) {
	const dir = mkdtempSync(join(tmpdir(), "ios-signing-check-"));
	t.after(() => rmSync(dir, { force: true, recursive: true }));
	const fixture = `
		const scenario = ${JSON.stringify(scenario)};
		const hash = 'A'.repeat(40);
		require('node:crypto').X509Certificate = class {
			fingerprint = hash.match(/../g).join(':');
			toLegacyObject() {
				const kind = scenario === 'mac' ? 'Developer ID Application' : 'Apple Distribution';
				return { subject: { CN: kind + ': private-name', OU: scenario === 'team' ? 'OTHER00000' : 'TEAM123456' } };
			}
		};
		require('node:child_process').execFileSync = (file, args, options) => {
			if (options.env.MAC_CSC_LINK) throw Error('leaked env');
			if (file === '/usr/bin/codesign') {
				if (scenario === 'sign') throw Error('private-name');
				console.log(args.includes('--verify') ? 'verified-fixture' : 'signed-fixture');
			} else if (args[0] === 'find-certificate') return '-----BEGIN CERTIFICATE-----\\nAA==\\n-----END CERTIFICATE-----';
			else if (args[0] === 'find-identity') return scenario === 'invalid' ? '' : '  1) ' + hash + ' "private-name"';
			else if (args[0] === 'import' && scenario === 'bad-p12') throw Error('private-password');
			else if (args[0] === 'delete-keychain') console.log('deleted-fixture');
			return '';
		};
	`;
	const result = spawnSync(process.execPath, ["--input-type=commonjs"], {
		input: fixture + step.run,
		encoding: "utf8",
		timeout: 5000,
		env: { RUNNER_TEMP: dir, APPLE_TEAM_ID: "TEAM123456", MAC_CSC_LINK: "ZmFrZQ==", MAC_CSC_KEY_PASSWORD: "private-password" },
	});
	assert.ifError(result.error);
	assert.doesNotMatch(result.stdout + result.stderr, /private-|TEAM123456|ZmFrZQ==/);
	assert.match(result.stdout, /deleted-fixture/);
	assert.deepEqual(readdirSync(dir), []);
	return result;
}

test("matching distribution identity must sign and verify before passing", (t) => {
	const result = probe(t, "valid");
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.match(result.stdout, /signed-fixture[\s\S]*verified-fixture[\s\S]*IOS_SIGNING_OK/);
});

for (const [scenario, reason] of Object.entries({ mac: "NO_IOS_DISTRIBUTION", team: "TEAM_MISMATCH", invalid: "NO_VALID_IDENTITY", "bad-p12": "IMPORT_FAILED", sign: "SIGN_PROBE_FAILED" })) {
	test(`reject ${scenario} with a redacted diagnostic and clean up`, (t) => {
		const result = probe(t, scenario);
		assert.equal(result.status, 1);
		assert.match(result.stdout, new RegExp(reason));
		assert.doesNotMatch(result.stdout, /signed-fixture|IOS_SIGNING_OK/);
	});
}
