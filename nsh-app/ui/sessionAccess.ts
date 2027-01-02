import type { Workbench } from "./workbench";

/** 判断当前选中会话是否处于只读状态（归档/旧版 ACP/DSH/目录缺失等不可续聊场景）。 */
export function isSelectedSessionReadOnly(wb: Workbench): boolean {
  if (wb.view() !== "session") return false;
  const ses = wb.selectedSession();
  if (!ses) return false;
  const owner = wb.projects().find((item) => item.id === ses.projectId) ?? null;
  const ownerReady = !!owner && (owner.exists !== false || owner.kind === "chat");
  const canChat =
    ownerReady &&
    (((ses.backend === "pi" || ses.source === "pi") && !!ses.filePath) ||
      (ses.backend === "acp" && !!ses.acpResumable));
  return !canChat;
}
