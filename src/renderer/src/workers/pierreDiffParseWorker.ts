// 差异解析专用 worker：把 parseDiffFromFile（Myers diff + patch 解析 + 行匹配）挪出主线程。
// 库自带的 WorkerPool 只做 Shiki tokenize，不负责 diff 计算；大文件在渲染线程同步解析会卡死窗口。
import { parseDiffWithCacheKeys } from "../utils/pierreDiffParse";
import type { FileDiffMetadata, ParseDiffOptions } from "@pierre/diffs";

export type PierreDiffParseRequest = {
	id: number;
	fileName: string;
	oldContent: string;
	newContent: string;
	parseOptions: ParseDiffOptions;
};

export type PierreDiffParseResponse = { id: number; ok: true; fileDiff: FileDiffMetadata } | { id: number; ok: false; error: string };

type WorkerScope = {
	onmessage: ((event: MessageEvent<PierreDiffParseRequest>) => void) | null;
	postMessage(message: PierreDiffParseResponse): void;
};

const scope = self as unknown as WorkerScope;

scope.onmessage = (event: MessageEvent<PierreDiffParseRequest>) => {
	const { id, fileName, oldContent, newContent, parseOptions } = event.data;
	try {
		const fileDiff = parseDiffWithCacheKeys(fileName, oldContent, newContent, parseOptions);
		scope.postMessage({ id, ok: true, fileDiff });
	} catch (error) {
		scope.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
	}
};
