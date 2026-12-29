import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Moon, Sun, XCircle } from "lucide-react";
import type { AppPaletteId, AppStyleId } from "../../../../shared/types/settings";
import { DEFAULT_PALETTE, DEFAULT_STYLE, PALETTE_PRESETS, STYLE_PRESETS } from "../../themePresets";
import { dismissBootOverlay } from "../../utils/bootOverlay";
import { SettingBox, SettingRow, SettingSwitchRow } from "../app/settings/SettingRows";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Input } from "../ui-shadcn/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui-shadcn/select";
import { Switch } from "../ui-shadcn/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui-shadcn/tabs";

type ThemeMode = "light" | "dark";

const TYPOGRAPHY_SAMPLES = [
	{ label: "Heading", token: "text-heading", className: "text-heading font-semibold", sample: "Workspace Heading 20/28" },
	{ label: "Title", token: "text-title", className: "text-title font-semibold", sample: "Panel Title 16/24" },
	{ label: "Body", token: "text-body", className: "text-body", sample: "Body text 14/22 — The Ink Workbench" },
	{ label: "Chat", token: "text-chat", className: "text-chat", sample: "Chat track 16/1.6 independent reading scale" },
	{ label: "Control", token: "text-control", className: "text-control font-medium", sample: "Control label 13/20" },
	{ label: "Caption", token: "text-caption", className: "text-caption text-text-secondary", sample: "Caption metadata 12/18" },
	{ label: "Micro", token: "text-micro", className: "text-micro text-text-tertiary", sample: "Micro badge 11/16" },
	{ label: "Mono", token: "font-mono", className: "font-mono text-control", sample: "const token = 0x1a2b; // tabular 0123456789" },
	{ label: "Brand", token: "--font-family-brand", className: "font-brand text-heading italic", sample: "Make it yours" },
] as const;

const SURFACE_SWATCHES = [
	{ name: "bg-app", className: "bg-bg-app" },
	{ name: "bg-sidebar", className: "bg-bg-sidebar" },
	{ name: "bg-panel", className: "bg-bg-panel" },
	{ name: "bg-page-raised", className: "bg-bg-page-raised" },
	{ name: "bg-muted", className: "bg-bg-muted" },
	{ name: "bg-hover", className: "bg-bg-hover" },
	{ name: "bg-active", className: "bg-bg-active" },
	{ name: "surface-ink-subtle", className: "bg-surface-ink-subtle" },
	{ name: "surface-ink", className: "bg-surface-ink" },
] as const;

const IDENTITY_TOKENS = [
	{ name: "tool", fg: "var(--color-identity-tool)", bg: "var(--color-identity-tool-soft)", line: "var(--color-identity-tool-line)" },
	{ name: "agent", fg: "var(--color-identity-agent)", bg: "var(--color-identity-agent-soft)", line: "var(--color-identity-agent-line)" },
	{ name: "source", fg: "var(--color-identity-source)", bg: "var(--color-identity-source-soft)", line: "var(--color-identity-source-line)" },
	{ name: "source-alt", fg: "var(--color-identity-source-alt)", bg: "var(--color-identity-source-alt-soft)", line: "var(--color-identity-source-alt-line)" },
] as const;

const RADIUS_SAMPLES = [
	{ label: "xs (4px)", className: "rounded-xs" },
	{ label: "sm (6px)", className: "rounded-sm" },
	{ label: "md (8px)", className: "rounded-md" },
	{ label: "lg (10px)", className: "rounded-lg" },
	{ label: "xl (12px)", className: "rounded-xl" },
	{ label: "full", className: "rounded-full" },
] as const;

const SHADOW_SAMPLES = [
	{ label: "composer", cssVar: "var(--shadow-composer)" },
	{ label: "composer-lifted", cssVar: "var(--shadow-composer-lifted)" },
	{ label: "composer-focused", cssVar: "var(--shadow-composer-focused)" },
	{ label: "popover", cssVar: "var(--shadow-popover)" },
	{ label: "modal", cssVar: "var(--shadow-modal)" },
] as const;

