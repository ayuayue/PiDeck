import { useMemo } from "react";

type RefCallbackRef<T> = React.MutableRefObject<T | null> & React.RefCallback<T>;

export function useRefCallback<T extends HTMLElement>(callback: (ref: T | null) => void, deps: React.DependencyList): RefCallbackRef<T> {
	// biome-ignore lint/correctness/useExhaustiveDependencies: ref identity must be stable
	return useMemo(() => {
		const result: RefCallbackRef<T> = Object.assign(
			(ref: T | null) => {
				result.current = ref;
				callback(ref);
			},
			{ current: null },
		);
		return result;
	}, deps);
}
