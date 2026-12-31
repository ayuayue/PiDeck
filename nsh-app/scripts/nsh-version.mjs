import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Cargo.toml 是兼容范围；实际参与构建的精确版本在 Cargo.lock。
export function requiredNshVersion() {
  const lock = readFileSync(new URL("../ext/pideck-core/Cargo.lock", import.meta.url), "utf8");
  const entries = lock.split(/^\[\[package\]\]\r?$/m).filter(entry => /^name = "nsh-core"\r?$/m.test(entry));
  const version = entries.length === 1 && entries[0].match(/^version = "(\d+\.\d+\.\d+)"\r?$/m)?.[1];
  if (!version) throw new Error("ext/pideck-core/Cargo.lock 必须锁定唯一的 nsh-core 正式版本。");
  return version;
}

export function checkNsh(bin) {
  const required = requiredNshVersion();
  const hint = `请安装或切换到 NSH ${required}（https://nsh.dev/docs/installation），检查 PATH 或用 NSH_BIN 指定可执行文件。`;
  let output;
  try {
    output = execFileSync(bin, ["--version"], { encoding: "utf8", stdio: "pipe", timeout: 10000 }).trim();
  } catch (error) {
    throw new Error(`无法执行 ${bin} --version（${error.code || error.status}）。${hint}`);
  }
  const actual = /^nsh\s+(\S+)/.exec(output)?.[1];
  if (actual !== required) throw new Error(`NSH CLI 版本不匹配：${bin} --version 返回「${output || "空"}」。${hint}`);
  console.log(`nsh: ${output}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`v${requiredNshVersion()}`);
