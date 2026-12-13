import type { ChatMessage, SessionMessagePage } from "../../shared/types";
import type { SessionTurnPageOptions } from "./sessionTurnPageOptions";

/**
 * 读一轮次页并剥掉投递用的工具结果。
 *
 * 放在独立文件里：AgentManager 是存量巨文件（只准降不准升），这点逻辑留在里面
 * 会被 prettier 拆成多行，净增行数直接卡住提交闸门。
 */
export async function readDisplayTurnPageStrip(input: {
	read: (sessionPath: string, agentId: string, before: number | undefined, turnCount: number | undefined, beforeEntryId: string | undefined, options: SessionTurnPageOptions) => Promise<SessionMessagePage>;
	strip: (messages: ChatMessage[]) => ChatMessage[];
	sessionPath: string;
	agentId: string;
	before?: number;
	turnCount?: number;
	beforeEntryId?: string;
	options?: SessionTurnPageOptions;
}): Promise<SessionMessagePage> {
	const page = await input.read(input.sessionPath, input.agentId, input.before, input.turnCount, input.beforeEntryId, input.options ?? {});
	return { ...page, messages: input.strip(page.messages) };
}
