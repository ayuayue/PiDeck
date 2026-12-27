import { useState } from "react";
import { X } from "lucide-react";
import { SESSION_GROUP_NAME_MAX_CHARS, type SessionGroupScope } from "../../../../shared/types";
import { t } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { Button } from "../ui-shadcn/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui-shadcn/dialog";
import { Input } from "../ui-shadcn/input";
import { Label } from "../ui-shadcn/label";
import { createSessionGroup } from "./sessionGroupClient";

/** 侧栏「分组」标题旁的新建分组弹窗：只填名称，色标自动取下一个。 */
export function SessionGroupCreateDialog(props: { scope: SessionGroupScope; onClose: () => void }) {
	const [name, setName] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const trimmed = name.trim();
	const canSubmit = trimmed.length > 0 && !saving;

	const submit = async () => {
		if (!canSubmit) return;
		setSaving(true);
		setError(null);
		try {
			await createSessionGroup(trimmed, props.scope);
			showNotice(t("sidebar.sessionGroupCreated", { name: trimmed }), 2500);
			props.onClose();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			setError(t("sidebar.sessionGroupCreateFailed", { error: message }));
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog
			open
			onOpenChange={(next) => {
				if (!next && !saving) props.onClose();
			}}
		>
			<DialogContent showCloseButton={false} className="gap-0 p-0 sm:max-w-[min(420px,calc(100vw-var(--space-8)))]">
				<DialogHeader className="flex-row items-start justify-between gap-3 px-5 py-4">
					<div className="flex min-w-0 flex-col gap-1 text-left">
						<DialogTitle>{t("sidebar.newSessionGroup")}</DialogTitle>
						<DialogDescription className="text-label">{t("sidebar.sessionGroupCreateDesc")}</DialogDescription>
					</div>
					<Button variant="ghost" size="icon" className="-mt-1 shrink-0" aria-label={t("common.close")} title={t("common.close")} disabled={saving} onClick={props.onClose}>
						<X size={18} strokeWidth={2.2} aria-hidden="true" />
					</Button>
				</DialogHeader>
				<div className="flex flex-col gap-2 px-5 pb-4">
					<Label htmlFor="session-group-create-name" className="text-label text-text-secondary">
						{t("sidebar.sessionGroupNameLabel")}
					</Label>
					<Input
						id="session-group-create-name"
						size="sm"
						autoFocus
						maxLength={SESSION_GROUP_NAME_MAX_CHARS}
						placeholder={t("sidebar.sessionGroupNamePlaceholder")}
						value={name}
						disabled={saving}
						onChange={(event) => {
							setName(event.target.value);
							setError(null);
						}}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								void submit();
							}
						}}
					/>
					{error ? (
						<p role="alert" className="text-caption text-destructive">
							{error}
						</p>
					) : null}
				</div>
				<DialogFooter className="border-t border-border-subtle px-5 py-3">
					<Button variant="ghost" onClick={props.onClose} disabled={saving}>
						{t("common.cancel")}
					</Button>
					<Button loading={saving} disabled={!canSubmit} onClick={() => void submit()}>
						{t("sidebar.sessionGroupCreateConfirm")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
