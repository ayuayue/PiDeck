import { useMemo } from "react";
import { desktopApi } from "../desktopApi";
import { t } from "../i18n";
import { writeClipboard } from "../utils/clipboard";
import { createFileActionHandlers, type FileActionContext } from "../utils/chatFileActions";
import { showNotice } from "../utils/notice";
import { useExternalPathOpenGate } from "./useExternalPathOpenGate";

/** 宿主注入的外部编辑器选择器入口（App 级唯一挂载点）；文件动作固定以单文件目标调用。 */
export type OpenExternalEditorChooser = (targetPath: string, anchor?: { x: number; y: number }, targetKind?: "project" | "file") => void;

/**
 * 会话 / 工作区文件「打开与定位」动作的 React 装配层：
 * 把真实 Electron IPC、项目外安全门、剪贴板与提示接到纯动作模块上。
 *
 * 文件卡片与文件预览共用这一份实现；外部编辑器选择器由宿主注入（App 级
 * ExternalEditorOverlay 唯一挂载点），不在这里复制弹层。
 */
export function useChatFileActions(options: { context: FileActionContext; openExternalEditorChooser?: OpenExternalEditorChooser }) {
	const { context, openExternalEditorChooser } = options;
	// 卡片与预览都是单文件入口：统一把 targetKind 固定为 "file"，避免各调用点重复包装或漏传。
	const openExternalEditor = useMemo(() => (openExternalEditorChooser ? (path: string, anchor?: { x: number; y: number }) => openExternalEditorChooser(path, anchor, "file") : undefined), [openExternalEditorChooser]);
	const { requestExternalPathOpen, dialog: externalPathOpenDialog } = useExternalPathOpenGate();
	const handlers = useMemo(
		() =>
			createFileActionHandlers({
				context,
				openExternalEditor,
				stat: (path, scope) => desktopApi.files.stat(path, scope),
				open: (path, scope) => desktopApi.files.open(path, scope),
				showInFolder: (path, scope) => desktopApi.files.showInFolder(path, scope),
				requestExternalPathOpen: (request) => requestExternalPathOpen(request),
				copyText: (text) => writeClipboard(text),
				notify: (message, kind) => {
					showNotice(message, undefined, kind);
				},
				t,
			}),
		[context, openExternalEditor, requestExternalPathOpen],
	);
	return useMemo(() => ({ ...handlers, externalPathOpenDialog }), [handlers, externalPathOpenDialog]);
}
