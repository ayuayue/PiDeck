import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * 把仓库已由 runtime:pack 产出的本地 runtime 装进隔离 userData。
 * 必须走和真实导入相同的校验/落位实现：不能用项目 node_modules 冒充安装态，
 * 否则 DSH 模型 UI 虽能加载，首次发送却会被新的 available-runtime 门控退回 Pi。
 */
export async function installLocalDshRuntime(userDataRoot: string): Promise<void> {
	const { loadTsCommonJs } = (await import(pathToFileURL(resolve("tests/helpers/loadTsCommonJs.mjs")).href)) as typeof import("../tests/helpers/loadTsCommonJs.mjs");
	const packageJson = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { version: string; dshRuntimeVersion?: string };
	const { DshRuntimeManager } = loadTsCommonJs("src/main/dsh/runtime/DshRuntimeManager.ts") as typeof import("../src/main/dsh/runtime/DshRuntimeManager");
	const { createTarExtractor } = loadTsCommonJs("src/main/dsh/runtime/dshRuntimeIo.ts", { stubs: { electron: { net: undefined } } }) as typeof import("../src/main/dsh/runtime/dshRuntimeIo");
	const manager = new DshRuntimeManager({
		layout: {
			runtimesRoot: join(userDataRoot, "profile", "runtimes", "dsh"),
			tempRoot: join(userDataRoot, "profile", "runtimes", ".tmp"),
		},
		appVersion: () => packageJson.version,
		extract: createTarExtractor(),
	});
	const archive = resolve(process.env.PIDECK_E2E_DSH_RUNTIME_DIR ?? "dist-runtime", `dsh-runtime-${process.platform}-${process.arch}.tgz`);
	const result = await manager.installFromArchive(archive);
	if (!result.ok) throw new Error(`Cannot install the local DSH runtime for E2E: ${result.error}`);
	if (packageJson.dshRuntimeVersion && packageJson.dshRuntimeVersion !== result.manifest.runtimeVersion) {
		throw new Error(`Local DSH runtime ${result.manifest.runtimeVersion} does not match declared ${packageJson.dshRuntimeVersion}`);
	}
	const active = manager.resolveActive();
	if (!active || active.manifest.runtimeVersion !== result.manifest.runtimeVersion) {
		throw new Error(`Installed DSH runtime is not discoverable for app ${packageJson.version} under ${userDataRoot}`);
	}
}
