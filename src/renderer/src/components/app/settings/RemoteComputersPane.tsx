import { useCallback, useEffect, useState } from "react";
import { LoaderCircle, Trash2 } from "lucide-react";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import type { RemoteComputerRecord } from "../../../../../shared/types/remoteComputer";
import { Button } from "../../ui-shadcn/button";
import { Input } from "../../ui-shadcn/input";
import { Label } from "../../ui-shadcn/label";

export function RemoteComputersPane() {
	const [records, setRecords] = useState<RemoteComputerRecord[]>([]);
	const [invitation, setInvitation] = useState("");
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	const reload = useCallback(() => {
		void desktopApi.settings
			.remoteComputers()
			.then(setRecords)
			.catch(() => setRecords([]));
	}, []);

	useEffect(reload, [reload]);

	const pair = async () => {
		setBusy(true);
		setError("");
		try {
			await desktopApi.settings.pairRemoteComputer({ invitation: invitation.trim(), code: code.trim() });
			setInvitation("");
			setCode("");
			reload();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : t("settings.connections.computers.failed"));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex min-w-0 flex-col gap-4">
			<div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto] sm:items-end">
				<div className="grid gap-1">
					<Label htmlFor="remote-computer-url">{t("settings.connections.computers.url")}</Label>
					<Input id="remote-computer-url" value={invitation} placeholder="https://" onChange={(event) => setInvitation(event.target.value)} />
				</div>
				<div className="grid gap-1">
					<Label htmlFor="remote-computer-code">{t("settings.connections.computers.code")}</Label>
					<Input id="remote-computer-code" value={code} autoComplete="off" onChange={(event) => setCode(event.target.value)} />
				</div>
				<Button disabled={busy || !invitation.trim() || !code.trim()} onClick={() => void pair()}>
					{busy ? <LoaderCircle className="animate-pideck-spin" /> : null}
					{t("settings.connections.computers.pair")}
				</Button>
			</div>
			{error ? <p className="text-label text-destructive">{error}</p> : null}
			{records.length === 0 ? (
				<p className="text-label text-muted-foreground">{t("settings.connections.computers.empty")}</p>
			) : (
				<ul className="flex min-w-0 flex-col gap-2">
					{records.map((record) => (
						<li key={record.id} className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
							<span className="min-w-0">
								<span className="block truncate text-body text-foreground">{record.label}</span>
								<span className="block truncate text-label text-muted-foreground">{record.origin}</span>
							</span>
							<Button variant="ghost" size="icon" aria-label={t("settings.connections.computers.remove")} onClick={() => void desktopApi.settings.removeRemoteComputer(record.id).then(reload)}>
								<Trash2 />
							</Button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
