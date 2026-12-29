/**
 * 外观设置「文件图标主题」区块（按产品要求只做简洁下拉选择，不做缩略图预览）：
 * - 主题下拉：内置 A Material（默认）/ B Catppuccin / C Symbols + 已导入第三方主题包条目，改完草稿即实时作用于真实文件面板；
 * - 尺寸下拉：16 / 18 / 20 / 24px（默认 20px），同样不写缩略图；
 * - 第三方包导入（.vsix / .zip 或文件夹）与移除（移入回收站），以及内置图标 MIT 许可证查看。
 */
import { useCallback, useEffect, useState } from "react";
import type { AppSettings } from "../../../../../shared/types";
import { DEFAULT_FILE_ICON_SIZE, DEFAULT_FILE_ICON_THEME, FILE_ICON_SIZE_OPTIONS, isBuiltinFileIconTheme, normalizeFileIconTheme, type IconThemeImportErrorCode, type ImportedFileIconThemeInfo } from "../../../../../shared/types/fileIconTheme";
import { t, type TranslationKey } from "../../../i18n";
import { desktopApi } from "../../../desktopApi";
import { showNotice } from "../../../utils/notice";
import { registerCustomIconThemePacks } from "../../../fileIconTheme/runtimeState";
import { BUILTIN_ICON_THEME_LICENSES } from "../../../assets/fileIconThemes/licenses";
import { Button } from "../../ui-shadcn/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui-shadcn/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../ui-shadcn/dialog";
import { Trash2 } from "lucide-react";
import { DirtyMarker, SettingRow } from "./SettingRows";

const IMPORT_ERROR_KEY: Record<IconThemeImportErrorCode, TranslationKey> = {
	cancelled: "settings.fileIconThemeErrorGeneric",
	"invalid-source": "settings.fileIconThemeErrorInvalidZip",
	"invalid-zip": "settings.fileIconThemeErrorInvalidZip",
	"archive-too-large": "settings.fileIconThemeErrorTooLarge",
	"package-too-large": "settings.fileIconThemeErrorTooLarge",
	"no-icon-theme": "settings.fileIconThemeErrorNoTheme",
	"no-usable-icons": "settings.fileIconThemeErrorNoIcons",
	"write-failed": "settings.fileIconThemeErrorGeneric",
};

type Props = {
	draft: AppSettings;
	updateDraft: (patch: Partial<AppSettings>) => void;
	isDirty: (field: keyof AppSettings) => boolean;
};

