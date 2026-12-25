import { useCallback } from "react";
import type { ProjectFileAccessScope, ProjectFileTarget, WorkspaceContentOpenMode } from "../../../../shared/types";
import { useChatFileActions } from "../../hooks/useChatFileActions";
import type { FileActionTarget, FileOpenLocateAction } from "../../utils/chatFileActions";
import { FileDiffViewer } from "../app/FileDiffViewer";
import { FileOpenLocateMenu } from "../app/FileOpenLocateMenu";
import { useFileLinkContext } from "../session/FileLinkBase";

type EditorTabLike = {
	id: string;
	filePath: string;
	fileTarget?: ProjectFileTarget;
	mode: "view" | "diff";
	originalContent: string;
	modifiedContent?: string;
	allowSave: boolean;
	label?: string;
	preserveDrawer?: boolean;
	/** 工具/消息文件入口的项目读取授权，随 tab 固化。 */
	fileAccessScope?: ProjectFileAccessScope;
	/** 打开文件后滚动定位的目标行（来自 `path:line` 链接）。 */
	initialLine?: number;
};

type GitDiffLike = {
	target: ProjectFileTarget;
	filePath: string;
	originalContent: string;
	modifiedContent: string;
	label: string;
};

export type WorkbenchContentProps = {
	theme: "dark" | "light";
	maxFileSizeMB: number;
	/** Git Diff 优先；无 Diff 时渲染编辑器 tab */
	gitDiff: GitDiffLike | null;
	gitDiffDisplayMode: WorkspaceContentOpenMode;
	onToggleGitDiffMode: () => void;
	onCloseGitDiff: () => void;
	editorTabs: readonly EditorTabLike[];
	activeTab: EditorTabLike | null;
	onDirty: (id: string) => void;
	/** dirty 翻转上报（Wave 5 关闭保护）：宿主据此维护 dirtyTabIds 集合。 */
	onDirtyChange: (id: string, dirty: boolean) => void;
	editorMode: WorkspaceContentOpenMode;
	onToggleEditorMode?: () => void;
	onCloseEditor: (tabId: string) => void;
	onOpenInBrowser?: (url: string) => void;
	/** 外部编辑器选择气泡（App 级唯一挂载点）：文件预览的「打开方式」用它按文件打开。 */
	onOpenExternalEditorChooser?: (targetPath: string, anchor?: { x: number; y: number }, targetKind?: "project" | "file") => void;
	/** 只读 tab（项目外文件）确认后解锁编辑：宿主把该 tab 的 allowSave 翻成 true。 */
	onAllowSaveTab?: (tabId: string) => void;
	readContent: (path: string | ProjectFileTarget, maxBytes?: number, scope?: ProjectFileAccessScope) => Promise<string>;
	readOriginalContent: (target?: ProjectFileTarget) => Promise<string>;
	saveContent: (path: string | ProjectFileTarget, content: string, scope?: ProjectFileAccessScope) => Promise<void>;
};

/**
 * 中间栏阅读面：Git Diff / 文件编辑共用 FileDiffViewer。
 *
 * 文件标签分别由标签模式顶栏与简洁模式右侧承载。已打开文件保持实例，切换仅隐藏，保留撤销历史。
 * 非当前文件关闭全局保存快捷键；关闭标签时才释放实例。
 * 不用 React.lazy：Vite/Electron 下动态 import 偶发
 * 「Failed to fetch dynamically imported module」，且 lazy 会缓存 rejected
 * promise，边界「重试」也无法恢复。打开文件是主路径，静态引入更稳。
 */
export function WorkbenchContent(props: WorkbenchContentProps) {
	const fileLinkContext = useFileLinkContext();
	const fileActions = useChatFileActions({ context: fileLinkContext, openExternalEditorChooser: props.onOpenExternalEditorChooser });
	const handleFileAction = useCallback(
		(action: FileOpenLocateAction, target: FileActionTarget, anchor?: { x: number; y: number }) => {
			if (action === "reveal") fileActions.revealTarget(target);
			else if (action === "open-with-editor") fileActions.openTargetWithEditor(target, anchor);
			else fileActions.copyTargetPath(target);
		},
		[fileActions],
	);
	const renderFileActionMenu = useCallback((target: FileActionTarget) => <FileOpenLocateMenu target={target} canOpenWithEditor={Boolean(props.onOpenExternalEditorChooser)} onAction={handleFileAction} />, [handleFileAction, props.onOpenExternalEditorChooser]);
	return (
		<>
			{props.editorTabs.map((tab) => (
				<div key={tab.id} className={props.activeTab?.id === tab.id && !props.gitDiff ? "flex h-full min-h-0 flex-col animate-pideck-drawer-switch" : "hidden"}>
					<FileDiffViewer
						active={props.activeTab?.id === tab.id && !props.gitDiff}
						onDirty={() => props.onDirty(tab.id)}
						onDirtyChange={(dirty) => props.onDirtyChange(tab.id, dirty)}
						displayMode={props.editorMode}
						filePath={tab.filePath}
						fileTarget={tab.fileTarget}
						activeTabId={tab.id}
						fileAccessScope={tab.fileAccessScope}
						mode={tab.mode}
						onToggleMode={props.onToggleEditorMode}
						originalContent={tab.mode === "diff" ? tab.originalContent : undefined}
						initialLine={tab.initialLine}
						modifiedContent={tab.modifiedContent}
						onClose={() => props.onCloseEditor(tab.id)}
						onOpenInBrowser={props.onOpenInBrowser}
						renderFileActionMenu={renderFileActionMenu}
						readContent={props.readContent}
						readOriginalContent={props.readOriginalContent}
						saveContent={tab.allowSave ? props.saveContent : undefined}
						onRequestEditable={tab.allowSave || !props.onAllowSaveTab ? undefined : () => props.onAllowSaveTab?.(tab.id)}
						theme={props.theme}
						maxFileSizeMB={props.maxFileSizeMB}
						chromeTabsExternal
					/>
				</div>
			))}
			{props.gitDiff && (
				<div key={`git-diff-host:${props.gitDiff.filePath}`} className="flex h-full min-h-0 flex-col animate-pideck-drawer-switch">
					<FileDiffViewer
						key="git-diff"
						displayMode={props.gitDiffDisplayMode}
						fileTarget={props.gitDiff.target}
						filePath={props.gitDiff.filePath}
						mode="diff"
						onToggleMode={props.onToggleGitDiffMode}
						originalContent={props.gitDiff.originalContent}
						modifiedContent={props.gitDiff.modifiedContent}
						onClose={props.onCloseGitDiff}
						renderFileActionMenu={renderFileActionMenu}
						readContent={props.readContent}
						theme={props.theme}
						maxFileSizeMB={props.maxFileSizeMB}
						chromeTabsExternal
					/>
				</div>
			)}
			{fileActions.externalPathOpenDialog}
		</>
	);
}
