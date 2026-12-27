import type { Project } from "../../../../shared/types";

type ImportSource = "codex" | "claude" | "qoder" | "opencode" | "zcode" | "workbuddy" | "codebuddy" | "cursor" | "kimi" | "kimiwork" | "minimax" | "doubaowork";

type ProjectMenuHost = {
	projects: {
		importSessions: (project: Project, source: ImportSource) => void;
		importDirectorySessions: (project: Project) => void;
		importOmpSessions: (project: Project) => void;
		manageResources: (project: Project) => void;
		reveal: (project: Project) => Promise<void> | void;
		openWithEditor: (project: Project) => void;
	};
	sessions: {
		createDraft: (projectId: string) => Promise<unknown> | void;
		createAnonymous: (projectId: string) => Promise<void> | void;
	};
	closeMenu: () => void;
};

/** 项目右键的导入回调。点完就关菜单，避免每个来源在 JSX 里各写一遍。 */
export function projectImportHandlers(project: Project, host: ProjectMenuHost) {
	const run = (action: () => void) => () => {
		action();
		host.closeMenu();
	};
	const importSource = (source: ImportSource) => run(() => host.projects.importSessions(project, source));
	return {
		onImportCodexSessions: importSource("codex"),
		onImportClaudeSessions: importSource("claude"),
		onImportQoderSessions: importSource("qoder"),
		onImportOpenCodeSessions: importSource("opencode"),
		onImportZCodeSessions: importSource("zcode"),
		onImportWorkBuddySessions: importSource("workbuddy"),
		onImportCodeBuddySessions: importSource("codebuddy"),
		onImportCursorSessions: importSource("cursor"),
		onImportKimiSessions: importSource("kimi"),
		onImportKimiWorkSessions: importSource("kimiwork"),
		onImportMinimaxSessions: importSource("minimax"),
		onImportDoubaoWorkSessions: importSource("doubaowork"),
		onImportDirectorySessions: run(() => host.projects.importDirectorySessions(project)),
		onImportOmpSessions: run(() => host.projects.importOmpSessions(project)),
	};
}
