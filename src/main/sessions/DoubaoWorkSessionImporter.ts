import { app } from "electron";
import { randomUUID } from "node:crypto";
import { open, rm, utimes } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { DoubaoWorkImportReport, DoubaoWorkImportResult, DoubaoWorkImportStatus, DoubaoWorkSessionSummary } from "../../shared/types";
import { convertDoubaoWorkSession, convertDoubaoWorkSessionTo } from "./doubaoWorkSessionConvert";
import { collectDoubaoWorkTrajectories, getDoubaoWorkTargetPath, parseDoubaoWorkSourcePath, readDoubaoWorkImportMeta, readDoubaoWorkSession, readDoubaoWorkTrajectoryRecords, resolveDoubaoWorkSessionsRoot, type ParsedDoubaoWorkSession } from "./doubaoWorkSessionSource";
import { readDoubaoWorkProjectMap } from "./doubaoWorkProjectMap";
import { ensureProjectSessionDir, normalizePath } from "./importShared";
import { defaultSessionImportCopy, type SessionImportCopy } from "./SessionImportCopy";
import { createBufferedLineSink, mapWithConcurrency, renameWithRetry, SESSION_SCAN_CONCURRENCY } from "./sessionSourceHead";

/**
 * 导入豆包工作（DoubaoWork）会话为 pi 原生会话文件。
 *
 * 数据目录固定在应用 User Data 下（见 doubaoWorkSessionSource.resolveDoubaoWorkSessionsRoot）；
 * 会话文件本身不按项目分目录，项目归属从豆包工作 IndexedDB 项目缓存（doubaoWorkProjectMap）读取，
 * 扫描只返回 workspace 与当前项目路径匹配的会话，导入写入当前项目。
 * 解析、转换、编排分别落在 doubaoWorkSessionSource / Convert / 本文件。
 */
export class DoubaoWorkSessionImporter {
	private readonly sessionsRoot: string;
	private readonly piRoot = join(app.getPath("home"), ".pi", "agent", "sessions");

	constructor(
		private readonly translate: SessionImportCopy = defaultSessionImportCopy,
		sessionsRootOverride?: string,
	) {
		this.sessionsRoot = sessionsRootOverride ?? resolveDoubaoWorkSessionsRoot(app.getPath("home"));
	}

	async scan(projectPath: string): Promise<DoubaoWorkSessionSummary[]> {
		const files = await collectDoubaoWorkTrajectories(this.sessionsRoot).catch(() => []);
		if (files.length === 0) return [];
		// 会话文件不记录项目归属：读豆包工作 IndexedDB 项目缓存（Default/IndexedDB）按 workspace 匹配当前项目。
		const indexedDbDir = resolve(this.sessionsRoot, "..", "..", "..", "..", "IndexedDB");
		const workspaceBySession = await readDoubaoWorkProjectMap(indexedDbDir).catch(() => new Map<string, string>());
		const targetProject = normalizePath(projectPath);
		const matched = files.filter((file) => {
			try {
				const { sessionId } = parseDoubaoWorkSourcePath(this.sessionsRoot, file);
				const workspace = workspaceBySession.get(sessionId);
				return Boolean(workspace) && normalizePath(workspace) === targetProject;
			} catch {
				return false;
			}
		});
		if (matched.length === 0) return [];
		const sessions = await mapWithConcurrency(matched, SESSION_SCAN_CONCURRENCY, (file) => readDoubaoWorkSession(this.sessionsRoot, file).catch(() => null));
		const summaries = await Promise.all(
			sessions
				.filter((session): session is ParsedDoubaoWorkSession => Boolean(session))
				.map(async (session) => {
					const summary = await this.toSummary(session, projectPath);
					return summary.messageCount > 0 ? summary : null;
				}),
		);
		return summaries.filter((summary): summary is DoubaoWorkSessionSummary => Boolean(summary)).sort((a, b) => b.updatedAt - a.updatedAt);
	}

	async import(projectPath: string, sourcePaths: string[]): Promise<DoubaoWorkImportReport> {
		const results: DoubaoWorkImportResult[] = [];
		for (const sourcePath of sourcePaths) {
			results.push(await this.importOne(projectPath, sourcePath));
		}
		return {
			results,
			imported: results.filter((result) => result.success).length,
			failed: results.filter((result) => result.success === false).length,
		};
	}

	private async importOne(projectPath: string, sourcePath: string): Promise<DoubaoWorkImportResult> {
		let handle: Awaited<ReturnType<typeof open>> | undefined;
		let tempPath: string | undefined;
		try {
			const parsed = await readDoubaoWorkSession(this.sessionsRoot, sourcePath);
			const targetPath = getDoubaoWorkTargetPath(this.piRoot, projectPath, parsed.sessionId);
			const existing = await readDoubaoWorkImportMeta(targetPath);
			await ensureProjectSessionDir(this.piRoot, projectPath);
			// 临时文件放目标目录旁（同盘原子改名），不写进豆包工作源目录。
			tempPath = join(dirname(targetPath), `.pideck-import-${randomUUID().slice(0, 8)}.tmp`);

			handle = await open(tempPath, "w");
			const buffered = createBufferedLineSink(handle);
			const converted = await convertDoubaoWorkSessionTo({
				projectPath,
				session: parsed,
				translate: this.translate,
				entries: readDoubaoWorkTrajectoryRecords(parsed.sourcePath),
				sink: buffered.sink,
			});
			await buffered.flush();
			await handle.close();
			handle = undefined;
			await renameWithRetry(tempPath, targetPath);

			// 侧栏列表时间取文件 mtime：写入后回拨为会话真实最后时间，
			// 避免导入会话全部显示为「刚刚导入」并排序置顶（与其他导入器同口径）。
			if (parsed.lastTimestamp > 0) {
				const stamp = new Date(parsed.lastTimestamp);
				await utimes(targetPath, stamp, stamp);
			}

			return {
				id: parsed.sessionId,
				sourcePath,
				targetPath,
				title: converted.title,
				success: true,
				overwritten: Boolean(existing),
				messageCount: converted.messageCount,
			};
		} catch (error) {
			await handle?.close().catch(() => undefined);
			if (tempPath) await rm(tempPath, { force: true }).catch(() => undefined);
			return {
				id: sourcePath,
				sourcePath,
				success: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}

	private async toSummary(session: ParsedDoubaoWorkSession, projectPath: string): Promise<DoubaoWorkSessionSummary> {
		const targetPath = getDoubaoWorkTargetPath(this.piRoot, projectPath, session.sessionId);
		const importMeta = await readDoubaoWorkImportMeta(targetPath);
		const converted = await convertDoubaoWorkSession({ projectPath, session, translate: this.translate });
		const status: DoubaoWorkImportStatus = !importMeta ? "new" : importMeta.sourceMtime === session.sourceMtime && importMeta.sourceSize === session.sourceSize ? "current" : "outdated";

		return {
			id: session.sessionId,
			sourcePath: session.sourcePath,
			targetPath,
			cwd: session.cwd || projectPath,
			title: converted.title,
			preview: converted.preview,
			createdAt: session.firstTimestamp,
			updatedAt: session.lastTimestamp,
			messageCount: converted.messageCount,
			status,
			sourceSize: session.sourceSize,
			importedSourceMtime: importMeta?.sourceMtime,
		};
	}
}
