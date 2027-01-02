import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPrevious, releaseVersion, verifyApk } from './apk-release.mjs';

const fingerprint = 'd8'.repeat(32);
const expected = { versionName: '1.0.0', versionCode: 23, fingerprint };
const badging = "package: name='app.pideck.remote' versionCode='23' versionName='1.0.0' platformBuildVersionName='16'";
const signature = `Verifies
Verified using v2 scheme (APK Signature Scheme v2): true
Verified using v3 scheme (APK Signature Scheme v3): true
Signer #1 certificate SHA-256 digest: ${fingerprint}
`;

test('APK 默认版本来自新版原生工程，可显式覆盖，非法版本拒绝', () => {
  const gradle = "android { defaultConfig { versionCode 1\nversionName '0.1.0' } }";
  assert.deepEqual(releaseVersion(gradle, {}), { versionName: '0.1.0', versionCode: 1 });
  assert.deepEqual(releaseVersion(gradle, { INPUT_VERSION_NAME: '1.0.0', INPUT_VERSION_CODE: '23' }), { versionName: '1.0.0', versionCode: 23 });
  for (const value of ['0', '-1', '01', '1.5', '2100000001', '1\nfoo=bar']) {
    assert.throws(() => releaseVersion(gradle, { INPUT_VERSION_CODE: value }));
  }
  assert.throws(() => releaseVersion(gradle, { INPUT_VERSION_NAME: '1.0.0-beta.1' }));
});

test('APK 通过包名、版本和固定发布证书校验', () => {
  assert.deepEqual(verifyApk(badging, signature, expected), {
    appId: 'app.pideck.remote', versionName: '1.0.0', versionCode: 23, certificateSha256: fingerprint,
  });
  assert.doesNotThrow(() => verifyApk(badging, signature.replace('v2): true', 'v2): false'), expected));
});

test('APK 拒绝旧版、Debug、错版本、错证书、多签名和无 v2/v3 签名', () => {
  for (const metadata of [badging.replace('app.pideck.remote', 'com.pideck.mobile'), badging.replace("'23'", "'22'"), `${badging}\napplication-debuggable`]) {
    assert.throws(() => verifyApk(metadata, signature, expected));
  }
  assert.throws(() => verifyApk(badging, signature, { ...expected, fingerprint: 'e1'.repeat(32) }));
  assert.throws(() => verifyApk(badging, `${signature}Signer #2 certificate SHA-256 digest: ${fingerprint}\n`, expected));
  assert.throws(() => verifyApk(badging, signature.replaceAll('): true', '): false'), expected));
});

test('Android stable 仅接受更高版本号', () => {
  assert.doesNotThrow(() => checkPrevious(badging, 24));
  assert.throws(() => checkPrevious(badging, 23));
  assert.throws(() => checkPrevious(badging, 22));
  assert.throws(() => checkPrevious(badging.replace('app.pideck.remote', 'com.pideck.mobile'), 24));
});
