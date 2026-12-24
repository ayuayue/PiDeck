import type { ReactNode } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { computerScopeAtom } from "../../atoms/computer-scope-atom";
import { isRemoteComputerScope, remoteComputerIdFromScope } from "./computerScope";
import { ComputerSwitcher } from "./ComputerSwitcher";
import { RemoteComputerTree } from "./RemoteComputerTree";
import { remoteSessionViewAtom } from "./remoteSessionView";
import { REMOTE_COMPUTER_UI_ENABLED } from "../../utils/remoteComputerFeature";

/** 侧栏的远程电脑范围。远程分支放这里，避免 SidebarContent 继续涨行。 */
export function ComputerScopeSlot(props: { mode: "switcher" } | { mode: "tree"; local: ReactNode }) {
	const scope = useAtomValue(computerScopeAtom);
	const setRemoteSessionView = useSetAtom(remoteSessionViewAtom);
	if (!REMOTE_COMPUTER_UI_ENABLED) return props.mode === "switcher" ? null : props.local;
	if (props.mode === "switcher") return <ComputerSwitcher />;
	const computerId = remoteComputerIdFromScope(scope);
	if (!isRemoteComputerScope(scope) || !computerId) return props.local;
	return (
		<RemoteComputerTree
			scope={scope}
			onOpenSession={(projectId, sessionId) => {
				setRemoteSessionView({ computerId, projectId, sessionId });
			}}
		/>
	);
}
