import { useEffect, useState } from "react";
import type { SessionSearchResult } from "../../../shared/types";
import { desktopApi } from "../desktopApi";

/**
 * 跨会话正文搜索（Go session-index sidecar）：侧栏搜索词变化时 debounce 触发。
 * undefined 表示本次查询尚无响应，null 表示正文检索不可用。
 */
export function useSessionContentSearch(query: string): SessionSearchResult | null | undefined {
	const trimmed = query.trim();
	const [settled, setSettled] = useState<{ query: string; result: SessionSearchResult | null } | null>(null);

	useEffect(() => {
		setSettled(null);
		if (trimmed.length < 2) {
			// 单字符全文搜索噪音过大（中文单字/英文字母命中过半会话），不触发远端检索
			return;
		}
		let cancelled = false;
		const timer = setTimeout(() => {
			void desktopApi.sessions
				.searchContent(trimmed)
				.then((items) => {
					if (!cancelled) setSettled({ query: trimmed, result: items });
				})
				.catch(() => {
					if (!cancelled) setSettled({ query: trimmed, result: null });
				});
		}, 300);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [trimmed]);

	return settled?.query === trimmed ? settled.result : undefined;
}
