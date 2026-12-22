import { Copy } from "lucide-react";
import type { MobileInvite } from "../../../../../shared/types/mobilePairing";
import { t } from "../../../i18n";
import { writeClipboard } from "../../../utils/clipboard";
import { showNotice } from "../../../utils/notice";
import { Button } from "../../ui-shadcn/button";

type Props = {
	address: string;
	invite?: MobileInvite;
	now: number;
	disabled: boolean;
	onAction: (input: { action: "invite" | "cancel" }) => void;
};

function PairingValue({ label, value, disabled }: { label: string; value: string; disabled: boolean }) {
	const copy = async () => {
		const copied = await writeClipboard(value);
		showNotice(t(copied ? "common.copied" : "feedback.copyFailed"));
	};
	return (
		<div className="grid min-w-0 gap-1">
			<dt className="text-label font-medium">{label}</dt>
			<dd className="flex min-w-0 items-center gap-2">
				<code dir="ltr" className="min-w-0 flex-1 select-all rounded-md bg-muted px-3 py-2 text-label break-all">
					{value}
				</code>
				<Button size="sm" variant="outline" disabled={disabled} aria-label={`${t("common.copy")} ${label}`} onClick={() => void copy()}>
					<Copy />
					{t("common.copy")}
				</Button>
			</dd>
		</div>
	);
}

export function ComputerPairingDetails({ address, invite, now, disabled, onAction }: Props) {
	return (
		<div className="grid min-w-0 grid-cols-1 gap-2">
			<dl className="grid min-w-0 grid-cols-1 gap-3">
				<PairingValue label={t("settings.connections.computers.address")} value={address} disabled={disabled} />
				{invite && <PairingValue label={t("settings.connections.computers.once")} value={invite.code} disabled={disabled} />}
			</dl>
			{invite ? (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<p className="text-caption tabular-nums text-text-secondary">{t("settings.connections.computers.expires", { seconds: String(Math.ceil((invite.expiresAt - now) / 1000)) })}</p>
					<Button size="sm" variant="ghost" disabled={disabled} onClick={() => onAction({ action: "cancel" })}>
						{t("settings.connections.computers.cancel")}
					</Button>
				</div>
			) : (
				<Button size="sm" className="justify-self-start" disabled={disabled} onClick={() => onAction({ action: "invite" })}>
					{t("settings.connections.computers.create")}
				</Button>
			)}
		</div>
	);
}
