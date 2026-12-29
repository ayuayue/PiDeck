import { useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { Sparkles } from "lucide-react";
import { proposeSkillSedimentFromMemoryAtom, skillSedimentStatusAtom } from "../../atoms/skill-sediment-atoms";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { ConfirmDialog } from "../ui-shadcn/ConfirmDialog";

export function SkillSedimentMemoryAction() {
	const status = useAtomValue(skillSedimentStatusAtom),
		propose = useSetAtom(proposeSkillSedimentFromMemoryAtom);
	const [confirm, setConfirm] = useState(false);
	return (
		<>
			<Button type="button" variant="outline" size="sm" disabled={status.running} onClick={() => setConfirm(true)}>
				<Sparkles className="size-3" aria-hidden="true" />
				{t("skillSediment.action.clusterMemory")}
			</Button>
			{confirm ? (
				<ConfirmDialog
					title={t("skillSediment.memory.title")}
					message={t("skillSediment.memoryScope")}
					confirmLabel={t("skillSediment.action.generatePreview")}
					onCancel={() => setConfirm(false)}
					onConfirm={() => {
						setConfirm(false);
						void propose(undefined);
					}}
				/>
			) : null}
		</>
	);
}
