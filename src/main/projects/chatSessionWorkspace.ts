import { lstat, mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { readLocalFilePrefix } from "../sessions/scanner/sessionSummaryRead";

/**
 * 内置聊天项目的「每会话独立工作区」（settings.chatPerSessionWorkspace）。
 *
 * 背景：Chat 是**一个**内置项目，所有聊天会话共用 `chat-workspace` 作为 cwd，agent 的临时
 * 产物都往这个目录丢，长用之后彼此难以分辨，也不方便按会话清理。
 *
 * 开启后，新建聊天会话的 cwd 变成 `<chat-workspace>/<sessionId>/`：
 * - 侧栏仍是同一个 Chat 项目（不拆成 N 个项目，排序与聚合都不变）；
 * - 每个会话的文件天然隔离，删会话就能对应删目录；
 * - 代价是跨会话接力要显式给路径，所以默认关闭、由用户自己开。
 *
 * 刻意只作用于**新建**会话：已有会话的 cwd 一律不动，否则历史会话会因为路径变化
 * 找不到自己当初产生的文件。
 */

/** 会话工作区里放的说明文件：让 agent 知道这是临时目录，别把成果随手扔在这里。 */
const WORKSPACE_README = `# 会话工作区

这是当前会话独占的临时目录，创建于本会话开始时。

- 中间产物、临时脚本、下载的素材可以直接放这里，不会污染其他会话；
- 需要长期保留的成果请移到正式项目目录，本目录随时可能被清理；
- 与其他会话共享文件时，请显式引用对方的目录路径。
`;

/** 会话 id 会直接变成目录名：只接受这些字符。 */
const SESSION_DIR_NAME_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

export interface SessionWorkspaceInput {
	/** 内置聊天项目的根目录（`chat-workspace`）。 */
	chatRoot: string;
	/** 会话 id：同时作为子目录名。 */
	sessionId: string;
	/** 是否启用每会话独立工作区（settings.chatPerSessionWorkspace）。 */
	enabled: boolean;
}

/**
 * 解析某个聊天会话应该使用的 cwd。
 *
 * 返回 `undefined` 表示沿用项目根目录（历史行为 / 未开启 / 会话 id 不可用），
 * 调用方此时应保持原样，不要自行兜底拼接路径。
 */
export function resolveChatSessionCwd(input: SessionWorkspaceInput): string | undefined {
	if (!input.enabled) return undefined;
	const sessionId = input.sessionId.trim();
	// 首字符不能是 `.`：`.` 与 `..` 在 Windows 上会分别规范化为 chatRoot 本身和其父目录，
	// 等于把 cwd 挪出工作区（实测 chatRoot=C:\chat-root + ".." → C:\）。点开头的隐藏名也一并拒绝，
	// 会话 id 是本应用生成的 UUID，没有用点开头的理由。
	if (!SESSION_DIR_NAME_PATTERN.test(sessionId) || sessionId.endsWith(".")) return undefined;
	if (!input.chatRoot) return undefined;
	const chatRoot = resolve(input.chatRoot);
	const target = join(chatRoot, sessionId);
	// 纵深防御：即使正则被后续改动放宽，也要求规范化后仍是 chatRoot 的直接子目录。
	if (dirname(target) !== chatRoot || basename(target) !== sessionId) return undefined;
	return target;
}

/** 恢复也走 create。只用文件头确认原本就使用该会话的子目录，不能直接把文件里的路径交给 spawn。 */
export async function selectChatSessionCwd(input: SessionWorkspaceInput, sessionPath?: string): Promise<string | undefined> {
	if (!sessionPath) return resolveChatSessionCwd(input);
	const expected = resolveChatSessionCwd({ ...input, enabled: true });
	if (!expected) return undefined;
	try {
		const prefix = await readLocalFilePrefix(sessionPath, 16 * 1024);
		const header = JSON.parse(prefix.split("\n", 1)[0]);
		return header?.type === "session" && header.cwd === expected ? expected : undefined;
	} catch {
		// 旧文件、尚未落盘或头部损坏：不为历史会话新派生目录。
		return undefined;
	}
}

/**
 * 确保会话工作区存在，并写入说明文件。返回是否可用。
 *
 * 幂等：目录已存在时不重复写 README（用户可能改过它）。
 * 目录本身建不出来时返回 `false`——调用方必须回退到项目根目录，
 * 否则会把一个不存在的路径交给 spawn，会话在后续步骤才失败。
 * README 写失败不算失败：目录已经可用，说明文件只是便利。
 */
export async function ensureSessionWorkspace(cwd: string): Promise<boolean> {
	try {
		await mkdir(cwd, { recursive: true });
		// 已有的同名链接或 junction 不得把 README 和 cwd 引向工作区外。
		if (!(await lstat(cwd)).isDirectory()) return false;
	} catch {
		return false;
	}
	try {
		await writeFile(join(cwd, "README.md"), WORKSPACE_README, { encoding: "utf8", flag: "wx" });
	} catch {
		// EEXIST = 已存在（用户改过也不覆盖）；其他写失败也不影响目录可用性
	}
	return true;
}
