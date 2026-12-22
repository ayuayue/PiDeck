import { basename } from "node:path";
import type { PiInstallation } from "../../../shared/types";
import { compareVersions } from "../../utils/versionCompare";

/** 同名可执行文件 omp / omp.cmd / omp.exe 归为 omp 运行时，其余按 pi。 */
export function classifyInstallationFlavor(commandPath: string): NonNullable<PiInstallation["flavor"]> {
	const name = basename(commandPath)
		.toLowerCase()
		.replace(/\.(?:cmd|exe|bat|ps1)$/, "");
	return name === "omp" ? "omp" : "pi";
}

/**
 * 标记版本关系：
 * - 只在同一种运行时内比较版本（pi 与 omp 的版本号体系不同，不能互相判新旧）；
 * - 相同版本不标「较新」也不标「较旧」；
 * - 只有严格低于同组最高版本才标 isOlder（渲染层据此决定是否显示「版本较旧」）；
 * - 单份安装不标徽章；唯一最高版本才打 isNewest。
 */
export function markInstallationVersionNotes(installations: PiInstallation[]): void {
	const groups = new Map<string, PiInstallation[]>();
	for (const item of installations) {
		if (!item.version) continue;
		const flavor = item.flavor ?? "pi";
		const group = groups.get(flavor) ?? [];
		group.push(item);
		groups.set(flavor, group);
	}
	for (const group of groups.values()) {
		if (group.length < 2) continue;
		let maxVersion = group[0]?.version ?? "0.0.0";
		for (const item of group) {
			if (compareVersions(item.version ?? "0.0.0", maxVersion) > 0) maxVersion = item.version ?? maxVersion;
		}
		const topCount = group.filter((item) => compareVersions(item.version ?? "0.0.0", maxVersion) === 0).length;
		for (const item of group) {
			const cmp = compareVersions(item.version ?? "0.0.0", maxVersion);
			if (cmp < 0) item.isOlder = true;
			else if (cmp === 0 && topCount === 1) item.isNewest = true;
		}
	}
}
