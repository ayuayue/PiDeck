import type { UIMessage } from "ai";
import { t } from "@/i18n";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui-shadcn/alert-dialog";
import { Button } from "@/components/ui-shadcn/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui-shadcn/dialog";
import { Input } from "@/components/ui-shadcn/input";
import { MobileArchivesDialog } from "../mobile/MobileArchivesDialog";
import type { MobileManagement } from "../mobile/mobileManagement";
import { WebAgentsDialog } from "./WebAgentsDialog";
import { WebDshToolsPanel } from "./WebDshToolsPanel";
import { WebFilePreview, type WebFilePreviewTarget } from "./WebFilePreview";
import { WebSearchDialog } from "./WebSearchDialog";
import { WebSkillsExtensionsDialog } from "./WebSkillsExtensionsDialog";
import { WebWorkspaceDrawer } from "./WebWorkspaceDrawer";
import type { useWebAgents } from "./useWebAgents";
import type { WebQueuedPrompt } from "./webQueueFlush";
import type { WebAgentProfile, WebSession, WebState } from "./webTypes";

interface WebChatDialogsProps {
	searchOpen: boolean;
	setSearchOpen: (open: boolean) => void;
	activeSessionId: string;
	activeSession: WebSession | undefined;
	messages: UIMessage[];
	onJumpToSearchHit: (messageId: string) => void;
	assetsOpen: boolean;
	setAssetsOpen: (open: boolean) => void;
	agentDirectory: ReturnType<typeof useWebAgents>;
	management?: MobileManagement;
	agentsOpen: boolean;
	setAgentsOpen: (open: boolean) => void;
	state: WebState;
	agentDefaultProjectId?: string;
	creatingProjectId: string;
	onUseAgent: (agent: WebAgentProfile, projectId: string) => Promise<void>;
	archivesOpen: boolean;
	setArchivesOpen: (open: boolean) => void;
	queuedBySession: Record<string, WebQueuedPrompt[]>;
	combinedStreaming: boolean;
	onForgetSession: (sessionId: string) => void;
	onRefreshNow: () => void;
	dshToolsOpen: boolean;
	setDshToolsOpen: (open: boolean) => void;
	workspaceOpen: boolean;
	setWorkspaceOpen: (open: boolean) => void;
	filePreview: WebFilePreviewTarget | null;
	setFilePreview: (target: WebFilePreviewTarget | null) => void;
	onOpenFilePreview: (path: string, line?: number) => void;
	renameDraft: { sessionId: string; title: string } | null;
	setRenameDraft: (draft: { sessionId: string; title: string } | null) => void;
	renameValue: string;
	setRenameValue: (value: string) => void;
	onConfirmRename: () => void;
	deleteConfirmId: string | null;
	setDeleteConfirmId: (id: string | null) => void;
	onConfirmDeleteSession: () => void;
}

/**
 * WebChatApp 弹层与抽屉汇总：搜索、资产、智能体、归档、DSH 工具、工作区、文件预览、重命名与删除确认。
 */
export function WebChatDialogs(props: WebChatDialogsProps) {
	const {
		searchOpen,
		setSearchOpen,
		activeSessionId,
		activeSession,
		messages,
		onJumpToSearchHit,
		assetsOpen,
		setAssetsOpen,
		agentDirectory,
		management,
		agentsOpen,
		setAgentsOpen,
		state,
		agentDefaultProjectId,
		creatingProjectId,
		onUseAgent,
		archivesOpen,
		setArchivesOpen,
		queuedBySession,
		combinedStreaming,
		onForgetSession,
		onRefreshNow,
		dshToolsOpen,
		setDshToolsOpen,
		workspaceOpen,
		setWorkspaceOpen,
		filePreview,
		setFilePreview,
		onOpenFilePreview,
		renameDraft,
		setRenameDraft,
		renameValue,
		setRenameValue,
		onConfirmRename,
		deleteConfirmId,
		setDeleteConfirmId,
		onConfirmDeleteSession,
	} = props;

	return (
		<>
			<WebSearchDialog open={searchOpen} onOpenChange={setSearchOpen} sessionId={activeSessionId} messages={messages} onJump={onJumpToSearchHit} />
			<WebSkillsExtensionsDialog open={assetsOpen} onOpenChange={setAssetsOpen} />
			<WebAgentsDialog {...agentDirectory} management={management} open={agentsOpen} onOpenChange={setAgentsOpen} projects={state.projects} defaultProjectId={agentDefaultProjectId} useDisabled={Boolean(creatingProjectId)} onUse={onUseAgent} />
			{management && archivesOpen && (
				<MobileArchivesDialog
					management={management}
					state={state}
					session={activeSession}
					queued={queuedBySession}
					streaming={combinedStreaming}
					onClose={() => setArchivesOpen(false)}
					onChanged={(id) => {
						if (id) onForgetSession(id);
						onRefreshNow();
					}}
				/>
			)}
			{dshToolsOpen && activeSessionId && <WebDshToolsPanel sessionId={activeSessionId} onClose={() => setDshToolsOpen(false)} />}
			{/* P3：工作区抽屉（Git 状态/diff + 文件浏览，projectId 来自活跃会话） */}
			{workspaceOpen && activeSession && <WebWorkspaceDrawer projectId={activeSession.projectId} open={workspaceOpen} onClose={() => setWorkspaceOpen(false)} onOpenFile={onOpenFilePreview} />}
			{/* 第三批：文件/diff 全屏预览（消息文件链接 + 文件变更 strip chip） */}
			{filePreview ? <WebFilePreview target={filePreview} onClose={() => setFilePreview(null)} /> : null}
			{/* P1：重命名会话对话框 */}
			<Dialog open={renameDraft != null} onOpenChange={(open) => (!open ? setRenameDraft(null) : undefined)}>
				<DialogContent className="max-w-sm">
					<DialogHeader>
						<DialogTitle>{t("web.renameTitle")}</DialogTitle>
					</DialogHeader>
					<Input value={renameValue} onChange={(event) => setRenameValue(event.target.value)} placeholder={t("web.renamePlaceholder")} onKeyDown={(event) => (event.key === "Enter" ? onConfirmRename() : undefined)} />
					<DialogFooter>
						<Button type="button" variant="ghost" size="sm" onClick={() => setRenameDraft(null)}>
							{t("common.cancel")}
						</Button>
						<Button type="button" size="sm" disabled={!renameValue.trim()} onClick={onConfirmRename}>
							{t("common.confirm")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			{/* P1：删除会话确认（不可恢复操作走 AlertDialog 双保险） */}
			<AlertDialog open={deleteConfirmId != null} onOpenChange={(open) => (!open ? setDeleteConfirmId(null) : undefined)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{t("web.deleteSessionConfirmTitle")}</AlertDialogTitle>
						<AlertDialogDescription>{t("web.deleteSessionConfirmBody")}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
						<AlertDialogAction className="bg-danger text-danger-foreground hover:bg-danger/90" onClick={onConfirmDeleteSession}>
							{t("common.delete")}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
