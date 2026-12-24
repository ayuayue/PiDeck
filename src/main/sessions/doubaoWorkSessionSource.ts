import { readdir, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { readImportMetaHead } from "./importMetaHead";
import { assertSourceWithinRoot } from "./importPathGuard";
import { readJsonlObjects, readSessionSourceHead, SESSION_SCAN_HEAD_BYTES } from "./sessionSourceHead";
import { getProjectSessionDir } from "./importShared";

/**
 * 豆包工作（DoubaoWork）本地会话源。
 *
 * 与其它导入源的差异：豆包工作不按项目分目录，全部会话集中在固定工作区下：
 *   <User Data>/Default/.doubaowork/agent_mode/workspace/.sessions/<sessionId>/
 *     agents/<agentId>/system/assignment.md   每个用户 turn 的原始需求 + ISO 时间戳
 *     agents/<agentId>/system/trajectory.jsonl OpenAI 风格消息流（assistant / tool / user）
 * Windows 在 %LOCALAPPDATA%/DoubaoWork；macOS/Linux 按 Electron 常规应用数据目录猜路径。
 *
 * 只读取文本文件（不碰 IndexedDB / LevelDB 缓存）；子代理目录（assignment.md 标
 * Role: sub_agent）不导入，只取 main agent 的转录，避免同一段对话在列表里重复。
 */

export const DOUBAO_WORK_DISPLAY_NAME = "豆包工作";
export const DOUBAO_WORK_PROVIDER = "doubaowork";
export const DOUBAO_WORK_FILE_PREFIX = "doubaowork_";
export const DOUBAO_WORK_IMPORT_MARKER = "doubaowork_import";

export type DoubaoWorkRecord = Record<string, unknown>;

export type DoubaoWorkRequirement = {
	/** 毫秒时间戳；解析失败为 0 */
	timestamp: number;
	text: string;
};

export type DoubaoWorkSessionMeta = {
	sessionId: string;
	agentId: string;
	/** 源工作区路径未知（豆包工作会话是全局工作区），由调用方回退为目标项目路径 */
	cwd: string;
	sourcePath: string;
	assignmentPath: string;
	/** 两个源文件的合计大小与最大 mtime：任一文件更新都会触发 outdated */
	sourceSize: number;
	sourceMtime: number;
	firstTimestamp: number;
	lastTimestamp: number;
	requirements: DoubaoWorkRequirement[];
};

export type ParsedDoubaoWorkSession = DoubaoWorkSessionMeta & {
	entries: DoubaoWorkRecord[];
};

export type DoubaoWorkImportMeta = {
	sourceMtime: number;
	sourceSize: number;
};

/**
 * 解析豆包工作会话根目录。
 * Windows 真实安装位置：%LOCALAPPDATA%\DoubaoWork\User Data\Default\.doubaowork\agent_mode\workspace\.sessions
 */
export function resolveDoubaoWorkSessionsRoot(home: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
	const tail = ["DoubaoWork", "User Data", "Default", ".doubaowork", "agent_mode", "workspace", ".sessions"];
	if (platform === "win32") {
		const localAppData = env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
		return join(localAppData, ...tail);
	}
	if (platform === "darwin") {
		return join(home, "Library", "Application Support", ...tail);
	}
	const configHome = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
	return join(configHome, ...tail);
}

/**
 * 从 assignment.md 解析用户 turn 列表。
 * 兼容两种头部格式：
 *   1. 旧版：直接以 `## [ISO] 需求` 开头；
 *   2. 新版：先有 `# Assignment` 元信息头，再跟着同样的需求段。
 * 每段正文到下一个 `## [` 或 EOF 为止。
 */
export function parseDoubaoWorkRequirements(text: string): DoubaoWorkRequirement[] {
	const requirements: DoubaoWorkRequirement[] = [];
	let current: { timestamp: number; lines: string[] } | null = null;
	const flush = () => {
		if (!current) return;
		const body = current.lines.join("\n").trim();
		if (body) requirements.push({ timestamp: current.timestamp, text: body });
		current = null;
	};
	for (const rawLine of text.split(/\r?\n/)) {
		const heading = /^## \[([^\]]+)\]\s*需求/.exec(rawLine.trim());
		if (heading) {
			flush();
			const parsed = Date.parse(heading[1]);
			current = { timestamp: Number.isFinite(parsed) ? parsed : 0, lines: [] };
			continue;
		}
		if (current) current.lines.push(rawLine);
	}
	flush();
	return requirements;
}

function parseTrajectoryHead(head: string): DoubaoWorkRecord[] {
	const entries: DoubaoWorkRecord[] = [];
	for (const line of head.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			const parsed = JSON.parse(line) as unknown;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				entries.push(parsed as DoubaoWorkRecord);
			}
		} catch {
			// 头部截断可能切在行中间：坏行跳过（与导入路径的宽容解析同策略）
		}
	}
	return entries;
}

/**
 * 把源路径拆成 sessionId/agentId，并校验它确实位于豆包工作会话根下的固定层级：
 * <root>/<sessionId>/agents/<agentId>/system/trajectory.jsonl
 */
export function parseDoubaoWorkSourcePath(sessionsRoot: string, trajectoryPath: string): { sessionId: string; agentId: string } {
	assertSourceWithinRoot(sessionsRoot, trajectoryPath, DOUBAO_WORK_DISPLAY_NAME);
	const parts = relative(sessionsRoot, trajectoryPath)
		.split(/[\\/]+/)
		.filter(Boolean);
	if (parts.length !== 5 || parts[1] !== "agents" || parts[3] !== "system" || parts[4] !== "trajectory.jsonl") {
		throw new Error(`Invalid ${DOUBAO_WORK_DISPLAY_NAME} session source: ${trajectoryPath}`);
	}
	return { sessionId: parts[0], agentId: parts[2] };
}

