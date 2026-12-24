import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom } from "jotai";
import { Check, Loader2, RefreshCw, TriangleAlert, UploadCloud, X } from "lucide-react";
import type { AcpExternalSessionSummary, AcpExternalSessionsScanResult, AcpToolConfig } from "../../../../shared/types/acp";
import { acpImportProjectAtom } from "../../atoms/acp-atoms";
import { desktopApi } from "../../desktopApi";
import { useImportSessionFilter } from "../../hooks/useImportSessionFilter";
import { useLazyListWindow } from "../../hooks/useLazyListWindow";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import type { NoticeKind } from "../../utils/notice";
import { buildImportSearchHaystack, formatImportSearchTime } from "../../utils/importSessionList";
import { AcpToolLogo } from "../session/SessionSourceBadge";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Checkbox } from "../ui-shadcn/checkbox";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle } from "../ui-shadcn/dialog";
import { Label } from "../ui-shadcn/label";
import { ImportListNoMatch, ImportListSearchRow, ImportListWindowFooter } from "./ImportListControls";

function sessionKey(session: Pick<AcpExternalSessionSummary, "namespace" | "sessionId">): string {
	return `${session.namespace}\0${session.sessionId}`;
}

function relativeSubdir(projectPath: string, cwd: string): string | undefined {
	const norm = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
	const base = norm(projectPath);
	const target = norm(cwd);
	if (base.toLowerCase() === target.toLowerCase()) return undefined;
	if (target.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return target.slice(base.length + 1);
	return cwd;
}

function buildHaystack(session: AcpExternalSessionSummary): string {
	const ts = session.updatedAt ?? session.createdAt;
	return buildImportSearchHaystack([session.title, session.toolName, session.namespace, session.sessionId, session.cwd, ts ? formatImportSearchTime(ts) : ""]);
}

/**
 * 关掉弹窗时没有扫描结果。必须是模块级稳定引用：`?? []` 每次渲染都是新数组，
 * useLazyListWindow 按引用在渲染期 setState，存进去的 source 下一帧又对不上，打成 React #301，启动即崩。
 */
const EMPTY_ACP_SESSIONS: readonly AcpExternalSessionSummary[] = [];

export function AcpImportModal(props: { showToast: (message: string, duration?: number, kind?: NoticeKind) => void }) {
	const [project, setProject] = useAtom(acpImportProjectAtom);
	const [loading, setLoading] = useState(false);
	const [importing, setImporting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [scanResult, setScanResult] = useState<AcpExternalSessionsScanResult | null>(null);
	const [tools, setTools] = useState<AcpToolConfig[]>([]);
	const [toolsLoadedProjectId, setToolsLoadedProjectId] = useState<string | null>(null);
	const [activeToolId, setActiveToolId] = useState<string>("");
	const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
	const requestSeqRef = useRef(0);
	const listRef = useRef<HTMLDivElement | null>(null);

	const runScan = useCallback(async (projectId: string, toolId: string) => {
		const seq = ++requestSeqRef.current;
		setLoading(true);
		setScanResult(null);
		setSelectedKeys(new Set());
		setError(null);
		try {
			const result = await desktopApi.acp.scanProjectSessions(projectId, { toolId });
			if (requestSeqRef.current !== seq) return;
			setScanResult(result);
			setSelectedKeys(new Set());
		} catch (cause) {
			if (requestSeqRef.current !== seq) return;
			setScanResult(null);
			setError(cause instanceof Error ? cause.message.replace(/^Error:\s*/, "") : String(cause));
		} finally {
			if (requestSeqRef.current === seq) setLoading(false);
		}
	}, []);

	useEffect(() => {
		if (!project) {
			requestSeqRef.current += 1;
			setScanResult(null);
			setSelectedKeys(new Set());
			setTools([]);
			setToolsLoadedProjectId(null);
			setActiveToolId("");
			setError(null);
			return;
		}
		let cancelled = false;
		requestSeqRef.current += 1;
		setScanResult(null);
		setSelectedKeys(new Set());
		setTools([]);
		setToolsLoadedProjectId(null);
		setActiveToolId("");
		setError(null);
		void desktopApi.acp
			.listTools()
			.then((configured) => {
				if (cancelled) return;
				const enabled = configured.filter((tool) => tool.enabled);
				setTools(enabled);
				setActiveToolId(enabled[0]?.id ?? "");
				setToolsLoadedProjectId(project.id);
			})
			.catch((cause: unknown) => {
				if (cancelled) return;
				setError(cause instanceof Error ? cause.message.replace(/^Error:\s*/, "") : String(cause));
				setToolsLoadedProjectId(project.id);
			});
		return () => {
			cancelled = true;
			requestSeqRef.current += 1;
		};
	}, [project?.id]);

	useEffect(() => {
		if (!project || toolsLoadedProjectId !== project.id || !tools.some((tool) => tool.id === activeToolId)) return;
		void runScan(project.id, activeToolId);
	}, [project?.id, toolsLoadedProjectId, activeToolId, tools, runScan]);

	const sessions = scanResult?.sessions ?? EMPTY_ACP_SESSIONS;
	const toolById = useMemo(() => new Map(tools.map((tool) => [tool.id, tool])), [tools]);
	const filter = useImportSessionFilter<AcpExternalSessionSummary>(sessions, buildHaystack);
	const listWindow = useLazyListWindow(filter.matched, { scrollRef: listRef });
	const selectableVisible = useMemo(() => filter.matched.filter((item) => item.status === "available"), [filter.matched]);
	const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every((item) => selectedKeys.has(sessionKey(item)));

	const toggleItem = (item: AcpExternalSessionSummary) => {
		if (item.status !== "available") return;
		const key = sessionKey(item);
		setSelectedKeys((current) => {
			const next = new Set(current);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	};

	const toggleAllVisible = () => {
		if (selectableVisible.length === 0) return;
		setSelectedKeys((current) => {
			const next = new Set(current);
			if (allVisibleSelected) {
				for (const item of selectableVisible) next.delete(sessionKey(item));
			} else {
				for (const item of selectableVisible) next.add(sessionKey(item));
			}
			return next;
		});
	};

	const handleImport = async () => {
		if (!project || importing || selectedKeys.size === 0) return;
		const chosen = sessions.filter((item) => item.status === "available" && selectedKeys.has(sessionKey(item)));
		if (chosen.length === 0) return;
		setImporting(true);
		setError(null);
		try {
			const result = await desktopApi.acp.importSessions(
				project.id,
				chosen.map(({ namespace, toolId, sessionId, cwd, title, createdAt, updatedAt }) => ({ namespace, toolId, sessionId, cwd, title, createdAt, updatedAt })),
			);
			const importedKeys = new Set(chosen.map(sessionKey));
			setScanResult((prev) =>
				prev
					? {
							...prev,
							sessions: prev.sessions.map((item) => (importedKeys.has(sessionKey(item)) ? { ...item, status: "imported" as const } : item)),
						}
					: prev,
			);
			setSelectedKeys(new Set());
			props.showToast(t("acp.importDone", { imported: result.imported }), 2500);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message.replace(/^Error:\s*/, "") : String(cause));
		} finally {
			setImporting(false);
		}
	};

	if (!project) return null;
	const scanErrors = scanResult?.errors ?? [];

	return (
		<Dialog open onOpenChange={(next) => !next && setProject(null)}>
			<DialogContent showCloseButton={false} className={cn("flex flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(800px,calc(100vw-var(--space-12)))]", "codex-import-modal")}>
				<DialogHeader className="flex-row items-center justify-between px-4 py-3">
					<DialogTitle>{t("acp.importTitle")}</DialogTitle>
					<DialogClose asChild>
						<Button variant="ghost" size="icon" aria-label={t("common.close")} title={t("common.close")}>
							<X size={18} strokeWidth={2.2} aria-hidden="true" />
						</Button>
					</DialogClose>
				</DialogHeader>
				<div className="px-4 pb-2 text-xs text-muted-foreground">
					{project.name} · {t("acp.importSubtitle")}
				</div>
				<div className="codex-import-toolbar">
					<div>
						<strong>{t("acp.importCount", { count: sessions.length })}</strong>
						<span>{project.path}</span>
					</div>
					<div className="codex-import-actions">
						<Button variant="outline" size="sm" className="h-7 px-2 text-xs shadow-none rounded-lg gap-1" onClick={() => void runScan(project.id, activeToolId)} disabled={loading || importing || !activeToolId}>
							<RefreshCw size={14} />
							{t("common.refresh")}
						</Button>
						<Button variant="outline" size="sm" className="h-7 px-2 text-xs shadow-none rounded-lg gap-1" onClick={toggleAllVisible} disabled={selectableVisible.length === 0}>
							<Check size={14} />
							{allVisibleSelected ? t("codex.selectNone") : t("common.selectAll")}
						</Button>
						<Button variant="default" size="sm" className="primary-action h-7 px-2 text-xs shadow-none rounded-lg gap-1" onClick={() => void handleImport()} disabled={importing || selectedKeys.size === 0}>
							{importing ? <Loader2 size={14} className="animate-pideck-spin" aria-hidden="true" /> : <UploadCloud size={14} />}
							{importing ? t("acp.importing") : t("acp.importSelected", { count: selectedKeys.size })}
						</Button>
					</div>
				</div>
				{tools.length > 1 && (
					<div className="flex flex-wrap items-center gap-1 border-b border-border-subtle px-4 py-2">
						{tools.map((tool) => (
							<Button key={tool.id} type="button" variant={activeToolId === tool.id ? "secondary" : "ghost"} size="sm" className="h-6 gap-1 px-2 text-xs" onClick={() => setActiveToolId(tool.id)} disabled={loading || importing}>
								<AcpToolLogo tool={tool} className="size-3 shrink-0" />
								<span>{tool.name}</span>
								{activeToolId === tool.id && <span className="text-muted-foreground">({sessions.length})</span>}
							</Button>
						))}
					</div>
				)}
				{!loading && sessions.length > 0 && <ImportListSearchRow value={filter.query} onChange={filter.setQuery} matchedCount={filter.matched.length} totalCount={filter.totalCount} />}
				{scanErrors.length > 0 && (
					<div className="flex items-start gap-2 border-b border-border-subtle bg-bg-muted px-4 py-2 text-xs text-muted-foreground">
						<TriangleAlert size={14} className="mt-1 shrink-0 text-[var(--color-warning)]" aria-hidden="true" />
						<span>{t("acp.importPartialErrors", { tools: scanErrors.map((item) => item.toolName).join(", ") })}</span>
					</div>
				)}
				{error && (
					<div className="border-b border-border-subtle px-4 py-2 text-xs text-destructive" role="alert">
						{error}
					</div>
				)}
				<div className="codex-import-body" ref={listRef}>
					{loading ? (
						<div className="history-loading">
							<div className="loader animate-pideck-spin" />
							<span>{t("acp.importScanning")}</span>
						</div>
					) : sessions.length === 0 ? (
						<div className="codex-import-empty">
							<strong>{t("acp.importEmptyTitle")}</strong>
							<span>{t("acp.importEmptyDesc")}</span>
						</div>
					) : filter.isSearching && filter.matched.length === 0 ? (
						<ImportListNoMatch query={filter.query} totalCount={filter.totalCount} onClear={filter.clearQuery} />
					) : (
						<div className="codex-session-list">
							{listWindow.visible.map((session) => {
								const key = sessionKey(session);
								const imported = session.status === "imported";
								const subdir = relativeSubdir(project.path ?? "", session.cwd);
								const ts = session.updatedAt ?? session.createdAt;
								return (
									<Label key={key} className={cn("codex-session-row", imported && "opacity-70")}>
										<Checkbox checked={imported || selectedKeys.has(key)} disabled={imported} onCheckedChange={() => toggleItem(session)} />
										<div className="codex-session-main">
											<div className="codex-session-title">
												<AcpToolLogo tool={toolById.get(session.toolId)} className="size-3.5 shrink-0" />
												<strong>{session.title}</strong>
												<Badge variant="outline" size="sm" className="font-normal">
													{imported ? t("acp.importStatusImported") : t("acp.importStatusAvailable")}
												</Badge>
												{session.hasPiImportCopy && (
													<Badge variant="secondary" size="sm" className="font-normal">
														{t("acp.importHasPiCopy")}
													</Badge>
												)}
											</div>
											<small>
												{session.toolName}
												{ts ? ` · ${new Date(ts).toLocaleString()}` : ""}
												{subdir ? ` · ${subdir}` : ""}
											</small>
										</div>
									</Label>
								);
							})}
							<ImportListWindowFooter sentinelRef={listWindow.sentinelRef} visibleCount={listWindow.visibleCount} totalCount={listWindow.totalCount} hasMore={listWindow.hasMore} onLoadMore={listWindow.loadMore} />
						</div>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}
