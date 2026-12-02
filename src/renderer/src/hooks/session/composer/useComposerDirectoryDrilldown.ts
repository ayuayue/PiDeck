import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { FileTreeNode } from "../../../../../shared/types";
import { detectTrigger } from "../../../components/app/appUtils/composerTrigger";
import { desktopApi } from "../../../desktopApi";
import { fileTreeNodeKey, mergeFileTreeChildren, resolveAtDrillDirectory } from "../../../utils/fileTreeLazy";

type ComposerDirectoryDrilldownOptions = {
	sessionId: string;
	effectiveProjectId: string | undefined;
	draft: string;
	cursor: number;
	files: FileTreeNode[];
	setFiles: Dispatch<SetStateAction<FileTreeNode[]>>;
	validSessionRefs: Set<string>;
};

type DirectoryRequestScope = { active: boolean; loading: Set<string> };

/** 按 @ 路径逐层加载目录，请求存活期绑定项目/会话而非每次输入。 */
export function useComposerDirectoryDrilldown({ sessionId, effectiveProjectId, draft, cursor, files, setFiles, validSessionRefs }: ComposerDirectoryDrilldownOptions) {
	const scopeRef = useRef<DirectoryRequestScope | null>(null);
	useEffect(() => {
		const scope: DirectoryRequestScope = { active: true, loading: new Set() };
		scopeRef.current = scope;
		return () => {
			// 每次进入作用域都新建对象，A→B→A 也不能复活第一轮请求。
			scope.active = false;
		};
	}, [effectiveProjectId, sessionId]);
	useEffect(() => {
		const scope = scopeRef.current;
		if (!effectiveProjectId || !scope?.active) return;
		const trigger = detectTrigger(draft, cursor, validSessionRefs);
		if (!trigger || trigger.char !== "@") return;
		const dirNode = resolveAtDrillDirectory(trigger.query, files);
		if (!dirNode || (dirNode.target && dirNode.target.projectId !== effectiveProjectId)) return;
		const directoryKey = fileTreeNodeKey(dirNode);
		if (Array.isArray(dirNode.children) || scope.loading.has(directoryKey)) return;
		if (!dirNode.target && !dirNode.path) return;
		scope.loading.add(directoryKey);
		const listTarget = dirNode.target ?? effectiveProjectId;
		const listOptions = dirNode.target ? { maxDepth: 0, skipGeneratedDirs: true } : { maxDepth: 0, directory: dirNode.path, skipGeneratedDirs: true };
		void desktopApi.files
			.list(listTarget, listOptions)
			.then((children) => {
				if (!scope.active) return;
				// React 可能延迟执行 updater，落树时也须确认请求仍属于这一轮。
				setFiles((prev) => (scope.active ? mergeFileTreeChildren(prev, directoryKey, children) : prev));
			})
			.catch(() => {
				// 目录被删/权限不足：保留已加载部分，下次输入自然重试。
			})
			.finally(() => {
				scope.loading.delete(directoryKey);
			});
	}, [cursor, draft, effectiveProjectId, files, sessionId, setFiles, validSessionRefs]);
}
