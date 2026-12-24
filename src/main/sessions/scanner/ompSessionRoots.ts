import { existsSync } from "node:fs";
import { isLegacySessionNameLine, isOmpTitleLine, moveLeadingOmpTitleAfterSession, stripLegacySessionNameLine, tryRestorePathGluedHeader } from "../sessionNameLine";

/** 三种头修复里只选一种：路径粘连优先，其次 omp title 后移，最后才剥旧 sessionName。 */
export function repairedSessionHeader(raw: string, head: string): string | null {
	const restoredFirstLine = tryRestorePathGluedHeader(head);
	if (restoredFirstLine !== null) return raw.replace(/^[^\n]*/, () => restoredFirstLine);
	if (headLooksLikeLeadingOmpTitle(head)) return moveLeadingOmpTitleAfterSession(raw);
	if (!hasLegacySessionNameLine(head)) return null;
	const stripped = stripLegacySessionNameLine(raw);
	return stripped === raw ? null : stripped;
}

function hasLegacySessionNameLine(text: string): boolean {
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		return isLegacySessionNameLine(trimmed);
	}
	return false;
}

/** 文件头是否以 omp 的 title 行开头。只看已读到的头，避免启动前读整文件。 */
export function headLooksLikeLeadingOmpTitle(text: string): boolean {
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		return isOmpTitleLine(trimmed);
	}
	return false;
}

/** 本机 omp 会话根。目录不存在时不并入扫描，避免空根拖慢启动。 */
export function existingOmpSessionRoot(ompRoot: string): string | undefined {
	return existsSync(ompRoot) ? ompRoot : undefined;
}

/** 非 WSL 时把已存在的 omp 根补进扫描根。已有同路径时不重复加。 */
export function appendNativeOmpRoot(roots: string[], input: { wsl: boolean; piRoot: string; ompRoot: string; normalize: (path: string) => string }): void {
	if (input.wsl) return;
	for (const root of [input.piRoot, existingOmpSessionRoot(input.ompRoot)].filter((root): root is string => Boolean(root))) {
		const normalized = input.normalize(root);
		if (roots.some((existing) => input.normalize(existing) === normalized)) continue;
		roots.push(root);
	}
}
