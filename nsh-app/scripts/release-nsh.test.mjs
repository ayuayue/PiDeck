import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { validateUpdaterSigning } from './updater-signing.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = readFileSync(new URL('../../.github/workflows/release-nsh.yml', import.meta.url), 'utf8');
const block = workflow.split('      - name: Resolve version, ref and platform matrix')[1].split('        run: |')[1].split('      - name:')[0];
const source = block.trimEnd().split(/\r?\n/).slice(1).map((line) => line.slice(10)).join('\n');

function resolveMetadata(overrides = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'nsh-release-test-'));
  try {
    const output = join(folder, 'output.txt');
    const summary = join(folder, 'summary.md');
    writeFileSync(output, '');
    const bash = process.platform === 'win32' ? join(process.env.ProgramFiles || 'C:/Program Files', 'Git/bin/bash.exe') : 'bash';
    const result = spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', source], {
      cwd: root, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, EVENT_NAME: 'workflow_dispatch', REF_NAME: 'nsh', GITHUB_REF_VALUE: 'refs/heads/nsh',
        TARGET_REF: '', INPUT_PLATFORMS: 'all', INPUT_VERSION: '1.0.0', INPUT_PUBLISH: 'false', INPUT_HOT_ONLY: 'false',
        INPUT_CHANNEL: 'auto', INPUT_REQUIRE_SIGNING: 'true', RUN_NUMBER: '100',
        ...overrides, GITHUB_OUTPUT: output.replaceAll('\\', '/'), GITHUB_STEP_SUMMARY: summary.replaceAll('\\', '/') },
    });
    assert.ifError(result.error);
    return { code: result.status, stderr: result.stderr, outputs: Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').filter(Boolean).map((line) => {
      const separator = line.indexOf('='); return [line.slice(0, separator), line.slice(separator + 1)];
    })) };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

test('桌面模拟构建保持五平台与两架构，所有下游固定同一 commit', () => {
  for (const [platform, count] of [['all', 5], ['windows', 1], ['macos', 2], ['linux', 2]]) {
    const result = resolveMetadata({ INPUT_PLATFORMS: platform });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.outputs.publish, 'false');
    assert.equal(JSON.parse(result.outputs.matrix).length, count);
    assert.match(result.outputs.ref, /^[a-f\d]{40}$/);
  }
});

test('正式发布拒绝不完整平台、无 Mac 签名、错误版本与 beta 写入 stable', () => {
  for (const inputs of [
    { INPUT_PUBLISH: 'true', INPUT_PLATFORMS: 'windows' },
    { INPUT_PUBLISH: 'true', INPUT_REQUIRE_SIGNING: 'false' },
    { INPUT_PUBLISH: 'true', INPUT_VERSION: '0.16.2' },
    { INPUT_VERSION: '1.0.1-beta.1', INPUT_CHANNEL: 'stable' },
  ]) assert.notEqual(resolveMetadata(inputs).code, 0);
});

test('tag 发布计划、beta 与 hot-only 模拟正确隔离通道', () => {
  const tag = resolveMetadata({ EVENT_NAME: 'push', REF_NAME: 'v1.0.1', GITHUB_REF_VALUE: 'refs/tags/v1.0.1' });
  assert.equal(tag.code, 0, tag.stderr);
  assert.equal(tag.outputs.publish, 'true');
  assert.equal(tag.outputs.feed_tag, 'nsh-latest');
  const hot = resolveMetadata({ INPUT_HOT_ONLY: 'true', INPUT_VERSION: '1.0.1-beta.1' });
  assert.equal(hot.code, 0, hot.stderr);
  assert.equal(hot.outputs.publish, 'false');
  assert.equal(hot.outputs.tag, 'nsh-hot-v1.0.1-beta.1');
  assert.equal(hot.outputs.feed_tag, 'nsh-beta');
});

test('nsh 分支 push 只模拟构建，不继承 tag 的发布行为', () => {
  const branch = resolveMetadata({ EVENT_NAME: 'push' });
  assert.equal(branch.code, 0, branch.stderr);
  assert.equal(branch.outputs.publish, 'false');
  assert.equal(JSON.parse(branch.outputs.matrix).length, 5);
});

test('Intel Mac 传递 NSH 支持的 x86_64，产物命名仍保留 x64', () => {
  const script = readFileSync(new URL('./package.mjs', import.meta.url), 'utf8');
  const fn = script.slice(script.indexOf('function packageMacos()'), script.indexOf('function packageLinux()'));
  for (const [arch, expected] of [['x64', 'x86_64'], ['arm64', 'arm64']]) {
    let actual;
    const stop = new Error('captured');
    assert.throws(() => runInNewContext(`${fn}\npackageMacos()`, {
      opts: { arch }, stageRoot: '/stage', join,
      macNotaryAuthArgs: () => null, resolveMacSigning: () => ({ cleanup() {} }),
      runNshPackage(platform, stage, args) { actual = { platform, args }; throw stop; },
    }), (error) => error === stop);
    assert.equal(actual.platform, 'macos');
    assert.deepEqual(Array.from(actual.args), ['--arch', expected, '--sign', '-']);
  }
});

test('更新签名缺失、错误公钥和不完整代码包密钥必须阻断', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const env = { NSH_MANIFEST_SECRET: privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('base64') };
  const config = { updater: { publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') } };
  assert.doesNotThrow(() => validateUpdaterSigning(env, config));
  assert.throws(() => validateUpdaterSigning({}, config), /NSH_MANIFEST_SECRET/);
  assert.throws(() => validateUpdaterSigning({ NSH_MANIFEST_SECRET: 'invalid' }, config), /32/);
  assert.throws(() => validateUpdaterSigning(env, { updater: { publicKey: 'wrong' } }), /不匹配/);
  assert.throws(() => validateUpdaterSigning({ ...env, NSH_RELEASE_SECRET: 'secret' }, config), /同时配置/);
  assert.throws(() => validateUpdaterSigning({ ...env, NSH_REQUIRE_PACKAGE_KEY: 'true' }, config), /同时配置/);
});
