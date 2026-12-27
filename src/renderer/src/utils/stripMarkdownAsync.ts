/**
 * Lazy-loading wrapper around `stripMarkdown` so `remark-parse` / `remark-gfm` / `unified`
 * stay out of the initial renderer chunk and only load when a user clicks copy-as-text.
 */
export async function stripMarkdownAsync(text: string): Promise<string> {
	const { stripMarkdown } = await import("./markdownPlainText");
	return stripMarkdown(text);
}
