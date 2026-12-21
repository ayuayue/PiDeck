import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui-shadcn/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui-shadcn/dialog";
import { Input } from "@/components/ui-shadcn/input";
import { VirtualStack, type VirtualStackProps, VIRTUAL_STACK_MIN_ROWS } from "@/components/ui-shadcn/virtual-stack";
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
	const [search, setSearch] = useState("");
	const scrollRef = useRef<HTMLDivElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const refreshRef = useRef<HTMLButtonElement>(null);
	const virtualizerRef: VirtualStackProps<ArchivedSession>["virtualizerRef"] = useRef(null);
	const pendingFocus = useRef<number | null>(null);
	const filtered = useMemo(() => {
		const keyword = search.trim().toLowerCase();
		return keyword ? rows?.filter((row) => (row.title || t("common.untitled")).toLowerCase().includes(keyword)) : rows;
	}, [rows, search]);
	const [loadFailed, setLoadFailed] = useState(false);
	const [confirmId, setConfirmId] = useState<string>();
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	const [failed, setFailed] = useState(false);
	const revision = useRef(0);
	const blocked = session && archiveBlocked(state, session.id, queued, streaming);
	useDismissOnBack(() => (confirmId ? setConfirmId(undefined) : onClose()), true, true);

	useLayoutEffect(() => {
		if (pendingFocus.current === null || (!filtered && !loadFailed)) return;
		if (!filtered?.length) {
			pendingFocus.current = null;
			refreshRef.current?.focus();
			return;
		}
		const index = Math.min(pendingFocus.current, filtered.length - 1);
		if (filtered.length > VIRTUAL_STACK_MIN_ROWS) virtualizerRef.current?.scrollToIndex(index, { align: "center" });
		const frame = requestAnimationFrame(() => {
			const button = scrollRef.current?.querySelector<HTMLButtonElement>(`[aria-posinset="${index + 1}"] button`);
			button?.scrollIntoView({ block: "nearest" });
			button?.focus({ preventScroll: true });
			pendingFocus.current = null;
		});
		return () => cancelAnimationFrame(frame);
	}, [filtered, loadFailed]);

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

	async function change(action: "archive" | "restore", id: string, restoreIndex?: number) {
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
			if (restoreIndex !== undefined && search === searchRef.current?.value && document.activeElement !== searchRef.current) pendingFocus.current = restoreIndex;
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
			{/* scroll-ok: nested 外层只容纳固定标题、当前会话与筛选；无限归档列表在下面独立接入 VirtualStack。 */}
			<DialogContent data-archive-sheet className="flex max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom)-var(--space-8))] w-[calc(100%-var(--space-6))] flex-col gap-3 overflow-y-auto p-5" onOpenAutoFocus={(event) => event.preventDefault()}>
				<DialogHeader className="shrink-0 px-8 text-center">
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
				{notice && notice !== t("sessionManager.archived") && (
					<p role="status" className="text-caption">
						{notice}
					</p>
				)}
				<div className="flex items-center justify-between">
					<h3 className="text-control font-medium">{t("sessionManager.archived")}</h3>
					<Button ref={refreshRef} variant="ghost" disabled={busy} onClick={() => void reload()}>
						{t(loadFailed ? "common.retry" : "common.refresh")}
					</Button>
				</div>
				<Input
					ref={searchRef}
					type="search"
					className="h-11 shrink-0 text-base"
					aria-label={t("app.searchSessions")}
					placeholder={t("app.searchSessions")}
					value={search}
					onChange={(event) => {
						pendingFocus.current = null;
						scrollRef.current?.scrollTo(0, 0);
						setSearch(event.target.value);
					}}
				/>
				<div ref={scrollRef} role={filtered?.length ? "list" : undefined} aria-label={t("sessionManager.archived")} className="min-h-20 overflow-y-auto overscroll-contain text-caption">
					{loadFailed ? (
						<p role="alert" className="text-danger">
							{t("sessionManager.archivedLoadFailed")}
						</p>
					) : !filtered ? (
						t("common.loading")
					) : !filtered.length ? (
						t(rows?.length ? "app.searchNoResults" : "sessionManager.archivedEmpty")
					) : (
						<VirtualStack
							items={filtered}
							getKey={(row) => row.archiveId}
							scrollRef={scrollRef}
							virtualizerRef={virtualizerRef}
							estimateHeight={88}
							renderItem={(row, index) => {
								const project = state.projects.find((entry) => entry.id === row.projectId);
								return (
									<div role="listitem" aria-posinset={index + 1} aria-setsize={filtered.length} className="flex items-center gap-2 border-t border-border/60 py-2">
										<div className="min-w-0 flex-1">
											<p className="line-clamp-2 break-words text-control leading-6">{row.title || t("common.untitled")}</p>
											<p className="truncate text-muted-foreground">{[project && displayProjectName(project), row.backend, row.updatedAt && new Date(row.updatedAt).toLocaleString()].filter(Boolean).join(" · ")}</p>
										</div>
										<Button size="lg" variant="outline" disabled={busy || Boolean(confirmId && confirmId === session?.id)} onClick={() => void change("restore", row.archiveId, index)}>
											{t("sessionManager.restore")}
										</Button>
									</div>
								);
							}}
						/>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}
