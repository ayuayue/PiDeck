import { useAtomValue, useStore } from "jotai";
import { useEffect } from "react";
import { acpEnabledAtom, localAcpToolsAtom, savedAcpToolsAtom } from "../atoms/acp-atoms";
import { desktopApi } from "../desktopApi";

export function useAcpToolDiscovery() {
	const store = useStore();
	const enabled = useAtomValue(acpEnabledAtom);
	useEffect(() => {
		let cancelled = false;
		void desktopApi.settings
			.get()
			.then((settings) => {
				if (cancelled) return;
				store.set(savedAcpToolsAtom, settings.acpTools ?? []);
				store.set(acpEnabledAtom, settings.acpEnabled === true);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [store]);

	useEffect(() => {
		if (!enabled) {
			store.set(localAcpToolsAtom, []);
			return;
		}
		let cancelled = false;
		let lastScan = 0;
		const refresh = () => {
			lastScan = Date.now();
			void desktopApi.acp
				.discoverTools()
				.then((tools) => {
					if (!cancelled) store.set(localAcpToolsAtom, tools);
				})
				.catch(() => undefined);
		};
		const onFocus = () => {
			if (Date.now() - lastScan >= 15_000) refresh();
		};
		refresh();
		window.addEventListener("focus", onFocus);
		const unsubscribe = desktopApi.acp.onLifecycleEvent((event) => {
			if (event.phase === "done" && event.ok) refresh();
		});
		return () => {
			cancelled = true;
			window.removeEventListener("focus", onFocus);
			unsubscribe();
		};
	}, [enabled, store]);
}
