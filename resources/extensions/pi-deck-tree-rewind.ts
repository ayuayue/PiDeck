/**
 * PiDeck in-place session tree rewind adapter（内部扩展，host-boundaries 例外十）。
 *
 * RPC 顶层没有 `navigate_tree` 命令（`fork`/`clone` 都会新建会话文件），但 pi 在 RPC 模式下
 * 已把 `commandContextActions.navigateTree` 接到 `AgentSession.navigateTree`，因此扩展 `ctx.navigateTree`
 * 可以在同一个 JSONL 会话文件内原地移动 leaf、刷新模型上下文并保留旧分支记录。
 *
 * 只注册一个命令、不做摘要、不碰文件。宿主在发送前核对命令来源文件，发送后用原生 `get_entries`
 * 的 `leafId` 独立核验是否真正落到了目标位置（不以 `prompt` 的 disposition 代替结果校验）。
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const TREE_REWIND_COMMAND_NAME = "pideck-tree-rewind";
/** 持久化 leaf 指针的 customType（不进 LLM 上下文、不注册 renderer 不显示为卡片、pi-deck- 前缀强制隐藏）。 */
export const TREE_REWIND_MARKER_CUSTOM_TYPE = "pi-deck-tree-rewind";
const ENTRY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export default function piDeckTreeRewind(pi: ExtensionAPI): void {
	pi.registerCommand(TREE_REWIND_COMMAND_NAME, {
		description: "Rewind the active branch in place to just before a user message (internal adapter)",
		handler: async (args, ctx) => {
			const entryId = args.trim();
			if (!ENTRY_ID_PATTERN.test(entryId)) {
				throw new Error("Invalid entry ID for in-place rewind.");
			}
			if (!ctx.isIdle()) {
				throw new Error("Wait for the current response to finish before undoing.");
			}
			// 固定 summarize:false：撤销不能后台静默触发 LLM 摘要调用。
			const result = await ctx.navigateTree(entryId, { summarize: false });
			if (result?.cancelled) return;
			// 持久化 leaf 指针：pi 的 branch() 只改内存 leafId，重开 JSONL 时 _buildIndex 取「文件最后一个
			// 非 session 条目」当 leaf——不写标记重启就会回弹到旧末尾。官方 pi.appendEntry 追加 custom
			// 条目（parentId = 当前新 leaf）落在文件末尾，既不进入 LLM 上下文也不产生界面卡片，重启不回弹。
			pi.appendEntry(TREE_REWIND_MARKER_CUSTOM_TYPE, { targetUserId: entryId });
		},
	});
}
