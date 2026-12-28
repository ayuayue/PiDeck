import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 图谱过滤的初始值：跟随左上角显示的当前分支（对齐 VS Code Source Control Graph 的 Auto）。
 * 只认 branches 里存在的本地分支，detached HEAD（currentBranch 为 null）或分支尚未加载时回落到「全部」；
 * `refFilter === false`（远端旧 helper，只有 HEAD 分页、无分支维度）时恒为空串。
 */
export function initialGraphRef(currentBranch: string | null, branches: string[], refFilter?: boolean): string {
	if (refFilter === false) return "";
	return currentBranch && branches.includes(currentBranch) ? currentBranch : "";
}

export type GraphRefFilterInput = {
	projectId: string;
	sourceKey?: string;
	currentBranch: string | null;
	branches: string[];
	refFilter?: boolean;
};

/**
 * 源代码管理图的分支过滤器状态：默认跟随当前分支，用户手选过（比如选了「全部」）之后
 * 不再被自动跟随覆盖，直到换项目/换数据源重新起算。
 */
export function useGraphRefFilter(input: GraphRefFilterInput): [string, (next: string) => void] {
	const [ref, setRefState] = useState(() => initialGraphRef(input.currentBranch, input.branches, input.refFilter));
	/** 用户是否在本仓手动选过分支过滤器；选过之后不再自动跟随当前分支。 */
	const userPickedRef = useRef(false);
	// 依赖用分支集合的稳定键而不是数组引用：调用方可能每次都传新数组，
	// 那样每次轮询都会把用户手选的「全部」抹回当前分支。
	const branchesKey = input.branches.join("\n");

	useEffect(() => {
		// 换项目/换数据源后重新起算：上一个仓库的手选不该跨仓库生效。
		userPickedRef.current = false;
	}, [input.projectId, input.sourceKey]);

	useEffect(() => {
		// 用户手选过分支就不再自动跟随；只有未动过过滤器时（含分支信息晚到）才对齐当前分支。
		if (userPickedRef.current) return;
		setRefState(initialGraphRef(input.currentBranch, input.branches, input.refFilter));
		// eslint-disable-next-line react-hooks/exhaustive-deps -- branchesKey 就是 branches 的稳定投影
	}, [input.projectId, input.sourceKey, input.currentBranch, branchesKey, input.refFilter]);

	const selectRef = useCallback((next: string) => {
		userPickedRef.current = true;
		setRefState(next);
	}, []);

	return [ref, selectRef];
}
