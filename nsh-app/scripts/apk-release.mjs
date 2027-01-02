import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function releaseVersion(source, env) {
  const versionName = env.INPUT_VERSION_NAME || source.match(/versionName\s+'([^']+)'/)?.[1];
  const versionCode = env.INPUT_VERSION_CODE || source.match(/versionCode\s+(\d+)/)?.[1];
  if (!/^\d+\.\d+\.\d+$/.test(versionName || '')) throw new Error('versionName 必须为数字三段版本');
  if (!/^[1-9]\d*$/.test(versionCode || '') || Number(versionCode) > 2100000000) throw new Error('versionCode 必须为 1..2100000000');
  return { versionName, versionCode: Number(versionCode) };
}

export function verifyApk(badging, signature, expected) {
  const pkg = badging.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m);
  if (!pkg || pkg[1] !== 'app.pideck.remote' || pkg[2] !== String(expected.versionCode) || pkg[3] !== expected.versionName) {
    throw new Error('APK 包名或版本与本次构建不符（必须为新版 app.pideck.remote）');
  }
  if (/^application-debuggable/m.test(badging)) throw new Error('禁止上传 debuggable APK');
  const normalize = (value) => String(value).replaceAll(':', '').trim().toLowerCase();
  const fingerprint = normalize(expected.fingerprint);
  const signers = [...signature.matchAll(/^Signer #(\d+) certificate SHA-256 digest:\s*([a-f\d:]+)\s*$/gim)];
  if (!/^[a-f\d]{64}$/.test(fingerprint) || signers.length !== 1 || signers[0][1] !== '1' || normalize(signers[0][2]) !== fingerprint) {
    throw new Error('APK 签名证书与 MOBILE_EXPECTED_CERT_SHA256 不符');
  }
  if (!/^Verified using v[23] scheme .*: true\s*$/m.test(signature)) throw new Error('APK 缺少有效 v2/v3 签名');
  return { appId: pkg[1], versionName: pkg[3], versionCode: Number(pkg[2]), certificateSha256: fingerprint };
}

export function checkPrevious(badging, versionCode) {
  const previous = badging.match(/^package: name='app\.pideck\.remote' versionCode='(\d+)'/m);
  if (!previous || Number(previous[1]) >= Number(versionCode)) throw new Error('stable APK 包名异常或 versionCode 未递增');
}

function main() {
  const mode = process.argv[2];
  if (mode === 'prepare') {
    for (const name of ['MOBILE_SIGNING_KEYSTORE_BASE64', 'MOBILE_STORE_PASSWORD', 'MOBILE_KEY_ALIAS', 'MOBILE_KEY_PASSWORD', 'MOBILE_EXPECTED_CERT_SHA256']) {
      if (!process.env[name]) throw new Error(`缺少 ${name}，签名构建已停止`);
    }
    const source = readFileSync(new URL('../mobile-native/android/build.gradle', import.meta.url), 'utf8');
    const version = releaseVersion(source, process.env);
    appendFileSync(process.env.GITHUB_OUTPUT, `version_name=${version.versionName}\nversion_code=${version.versionCode}\n`);
    return;
  }
  if (mode === 'check-previous') {
    checkPrevious(readFileSync(process.argv[3], 'utf8'), process.env.VERSION_CODE);
    return;
  }
  if (mode !== 'verify') throw new Error('用法：apk-release.mjs prepare|verify <目录>|check-previous <badging.txt>');
  const dir = resolve(process.argv[3]);
  const info = verifyApk(readFileSync(resolve(dir, 'badging.txt'), 'utf8'), readFileSync(resolve(dir, 'signature.txt'), 'utf8'), {
    versionName: process.env.VERSION_NAME, versionCode: process.env.VERSION_CODE, fingerprint: process.env.MOBILE_EXPECTED_CERT_SHA256,
  });
  const apk = readFileSync(resolve(dir, 'PiDeckRemote.apk'));
  info.sha256 = createHash('sha256').update(apk).digest('hex');
  info.size = apk.length;
  writeFileSync(resolve(dir, 'apk-metadata.json'), `${JSON.stringify(info, null, 2)}\n`);
  writeFileSync(resolve(dir, 'SHA256SUMS.txt'), `${info.sha256}  PiDeckRemote.apk\n`);
  console.log(`已验证 ${info.appId} ${info.versionName} (${info.versionCode})，SHA256 ${info.sha256}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
