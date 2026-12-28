import type { MouseEvent } from "react";
import type { SessionRecord } from "../../../../shared/types";
import { getBoundSidebarRuntimeAgent, type SidebarCatalog, type SidebarController } from "../../hooks/useSidebarController";

/** 按 id 找会话记录所在的 catalog 桶：优先查调用方给的 projectId 桶，未命中再跨桶兜底（跨项目子项/分组行可能传外层容器 projectId）。 */
function findSessionBucket(catalog: SidebarCatalog, projectId: string, sessionId: string): { bucketProjectId: string; record: SessionRecord } | undefined {
	const local = catalog.sessionsByProject[projectId]?.find((session) => session.id === sessionId);
	if (local) return { bucketProjectId: projectId, record: local };
	for (const [bucketProjectId, sessions] of Object.entries(catalog.sessionsByProject)) {
		const found = sessions?.find((session) => session.id === sessionId);
		if (found) return { bucketProjectId, record: found };
	}
	return undefined;
}

/**
 * 是否显示行内一键删除按钮（垃圾桶）：仅「未绑定 live runtime 的草稿」。
 *
 * 带 live runtime 的草稿在项目树里按 Agent 行展示（只有「⋯」走菜单），若给它无确认的一键删除，
 * 主进程 deleteRecord 会先停进程再删（releaseRuntimeForDelete），误点代价高且两处交互不一致。
 */
export function shouldShowInlineDraftDelete(session: Pick<SessionRecord, "id" | "status">, catalog: SidebarCatalog): boolean {
	return session.status === "draft" && !getBoundSidebarRuntimeAgent(catalog, session.id);
}

/**
 * 会话行右键/「⋯」菜单：有 live 运行时绑定走 Agent 菜单（含运行控制与删除），
 * 无 live 运行时的草稿走草稿菜单（含「删除」走 deleteDraft），其余走普通会话菜单。
 *
 * 草稿必须单独分流：pi 草稿 filePath 为空时 sessionRecordToSummary 返回 undefined，
 * 若弹普通会话菜单 SidebarContent 解析不出 menuSession，右键和「⋯」会完全无反应。
 *
 * 项目树、分组树、关联子会话三处共用同一判定——各写一份会出现「同一个会话在不同位置
 * 弹出不同菜单」。菜单项本身由 SidebarContent 按 projectId + sessionId 从 catalog 的
 * sessionsByProject[projectId] 桶解析，所以 projectId 统一用查到的桶键（查不到桶时才回退传入值）。
 */
export function openSessionRowMenu(controller: SidebarController, event: Pick<MouseEvent, "clientX" | "clientY" | "preventDefault">, projectId: string, sessionId: string, pinnable = true): void {
	event.preventDefault();
	const runtime = getBoundSidebarRuntimeAgent(controller.catalog, sessionId);
	if (runtime) {
		void controller.openMenu({ kind: "agent", agentId: runtime.id, pinnable, x: event.clientX, y: event.clientY });
		return;
	}
	const found = findSessionBucket(controller.catalog, projectId, sessionId);
	const targetProjectId = found?.bucketProjectId ?? projectId;
	if (found?.record.status === "draft") {
		void controller.openMenu({ kind: "draft", projectId: targetProjectId, sessionId, x: event.clientX, y: event.clientY });
		return;
	}
	void controller.openMenu({ kind: "session", projectId: targetProjectId, sessionId, pinnable, x: event.clientX, y: event.clientY });
}