const PREVIEW_WALLPAPER_GRADIENT =
	"radial-gradient(circle at 18% 20%, color-mix(in srgb, var(--color-identity-tool) 28%, transparent), transparent 55%), radial-gradient(circle at 82% 28%, color-mix(in srgb, var(--color-identity-agent) 24%, transparent), transparent 52%), linear-gradient(135deg, color-mix(in srgb, var(--color-identity-source) 18%, var(--color-bg-sidebar)), color-mix(in srgb, var(--color-identity-source-alt) 18%, var(--color-bg-app)))";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<section className="flex flex-col gap-3 border-t border-border-subtle pt-6">
			<h2 className="text-title font-semibold text-foreground">{title}</h2>
			{children}
		</section>
	);
}

/**
 * 开发态设计系统画廊（`?ui-gallery=1`）：
 * 零新依赖展示 PiDeck 排版、表面/语义/身份令牌、圆角/阴影、ui-shadcn 原语与 SettingRow 窄宽堆叠。
 */
export function UiGallery() {
	const [theme, setTheme] = useState<ThemeMode>(() => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"));
	const [palette, setPalette] = useState<AppPaletteId>(() => (document.documentElement.dataset.palette as AppPaletteId | undefined) || DEFAULT_PALETTE);
	const [styleId, setStyleId] = useState<AppStyleId>(() => (document.documentElement.dataset.appearance as AppStyleId | undefined) || DEFAULT_STYLE);
	const [wallpaper, setWallpaper] = useState(false);
	const [previewWidth, setPreviewWidth] = useState(640);
	const [switchA, setSwitchA] = useState(true);
	const [switchB, setSwitchB] = useState(false);
	const [selectValue, setSelectValue] = useState("classic");
	const [inputValue, setInputValue] = useState("PiDeck Ink Workbench");

	useEffect(() => {
		dismissBootOverlay();
	}, []);

	useEffect(() => {
		const root = document.documentElement;
		const prev = {
			theme: root.dataset.theme,
			palette: root.dataset.palette,
			accent: root.dataset.accent,
			appearance: root.dataset.appearance,
			bgImage: root.dataset.bgImage,
			bgImageVar: root.style.getPropertyValue("--app-bg-image"),
			bgMaskVar: root.style.getPropertyValue("--app-bg-mask"),
		};
		return () => {
			if (prev.theme !== undefined) root.dataset.theme = prev.theme;
			else delete root.dataset.theme;
			if (prev.palette !== undefined) root.dataset.palette = prev.palette;
			else delete root.dataset.palette;
			if (prev.accent !== undefined) root.dataset.accent = prev.accent;
			else delete root.dataset.accent;
			if (prev.appearance !== undefined) root.dataset.appearance = prev.appearance;
			else delete root.dataset.appearance;
			if (prev.bgImage !== undefined) root.dataset.bgImage = prev.bgImage;
			else delete root.dataset.bgImage;
			if (prev.bgImageVar) root.style.setProperty("--app-bg-image", prev.bgImageVar);
			else root.style.removeProperty("--app-bg-image");
			if (prev.bgMaskVar) root.style.setProperty("--app-bg-mask", prev.bgMaskVar);
			else root.style.removeProperty("--app-bg-mask");
		};
	}, []);

	useEffect(() => {
		const root = document.documentElement;
		root.dataset.theme = theme;
		root.dataset.palette = palette;
		root.dataset.appearance = styleId;
		const preset = PALETTE_PRESETS.find((item) => item.id === palette);
		root.dataset.accent = preset?.accent ?? "default";
		if (wallpaper) {
			root.dataset.bgImage = "on";
			root.style.setProperty("--app-bg-image", PREVIEW_WALLPAPER_GRADIENT);
			root.style.setProperty("--app-bg-mask", "linear-gradient(color-mix(in srgb, var(--color-bg-app) 28%, transparent), color-mix(in srgb, var(--color-bg-app) 28%, transparent))");
		} else {
			root.dataset.bgImage = "off";
			root.style.removeProperty("--app-bg-image");
			root.style.removeProperty("--app-bg-mask");
		}
	}, [theme, palette, styleId, wallpaper]);

	return (
		<>
			{/* scroll-ok: transient —— 开发态设计系统画廊，独立于生产工作台。 */}
			<div data-testid="ui-gallery" className="h-screen overflow-y-auto bg-bg-app text-foreground">
				<header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-border-default bg-bg-panel px-4 py-3">
					<div className="mr-auto flex items-center gap-2">
						<span className="text-body font-semibold">PiDeck UI Gallery</span>
						<Badge variant="neutral" size="sm">
							?ui-gallery=1
						</Badge>
					</div>

					<Button type="button" variant="outline" size="sm" data-testid="gallery-theme-toggle" onClick={() => setTheme((prev) => (prev === "light" ? "dark" : "light"))}>
						{theme === "light" ? <Moon size={14} strokeWidth={2} aria-hidden="true" /> : <Sun size={14} strokeWidth={2} aria-hidden="true" />}
						<span>{theme === "light" ? "Dark" : "Light"}</span>
					</Button>

					<Select value={palette} onValueChange={(v) => setPalette(v as AppPaletteId)}>
						<SelectTrigger size="sm" className="w-[156px]" aria-label="Palette">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{PALETTE_PRESETS.map((preset) => (
								<SelectItem key={preset.id} value={preset.id}>
									{preset.id}
								</SelectItem>
							))}
						</SelectContent>
					</Select>

					<Button type="button" variant={styleId === "terminal" ? "default" : "outline"} size="sm" data-testid="gallery-style-toggle" onClick={() => setStyleId((prev) => (prev === "classic" ? "terminal" : "classic"))}>
						{STYLE_PRESETS.find((item) => item.id === styleId)?.id ?? styleId}
					</Button>

					<Button type="button" variant={wallpaper ? "default" : "outline"} size="sm" data-testid="gallery-wallpaper-toggle" onClick={() => setWallpaper((prev) => !prev)}>
						{wallpaper ? "Wallpaper: On" : "Wallpaper: Off"}
					</Button>

					<label className="flex items-center gap-2 text-caption text-text-secondary">
						<span>Width</span>
						<input type="range" min={320} max={880} step={10} value={previewWidth} onChange={(event) => setPreviewWidth(Number(event.target.value))} className="w-28 accent-primary" />
						<span className="w-12 text-right font-mono tabular-nums text-foreground">{previewWidth}px</span>
					</label>
				</header>

				<main className="mx-auto flex max-w-[960px] flex-col gap-6 px-4 py-6">
					<Section title="Typography">
						<div className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-bg-panel p-4">
							{TYPOGRAPHY_SAMPLES.map((row) => (
								<div key={row.label} className="grid grid-cols-[120px_minmax(0,1fr)] items-baseline gap-3 border-t border-border-subtle py-2 first:border-t-0 first:pt-0 last:pb-0">
									<span className="font-mono text-caption text-text-tertiary">{row.token}</span>
									<span className={row.className}>{row.sample}</span>
								</div>
							))}
						</div>
					</Section>

					<Section title="Surfaces, Borders, Status & Identity">
						<div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
							{SURFACE_SWATCHES.map((swatch) => (
								<div key={swatch.name} className="flex flex-col gap-1">
									<div className={`h-12 rounded-md border border-border-default ${swatch.className}`} />
									<span className="truncate font-mono text-micro text-text-secondary">{swatch.name}</span>
								</div>
							))}
						</div>

						<div className="grid grid-cols-3 gap-2">
							<div className="rounded-md border border-border-subtle bg-bg-panel p-3 font-mono text-caption text-text-secondary">border-subtle</div>
							<div className="rounded-md border border-border-default bg-bg-panel p-3 font-mono text-caption text-text-secondary">border-default</div>
							<div className="rounded-md border border-border-strong bg-bg-panel p-3 font-mono text-caption text-text-secondary">border-strong</div>
						</div>

						<div className="flex flex-wrap items-center gap-2">
							<Badge variant="success">
								<CheckCircle2 size={12} strokeWidth={2} aria-hidden="true" />
								success
							</Badge>
							<Badge variant="warning">
								<AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
								warning
							</Badge>
							<Badge variant="danger">
								<XCircle size={12} strokeWidth={2} aria-hidden="true" />
								danger
							</Badge>
							<Badge variant="info">
								<Info size={12} strokeWidth={2} aria-hidden="true" />
								info
							</Badge>
							<Badge variant="neutral">neutral</Badge>
						</div>

						<div className="flex flex-wrap items-center gap-2">
							{IDENTITY_TOKENS.map((item) => (
								<span key={item.name} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-micro" style={{ color: item.fg, backgroundColor: item.bg, borderColor: item.line }}>
									identity-{item.name}
								</span>
							))}
						</div>
					</Section>

					<Section title="Shapes & Shadows">
						<div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
							{RADIUS_SAMPLES.map((item) => (
								<div key={item.label} className={`flex h-16 items-center justify-center border border-border-strong bg-bg-panel font-mono text-micro text-text-secondary ${item.className}`}>
									{item.label}
								</div>
							))}
						</div>
						<div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
							{SHADOW_SAMPLES.map((item) => (
								<div key={item.label} className="flex h-20 items-center justify-center rounded-lg border border-border-subtle bg-bg-panel px-2 text-center font-mono text-micro text-text-secondary" style={{ boxShadow: item.cssVar }}>
									{item.label}
								</div>
							))}
						</div>
					</Section>

					<Section title="ui-shadcn Primitives">
						<div className="flex flex-col gap-4 rounded-lg border border-border-subtle bg-bg-panel p-4">
							<div className="flex flex-wrap items-center gap-2">
								<Button>Default</Button>
								<Button variant="secondary">Secondary</Button>
								<Button variant="outline">Outline</Button>
								<Button variant="ghost">Ghost</Button>
								<Button variant="destructive">Destructive</Button>
								<Button variant="link">Link</Button>
							</div>
							<div className="flex flex-wrap items-center gap-2">
								<Button size="xs">xs</Button>
								<Button size="sm">sm</Button>
								<Button size="default">default</Button>
								<Button size="lg">lg</Button>
								<Badge size="sm" variant="info">
									<Info size={12} strokeWidth={2} aria-hidden="true" />
									sm
								</Badge>
								<Badge variant="outline">outline</Badge>
								<Badge variant="secondary">secondary</Badge>
							</div>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<Input value={inputValue} onChange={(event) => setInputValue(event.target.value)} aria-label="Sample input" />
								<Select value={selectValue} onValueChange={setSelectValue}>
									<SelectTrigger className="w-full" aria-label="Sample select">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="classic">classic</SelectItem>
										<SelectItem value="terminal">terminal</SelectItem>
									</SelectContent>
								</Select>
							</div>
							<div className="flex flex-wrap items-center gap-4">
								<Switch checked={switchA} onCheckedChange={setSwitchA} aria-label="Toggle A" />
								<Switch checked={switchB} onCheckedChange={setSwitchB} aria-label="Toggle B" />
								<Switch size="sm" checked={switchA} onCheckedChange={setSwitchA} aria-label="Small Toggle" />
							</div>
							<Tabs defaultValue="overview" className="w-full">
								<TabsList>
									<TabsTrigger value="overview">Overview</TabsTrigger>
									<TabsTrigger value="tokens">Tokens</TabsTrigger>
									<TabsTrigger value="layout">Layout</TabsTrigger>
								</TabsList>
								<TabsContent value="overview" className="pt-2 text-caption text-text-secondary">
									Active tab surface uses semantic panel background and hairline border.
								</TabsContent>
								<TabsContent value="tokens" className="pt-2 text-caption text-text-secondary">
									All colors, radii, and typography resolve from foundation.css tokens.
								</TabsContent>
								<TabsContent value="layout" className="pt-2 text-caption text-text-secondary">
									Drag the width slider above below 460px to inspect SettingRow stacking.
								</TabsContent>
							</Tabs>
						</div>
					</Section>

					<Section title="Responsive SettingBox (@container)">
						<div className="overflow-x-auto pb-2">
							<div className="transition-[width] duration-fast ease-standard" style={{ width: `${previewWidth}px`, maxWidth: "100%" }}>
								<SettingBox>
									<SettingRow level={1} title="Appearance Container" description={`Current frame width: ${previewWidth}px (stacks below 460px)`} alignEnd={false}>
										<Select value={styleId} onValueChange={(v) => setStyleId(v as AppStyleId)}>
											<SelectTrigger className="w-full" aria-label="Style">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{STYLE_PRESETS.map((item) => (
													<SelectItem key={item.id} value={item.id}>
														{item.id}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</SettingRow>
									<SettingSwitchRow title="Wallpaper Preview" description="Toggle translucent chrome preview layer." checked={wallpaper} onChange={setWallpaper} />
									<SettingRow title="Input Field" description="Standard 36px control height contract." alignEnd={false}>
										<Input value={inputValue} onChange={(event) => setInputValue(event.target.value)} aria-label="Container input" />
									</SettingRow>
								</SettingBox>
							</div>
						</div>
					</Section>
				</main>
			</div>
		</>
	);
}
