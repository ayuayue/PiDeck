import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui-shadcn/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui-shadcn/dialog";
import { t } from "@/i18n";
import { useDismissOnBack } from "../web/useDismissOnBack";
import { displayProjectName } from "../web/webProjectLabel";
import type { WebSession, WebState } from "../web/webTypes";
import { archiveBlocked, type ArchivedSession, type MobileManagement } from "./mobileManagement";

type Props = {
	management: MobileManagement;
	state: WebState;
	session?: WebSession;
	queued: Record<string, unknown[]>;
	streaming: boolean;
	onClose: () => void;
	onChanged: (archivedId?: string) => void;
};

export function MobileArchivesDialog({ management, state, session, queued, streaming, onClose, onChanged }: Props) {
	const [rows, setRows] = useState<ArchivedSession[]>();
	const [loadFailed, setLoadFailed] = useState(false);
	const [confirmId, setConfirmId] = useState<string>();
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	const [failed, setFailed] = useState(false);
	const revision = useRef(0);
	const blocked = session && archiveBlocked(state, session.id, queued, streaming);
	useDismissOnBack(() => (confirmId ? setConfirmId(undefined) : onClose()), true, true);

	const reload = useCallback(async () => {
		const request = ++revision.current;
		setLoadFailed(false);
		setRows(undefined);
		try {
			const next = await management.archives();
			if (revision.current === request) setRows(next);
		} catch {
			if (revision.current === request) setLoadFailed(true);
		}
	}, [management]);
	useEffect(() => {
		void reload();
		return () => {
			revision.current++;
		};
	}, [reload]);

	async function change(action: "archive" | "restore", id: string) {
		if (busy || (action === "archive" && (blocked || id !== session?.id || id !== confirmId))) return;
		const request = ++revision.current;
		setBusy(true);
		setFailed(false);
		setNotice("");
		try {
			const count = await management.changeSession(action, id);
			if (request !== revision.current) return;
			setNotice(count ? t("notice.subtreeArchiveLeftover", { count }) : action === "restore" ? t("app.sessionRestored") : t("sessionManager.archived"));
			setConfirmId(undefined);
			onChanged(action === "archive" ? id : undefined);
			void reload();
		} catch {
			setFailed(true);
		} finally {
			setBusy(false);
		}
	}

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DialogContent className="flex max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom)-2rem)] w-[calc(100%-1.5rem)] flex-col gap-3 p-4" onOpenAutoFocus={(event) => event.preventDefault()}>
				<DialogHeader className="pr-8 text-left">
					<DialogTitle>{t("web.mobileArchives")}</DialogTitle>
				</DialogHeader>
				{session && (
					<div className="flex shrink-0 flex-col gap-2 border-b border-border pb-3 text-control">
						<p className="line-clamp-3 break-words font-medium">{confirmId === session.id ? t("web.mobileArchiveConfirm", { name: session.title || t("common.untitled") }) : session.title || t("common.untitled")}</p>
						{blocked && <p className="text-caption text-muted-foreground">{t("web.mobileArchiveBusy")}</p>}
						<div className="flex gap-2">
							{confirmId === session.id && (
								<Button variant="outline" size="lg" disabled={busy} onClick={() => setConfirmId(undefined)}>
									{t("common.cancel")}
								</Button>
							)}
							<Button size="lg" disabled={blocked || busy || !rows} onClick={() => (confirmId === session.id ? void change("archive", session.id) : setConfirmId(session.id))}>
								{confirmId === session.id ? t("common.confirm") : t("menu.archiveSession")}
							</Button>
						</div>
					</div>
				)}
				{failed && (
					<p role="alert" className="text-caption text-danger">
						{t("web.mobileOperationFailed")}
					</p>
				)}
				{notice && (
					<p role="status" className="text-caption">
						{notice}
					</p>
				)}
				<div className="flex items-center justify-between">
					<h3 className="text-control font-medium">{t("sessionManager.archived")}</h3>
					<Button variant="ghost" disabled={busy} onClick={() => void reload()}>
						{t(loadFailed ? "common.retry" : "common.refresh")}
					</Button>
				</div>
				<div className="min-h-0 overflow-y-auto overscroll-contain text-caption">
					{loadFailed ? (
						<p role="alert" className="text-danger">
							{t("sessionManager.archivedLoadFailed")}
						</p>
					) : !rows ? (
						t("common.loading")
					) : !rows.length ? (
						t("sessionManager.archivedEmpty")
					) : (
						rows.map((row) => {
							const project = state.projects.find((entry) => entry.id === row.projectId);
							return (
								<div key={row.archiveId} className="flex items-center gap-2 border-t border-border/60 py-2">
									<div className="min-w-0 flex-1">
										<p className="break-words text-control">{row.title || t("common.untitled")}</p>
										<p className="truncate text-muted-foreground">{[project && displayProjectName(project), row.backend, row.updatedAt && new Date(row.updatedAt).toLocaleString()].filter(Boolean).join(" · ")}</p>
									</div>
									<Button size="lg" variant="outline" disabled={busy || Boolean(confirmId && confirmId === session?.id)} onClick={() => void change("restore", row.archiveId)}>
										{t("sessionManager.restore")}
									</Button>
								</div>
							);
						})
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}
