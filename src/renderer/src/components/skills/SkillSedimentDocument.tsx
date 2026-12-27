/** 预览只做排版。保留所有额外字段与自由文本，不执行草稿中的 HTML、链接或图片请求。 */
import { lazy, Suspense } from "react";
import { CodeXml, Eye, FileDiff, FileText } from "lucide-react";
import { t, type TranslationKey } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { Textarea } from "../ui-shadcn/textarea";

const CodeDiffView = lazy(() => import("../app/CodeDiffView").then((m) => ({ default: m.CodeDiffView })));
const headingKeys = new Map<string, TranslationKey>([
	["When to Use", "skillSediment.preview.use"],
	["Procedure", "skillSediment.preview.procedure"],
	["Pitfalls", "skillSediment.preview.pitfalls"],
	["Verification", "skillSediment.preview.verify"],
]);
export type SkillDocumentMode = "read" | "edit" | "diff";

/** 仅识别宿主标准模板。自由编辑产生的额外 frontmatter 逐字可见。 */
function ReadableSkill({ markdown }: { markdown: string }) {
	const text = markdown.replace(/\r\n/g, "\n");
	const header = /^---\nname: ([a-z0-9-]+)\ndescription: ([^\n]+)\n---\n+(?:# \1\n+)?/.exec(text);
	const body = header ? text.slice(header[0].length) : text;
	return (
		<div data-testid="skill-sediment-document" className="mx-auto max-w-[76ch] select-text px-6 py-5 text-body leading-relaxed break-words [overflow-wrap:anywhere] sm:px-8 sm:py-6">
			{header ? (
				<>
					<h2 className="text-heading font-semibold tracking-tight text-foreground">{header[1]}</h2>
					<p className="mt-1.5 mb-6 text-body text-muted-foreground">{header[2]}</p>
				</>
			) : null}
			{body
				.trim()
				.split(/\n{2,}/)
				.map((block, index) => {
					const heading = /^## ([^\n]+)$/.exec(block);
					const key = heading ? headingKeys.get(heading[1]) : undefined;
					if (heading)
						return (
							<h3 key={index} className="mt-5 mb-2 text-title font-semibold text-foreground">
								{key ? t(key) : heading[1]}
							</h3>
						);
					const lines = block.split("\n");
					if (lines.every((line) => /^(?:\d+\.|-)\s/.test(line)))
						return (
							<div key={index} className="space-y-2">
								{lines.map((line, i) => {
									const marker = line.search(/\s/);
									return (
										<div key={i} className="flex items-baseline gap-2.5">
											<span className="min-w-4 shrink-0 text-center font-mono text-control font-medium text-muted-foreground">{line.slice(0, marker) === "-" ? "•" : line.slice(0, marker)}</span>
											<span className="whitespace-pre-wrap">{line.slice(marker + 1)}</span>
										</div>
									);
								})}
							</div>
						);
					return (
						<p key={index} className="mb-3 whitespace-pre-wrap">
							{block}
						</p>
					);
				})}
		</div>
	);
}

export function SkillSedimentDocument({ markdown, name, baseContent, mode, onMode, onChange, disabled }: { markdown: string; name: string; baseContent?: string; mode: SkillDocumentMode; onMode: (mode: SkillDocumentMode) => void; onChange: (text: string) => void; disabled: boolean }) {
	const modes: { id: SkillDocumentMode; label: TranslationKey; icon: typeof Eye }[] = [
		{ id: "read", label: "common.preview", icon: Eye },
		{ id: "edit", label: "skillSediment.preview.modeEdit", icon: CodeXml },
	];
	if (baseContent !== undefined) modes.unshift({ id: "diff", label: "skillSediment.preview.modeDiff", icon: FileDiff });
	return (
		<section className="flex min-w-0 shrink-0 flex-col bg-background lg:min-h-0 lg:overflow-hidden">
			<div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-5 py-3">
				<span className="flex items-center gap-2 font-mono text-control font-medium">
					<FileText className="size-4 text-muted-foreground" aria-hidden="true" />
					{t("skillSediment.preview.markdownLabel")}
				</span>
				<div className="flex flex-wrap gap-0.5 rounded-lg bg-muted p-1">
					{modes.map(({ id, label, icon: Icon }) => (
						<Button type="button" key={id} size="sm" variant="ghost" aria-pressed={mode === id} onClick={() => onMode(id)} className="text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs">
							<Icon aria-hidden="true" className="size-3.5" />
							{t(label)}
						</Button>
					))}
				</div>
			</div>
			{mode === "edit" ? (
				<Textarea
					aria-label={t("skillSediment.preview.markdownLabel")}
					data-testid="skill-sediment-markdown-input"
					value={markdown}
					disabled={disabled}
					onChange={(e) => onChange(e.target.value)}
					spellCheck={false}
					className="h-[48dvh] min-h-[320px] resize-none lg:h-auto lg:flex-1 rounded-none border-0 px-6 py-5 font-mono text-body leading-relaxed shadow-none [field-sizing:fixed] focus-visible:ring-inset lg:min-h-0"
				/>
			) : (
				/* scroll-ok: bounded */
				<div key={mode} className="min-h-[280px] lg:min-h-0 lg:flex-1 lg:overflow-auto">
					{mode === "diff" && baseContent !== undefined ? (
						<div data-testid="skill-sediment-diff-view" className="py-3">
							{baseContent.replace(/\r\n/g, "\n") === markdown.replace(/\r\n/g, "\n") ? (
								<p className="px-6 py-4 text-control text-muted-foreground">{t("skillSediment.preview.noChanges")}</p>
							) : (
								<Suspense fallback={<p className="p-6 text-control text-muted-foreground">{t("common.loading")}</p>}>
									<CodeDiffView oldContent={baseContent} newContent={markdown} filePath={name + "/SKILL.md"} viewMode="unified" wordWrap />
								</Suspense>
							)}
						</div>
					) : (
						<ReadableSkill markdown={markdown} />
					)}
				</div>
			)}
		</section>
	);
}