export function assertDoubaoWorkSourcePath(sessionsRoot: string, trajectoryPath: string): void {
	parseDoubaoWorkSourcePath(sessionsRoot, trajectoryPath);
}

async function readAgentRole(assignmentPath: string): Promise<string> {
	try {
		const { head } = await readSessionSourceHead(assignmentPath, 4096);
		const match = /^-\s*Role:\s*(\S+)/m.exec(head);
		return match ? match[1].trim().toLowerCase() : "";
	} catch {
		return "";
	}
}

/** 在单个会话目录中选出主 agent 的 trajectory.jsonl；旧格式无 Role 行时按无角色候选兜底。 */
async function pickMainAgentTrajectory(sessionDir: string): Promise<string | null> {
	let agents;
	try {
		agents = await readdir(join(sessionDir, "agents"), { withFileTypes: true });
	} catch {
		return null;
	}
	const candidates: Array<{ trajectoryPath: string; role: string; mtimeMs: number }> = [];
	for (const entry of agents) {
		if (!entry.isDirectory()) continue;
		const systemDir = join(sessionDir, "agents", entry.name, "system");
		const trajectoryPath = join(systemDir, "trajectory.jsonl");
		const trajectoryInfo = await stat(trajectoryPath).catch(() => null);
		if (!trajectoryInfo?.isFile()) continue;
		const role = await readAgentRole(join(systemDir, "assignment.md"));
		candidates.push({ trajectoryPath, role, mtimeMs: trajectoryInfo.mtimeMs });
	}
	if (candidates.length === 0) return null;
	const mainCandidates = candidates.filter((candidate) => candidate.role === "main");
	const eligible = mainCandidates.length > 0 ? mainCandidates : candidates.filter((candidate) => candidate.role === "" || candidate.role === "main");
	if (eligible.length === 0) return null;
	eligible.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return eligible[0].trajectoryPath;
}

/** 列出所有可导入会话的主 agent trajectory.jsonl 路径（不读正文，只做目录枚举与 stat）。 */
export async function collectDoubaoWorkTrajectories(sessionsRoot: string): Promise<string[]> {
	let entries;
	try {
		entries = await readdir(sessionsRoot, { withFileTypes: true });
	} catch {
		return [];
	}
	const trajectories: string[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const trajectoryPath = await pickMainAgentTrajectory(join(sessionsRoot, entry.name));
		if (trajectoryPath) trajectories.push(trajectoryPath);
	}
	return trajectories;
}

/** 读取会话元数据（import 流式路径用：不读 trajectory 正文，只读 assignment 头部 + stat）。 */
export async function readDoubaoWorkSessionMeta(sessionsRoot: string, trajectoryPath: string): Promise<DoubaoWorkSessionMeta> {
	const { sessionId, agentId } = parseDoubaoWorkSourcePath(sessionsRoot, trajectoryPath);
	const assignmentPath = join(dirname(trajectoryPath), "assignment.md");
	const trajectoryInfo = await stat(trajectoryPath);
	const assignmentInfo = await stat(assignmentPath).catch(() => null);

	let requirements: DoubaoWorkRequirement[] = [];
	if (assignmentInfo?.isFile()) {
		const { head } = await readSessionSourceHead(assignmentPath, SESSION_SCAN_HEAD_BYTES);
		requirements = parseDoubaoWorkRequirements(head);
	}

	const firstTimestamp = requirements.find((requirement) => requirement.timestamp > 0)?.timestamp ?? trajectoryInfo.mtimeMs;
	const lastRequirementTimestamp = [...requirements].reverse().find((requirement) => requirement.timestamp > 0)?.timestamp ?? 0;
	const lastTimestamp = lastRequirementTimestamp > 0 ? lastRequirementTimestamp : trajectoryInfo.mtimeMs;

	return {
		sessionId,
		agentId,
		cwd: "",
		sourcePath: trajectoryPath,
		assignmentPath,
		sourceSize: trajectoryInfo.size + (assignmentInfo?.size ?? 0),
		sourceMtime: Math.max(trajectoryInfo.mtimeMs, assignmentInfo?.mtimeMs ?? 0),
		firstTimestamp,
		lastTimestamp,
		requirements,
	};
}

/** 扫描用：元数据 + trajectory 头部消息（有界读取，标题/预览/条数口径与导入一致）。 */
export async function readDoubaoWorkSession(sessionsRoot: string, trajectoryPath: string): Promise<ParsedDoubaoWorkSession> {
	const meta = await readDoubaoWorkSessionMeta(sessionsRoot, trajectoryPath);
	const { head } = await readSessionSourceHead(trajectoryPath);
	return { ...meta, entries: parseTrajectoryHead(head) };
}

/** 导入用：逐行流式读取 trajectory.jsonl（坏行跳过，容忍活跃会话末行半写）。 */
export async function* readDoubaoWorkTrajectoryRecords(trajectoryPath: string): AsyncGenerator<DoubaoWorkRecord> {
	for await (const record of readJsonlObjects(trajectoryPath, { skipBadLines: true })) {
		yield record as DoubaoWorkRecord;
	}
}

export function getDoubaoWorkTargetPath(piRoot: string, projectPath: string, sessionId: string): string {
	const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, "-");
	return join(getProjectSessionDir(piRoot, projectPath), `${DOUBAO_WORK_FILE_PREFIX}${safeId}.jsonl`);
}

export async function readDoubaoWorkImportMeta(targetPath: string): Promise<DoubaoWorkImportMeta | undefined> {
	return readImportMetaHead(targetPath, DOUBAO_WORK_IMPORT_MARKER);
}
