import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type RalphSampleEntry = { type?: string; id?: string; parentId?: string };

/**
 * 从本机含 Ralph 卡片的会话里截取**活动分支尾部**若干条，作为 e2e 的真实样本（只读）。
 * 找不到就返回 null，调用方 test.skip —— 不把大文件塞进仓库，也不伪造样本。
 */
export function pickRalphSample(limit = 60): { file: string; rows: RalphSampleEntry[] } | null {
	const root = path.join(os.homedir(), ".pi", "agent", "sessions");
	const candidates: Array<{ file: string; mtime: number }> = [];
	const walk = (dir: string, depth: number) => {
		if (depth < 0 || candidates.length >= 200) return;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full, depth - 1);
				continue;
			}
			if (!entry.name.endsWith(".jsonl")) continue;
			try {
				candidates.push({ file: full, mtime: fs.statSync(full).mtimeMs });
			} catch {
				/* 读不到就跳过 */
			}
		}
	};
	walk(root, 4);
	// 复现用：设 RALPH_SAMPLE_FILE 可固定到某个会话文件；否则按 mtime 取最新的。
	const pinned = process.env.RALPH_SAMPLE_FILE;
	const ordered = pinned ? candidates.filter((candidate) => candidate.file.endsWith(pinned)) : candidates.sort((a, b) => b.mtime - a.mtime);
	for (const { file } of ordered.slice(0, 8)) {
		let text = "";
		try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			continue;
		}
		if (!text.includes("RALPH LOOP")) continue;
		const rows = text
			.split("\n")
			.filter((line) => line.trim())
			.map((line) => {
				try {
					return JSON.parse(line) as RalphSampleEntry;
				} catch {
					return null;
				}
			})
			.filter(Boolean) as RalphSampleEntry[];
		const header = rows.find((row) => row.type === "session");
		if (!header) continue;
		const byId = new Map(rows.filter((row) => row.id).map((row) => [row.id as string, row]));
		const referenced = new Set(rows.map((row) => row.parentId).filter(Boolean));
		const leaves = rows.filter((row) => row.id && !referenced.has(row.id));
		let cursor = leaves[leaves.length - 1];
		const chain: RalphSampleEntry[] = [];
		while (cursor && chain.length < limit) {
			chain.push(cursor);
			cursor = byId.get(cursor.parentId ?? "");
		}
		const size = (() => {
			try {
				return fs.statSync(file).size;
			} catch {
				return 0;
			}
		})();
		console.log("[ralph-sample] " + path.basename(file) + " size=" + size + " entries=" + rows.length + " picked=" + (chain.length + 1));
		return { file, rows: [header, ...chain.reverse()] };
	}
	return null;
}

/**
 * 从样本里挑一个「在整段文本中只出现一次」的针（长度 ≥ 12 的非空白片段）。
 * 用于会话内查找：针必须是唯一的，否则「点第一个命中」量到的可能不是我们想量的那一轮。
 */
export function pickUniqueNeedle(rows: RalphSampleEntry[], minLength = 12): string | null {
	const texts: string[] = [];
	for (const row of rows as Array<Record<string, unknown>>) {
		const message = row.message as { content?: Array<{ text?: string }> } | undefined;
		for (const part of message?.content ?? []) {
			if (typeof part?.text === "string" && part.text.length > 40) texts.push(part.text);
		}
	}
	const all = texts.join("\n");
	const seen = new Map<string, number>();
	for (const text of texts) {
		// 跳过 Markdown 结构行（分隔线、代码围栏），它们的片段不唯一也无意义。
		for (const line of text.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (trimmed.length < minLength) continue;
			if (/^[\s#>*-]+$/.test(trimmed)) continue;
			const words = trimmed.split(/\s+/);
			for (let i = 0; i + 3 <= words.length; i += 1) {
				const needle = words.slice(i, i + 3).join(" ");
				if (needle.length < minLength) continue;
				if (/[\u3000-\u303f\uff00-\uffef]/.test(needle)) continue;
				seen.set(needle, (seen.get(needle) ?? 0) + 1);
			}
		}
	}
	for (const [needle, count] of seen) {
		if (count === 1 && all.split(needle).length - 1 === 1) return needle;
	}
	return null;
}