export function FileIconThemeSettings({ draft, updateDraft, isDirty }: Props) {
	const [packs, setPacks] = useState<ImportedFileIconThemeInfo[]>([]);
	const [busy, setBusy] = useState(false);
	const [licensesOpen, setLicensesOpen] = useState(false);

	useEffect(() => {
		let alive = true;
		void desktopApi.customThemes
			.listIconThemePacks()
			.then((list) => {
				if (!alive || !Array.isArray(list)) return;
				setPacks(list);
				registerCustomIconThemePacks(list);
			})
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, []);

	const handleImport = useCallback(
		async (kind: "archive" | "directory") => {
			if (busy) return;
			setBusy(true);
			try {
				const res = await desktopApi.customThemes.importIconThemePacks(kind);
				setPacks(res.packs);
				registerCustomIconThemePacks(res.packs);
				if (res.ok) {
					if (res.imported[0]) updateDraft({ fileIconTheme: res.imported[0].value });
					showNotice(t("settings.fileIconThemeImportSuccess"), undefined, "info");
				} else if (res.errorCode !== "cancelled") {
					const key = res.errorCode ? IMPORT_ERROR_KEY[res.errorCode] : undefined;
					showNotice(t(key ?? "settings.fileIconThemeErrorGeneric"), undefined, "error");
				}
			} catch {
				showNotice(t("settings.fileIconThemeErrorGeneric"), undefined, "error");
			} finally {
				setBusy(false);
			}
		},
		[busy, updateDraft],
	);

	const handleRemove = useCallback(
		async (pack: ImportedFileIconThemeInfo) => {
			try {
				const next = await desktopApi.customThemes.removeIconThemePack(pack.key);
				const list = Array.isArray(next) ? next : packs.filter((p) => p.key !== pack.key);
				setPacks(list);
				registerCustomIconThemePacks(list);
				if (draft.fileIconTheme === pack.value) updateDraft({ fileIconTheme: DEFAULT_FILE_ICON_THEME });
			} catch {
				showNotice(t("settings.fileIconThemeErrorGeneric"), undefined, "error");
			}
		},
		[draft.fileIconTheme, packs, updateDraft],
	);

	const themeValue = normalizeFileIconTheme(draft.fileIconTheme);
	const showMissingCustomItem = !isBuiltinFileIconTheme(themeValue) && !packs.some((p) => p.value === themeValue);

	return (
		<>
			<SettingRow
				title={
					<>
						<span>{t("settings.fileIconTheme")}</span>
						<DirtyMarker dirty={isDirty("fileIconTheme")} label={t("settings.fileIconTheme")} />
					</>
				}
				description={t("settings.fileIconThemeDesc")}
			>
				<Select value={themeValue} onValueChange={(value) => updateDraft({ fileIconTheme: value })}>
					<SelectTrigger className="w-60" data-testid="file-icon-theme-select">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="material">{t("settings.fileIconThemeOptionMaterial")}</SelectItem>
						<SelectItem value="catppuccin">{t("settings.fileIconThemeOptionCatppuccin")}</SelectItem>
						<SelectItem value="symbols">{t("settings.fileIconThemeOptionSymbols")}</SelectItem>
						{showMissingCustomItem ? <SelectItem value={themeValue}>{themeValue}</SelectItem> : null}
						{packs.map((p) => (
							<SelectItem key={p.value} value={p.value}>
								{p.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</SettingRow>

			<SettingRow
				title={
					<>
						<span>{t("settings.fileIconSize")}</span>
						<DirtyMarker dirty={isDirty("fileIconSize")} label={t("settings.fileIconSize")} />
					</>
				}
				description={t("settings.fileIconSizeDesc")}
			>
				<Select value={String(draft.fileIconSize ?? DEFAULT_FILE_ICON_SIZE)} onValueChange={(value) => updateDraft({ fileIconSize: Number(value) })}>
					<SelectTrigger className="w-28" data-testid="file-icon-size-select">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{FILE_ICON_SIZE_OPTIONS.map((n) => (
							<SelectItem key={n} value={String(n)}>
								{`${n}px`}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</SettingRow>

			<div className="border-t border-border-subtle/60 px-1 py-1">
				<div className="flex min-h-[40px] flex-wrap items-center justify-between gap-x-6 gap-y-2">
					<div className="min-w-0 flex-1">
						<span className="inline-flex items-center gap-1 text-control font-medium text-foreground">{t("settings.fileIconThemeImportLabel")}</span>
						<small className="mt-1 block text-caption leading-relaxed text-muted-foreground" data-testid="file-icon-import-desc">
							{t("settings.fileIconThemeImportDesc")}
						</small>
					</div>
					<div className="flex shrink-0 flex-wrap items-center justify-end gap-2" data-testid="file-icon-import-buttons">
						<Button type="button" size="sm" variant="outline" disabled={busy} data-testid="file-icon-import-archive" onClick={() => void handleImport("archive")}>
							{t("settings.fileIconThemeImportArchive")}
						</Button>
						<Button type="button" size="sm" variant="outline" disabled={busy} data-testid="file-icon-import-folder" onClick={() => void handleImport("directory")}>
							{t("settings.fileIconThemeImportFolder")}
						</Button>
						<Button type="button" size="sm" variant="ghost" data-testid="file-icon-licenses" onClick={() => setLicensesOpen(true)}>
							{t("settings.fileIconThemeLicenses")}
						</Button>
					</div>
				</div>
				{packs.length > 0 ? (
					<ul className="mt-2 w-full space-y-1">
						{packs.map((p) => (
							<li key={p.key} className="flex items-center justify-between gap-2 rounded-sm border border-border px-2 py-1 text-xs text-foreground">
								<span className="min-w-0 truncate" title={`${p.packLabel}${p.version ? ` ${p.version}` : ""}`}>
									{p.label}
								</span>
								<Button type="button" size="icon-xs" variant="ghost" aria-label={t("settings.fileIconThemeRemove")} title={t("settings.fileIconThemeRemove")} onClick={() => void handleRemove(p)}>
									<Trash2 aria-hidden="true" />
								</Button>
							</li>
						))}
					</ul>
				) : null}
			</div>

			<Dialog open={licensesOpen} onOpenChange={setLicensesOpen}>
				<DialogContent className="max-w-2xl">
					<DialogHeader>
						<DialogTitle>{t("settings.fileIconThemeLicensesTitle")}</DialogTitle>
					</DialogHeader>
					{/* scroll-ok: text */}
					<div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
						{BUILTIN_ICON_THEME_LICENSES.map((item) => (
							<section key={item.id} className="shrink-0">
								<h4 className="mb-1 text-xs font-semibold text-foreground">{item.label}</h4>
								<pre className="whitespace-pre-wrap break-words font-mono text-micro leading-4 text-muted-foreground">{item.text}</pre>
							</section>
						))}
					</div>
					<DialogFooter>
						<Button type="button" size="sm" variant="outline" onClick={() => setLicensesOpen(false)}>
							{t("common.close")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
