import { createContext, useCallback, useContext, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { atom, useAtomValue, useSetAtom } from "jotai";
import { selectAtom } from "jotai/utils";
import { readingStateBySessionAtomFamily, type ReadingState } from "../../../atoms/session-timeline-atoms";

export const ReadingSession = createContext<string | undefined>(undefined);
export type ReadingScopePath = readonly string[];
export const ReadingScope = createContext<ReadingScopePath | undefined>(undefined);
const scopePrefix = (scope: ReadingScopePath) => "scope:" + scope.map(encodeURIComponent).join(":") + ":";

export function nestedReadingScope(parent: ReadingScopePath | undefined, namespace: string, id: string): ReadingScopePath {
	return [...(parent ?? []), namespace, id];
}

export function clearReadingScope<T>(map: Record<string, T>, scope: ReadingScopePath): Record<string, T> {
	const prefix = scopePrefix(scope);
	const keys = Object.keys(map).filter((key) => key.startsWith(prefix));
	if (keys.length === 0) return map;
	const next = { ...map };
	for (const key of keys) delete next[key];
	return next;
}

export function useResetReadingScope(scope: ReadingScopePath): () => void {
	const sessionId = useContext(ReadingSession);
	const update = useSetAtom(readingStateBySessionAtomFamily(sessionId ?? ""));
	return useCallback(() => {
		if (sessionId) update((map) => clearReadingScope(map, scope));
	}, [sessionId, scope, update]);
}
const noMemory = atom(undefined);

// 仅记录实际交互过的条目。卸载释放正文和 DOM，关会话时释放阅读状态。
export function useReadingState<K extends keyof ReadingState>(field: K, id?: string, scopeOverride?: ReadingScopePath): [ReadingState[K], Dispatch<SetStateAction<ReadingState[K]>>] {
	const sessionId = useContext(ReadingSession);
	const parentScope = useContext(ReadingScope);
	const scope = scopeOverride ?? parentScope;
	const key = id && sessionId ? (scope ? scopePrefix(scope) : "") + field + ":" + id : undefined;
	const store = readingStateBySessionAtomFamily(sessionId ?? "");
	const selected = useMemo(() => (key ? selectAtom(store, (map) => map[key]?.[field]) : noMemory), [store, key, field]);
	const stored = useAtomValue(selected);
	const update = useSetAtom(store);
	const [local, setLocal] = useState<ReadingState[K]>();
	const set = useCallback<Dispatch<SetStateAction<ReadingState[K]>>>(
		(value) => {
			if (!key) return setLocal(value);
			update((map) => {
				const before = map[key]?.[field];
				const next = typeof value === "function" ? value(before) : value;
				if (before === next) return map;
				if (next !== undefined) return { ...map, [key]: { [field]: next } };
				const copy = { ...map };
				delete copy[key];
				return copy;
			});
		},
		[update, key, field],
	);
	return [key ? stored : local, set];
}
