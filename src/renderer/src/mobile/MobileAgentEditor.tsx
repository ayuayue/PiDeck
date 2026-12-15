import { useState } from "react";
import { Button } from "@/components/ui-shadcn/button";
import { DialogHeader, DialogTitle } from "@/components/ui-shadcn/dialog";
import { Input } from "@/components/ui-shadcn/input";
import { Textarea } from "@/components/ui-shadcn/textarea";
import { t } from "@/i18n";
import { AGENT_PROFILE_DESCRIPTION_MAX_CHARS, AGENT_PROFILE_NAME_MAX_CHARS, AGENT_PROFILE_SYSTEM_PROMPT_MAX_CHARS } from "../../../shared/types/agentProfile";
import type { WebAgentProfile } from "../web/webTypes";
import type { MobileManagement } from "./mobileManagement";

export type AgentAction = { kind: "create"; agent?: undefined } | { kind: "edit" | "delete"; agent: WebAgentProfile };

export function MobileAgentEditor({ action, management, onCancel, onSaved }: { action: AgentAction; management: MobileManagement; onCancel: () => void; onSaved: (agent: WebAgentProfile | null) => void }) {
	const { agent, kind } = action;
	const [name, setName] = useState(agent?.name ?? "");
	const [description, setDescription] = useState(agent?.description ?? "");
	const [prompt, setPrompt] = useState(agent?.systemPrompt ?? "");
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const deleting = kind === "delete";
	const disabled = busy || (!deleting && (!name.trim() || !prompt.trim()));

	async function submit() {
		if (disabled) return;
		setBusy(true);
		setFailed(false);
		try {
			if (kind === "delete") {
				await management.deleteAgent(agent);
				onSaved(null);
			} else {
				onSaved(await management.saveAgent({ name: name.trim(), description: description.trim(), systemPrompt: prompt.trim() }, agent?.id));
			}
		} catch {
			setFailed(true);
			setBusy(false);
		}
	}

	return (
		<form
			data-mobile-editor
			className="flex min-h-0 flex-1 flex-col"
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<DialogHeader className="shrink-0 border-b border-border px-4 py-3 text-left">
				<DialogTitle>{deleting ? t("agentMarket.deleteConfirmTitle") : kind === "create" ? t("agentMarket.create") : t("agentMarket.edit")}</DialogTitle>
			</DialogHeader>
			{/* scroll-ok: bounded 编辑表单固定为名称、描述和系统提示词三个字段，删除时仅显示确认文案。 */}
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4 text-control [&>label]:shrink-0">
				{deleting ? (
					<p className="break-words">{t("agentMarket.deleteConfirmBody", { name })}</p>
				) : (
					<>
						<label>
							{t("agentMarket.fieldName")}
							<Input className="mt-1 h-11 text-base" required disabled={busy} value={name} maxLength={AGENT_PROFILE_NAME_MAX_CHARS} onChange={(event) => setName(event.target.value)} />
						</label>
						<label>
							{t("agentMarket.fieldDescription")}
							<Input className="mt-1 h-11 text-base" disabled={busy} value={description} maxLength={AGENT_PROFILE_DESCRIPTION_MAX_CHARS} onChange={(event) => setDescription(event.target.value)} />
						</label>
						<label>
							{t("agentMarket.fieldSystemPrompt")}
							<Textarea className="mt-1 min-h-36 text-base" required disabled={busy} value={prompt} maxLength={AGENT_PROFILE_SYSTEM_PROMPT_MAX_CHARS} onChange={(event) => setPrompt(event.target.value)} />
						</label>
					</>
				)}
			</div>
			{failed && (
				<p className="px-4 py-2 text-caption text-danger" role="alert">
					{t("web.mobileOperationFailed")}
				</p>
			)}
			<div className="flex shrink-0 justify-end gap-3 border-t border-border p-3 [&>button]:flex-1">
				<Button type="button" size="lg" variant="outline" disabled={busy} onClick={onCancel}>
					{t("common.cancel")}
				</Button>
				<Button type="submit" size="lg" variant={deleting ? "destructive" : "default"} disabled={disabled} loading={busy}>
					{deleting ? t("common.deleteConfirm") : failed ? t("common.retry") : t("common.save")}
				</Button>
			</div>
		</form>
	);
}
