import { createRoot } from "react-dom/client";
import { useMemo, useState } from "react";
import { CodeDiffView } from "@/components/app/CodeDiffView";
import "../../src/renderer/src/styles.css";

function makeLines(count: number, changedEvery: number): { oldText: string; newText: string } {
	const oldLines: string[] = [];
	const newLines: string[] = [];
	for (let i = 0; i < count; i++) {
		const base = `const value${i} = computeSomething(${i}, "payload-${i}");`;
		if (i % changedEvery === 0) {
			oldLines.push(base);
			newLines.push(`const value${i} = computeSomethingElse(${i}, "changed-${i}");`);
		} else {
			oldLines.push(base);
			newLines.push(base);
		}
	}
	return { oldText: oldLines.join("\n"), newText: newLines.join("\n") };
}

function Fixture() {
	const [viewMode, setViewMode] = useState<"split" | "unified">("split");
	const params = new URLSearchParams(window.location.search);
	const lines = Number(params.get("lines") ?? "6000");
	const every = Number(params.get("every") ?? "6");
	const { oldText, newText } = useMemo(() => makeLines(lines, every), [lines, every]);
	return (
		<div className="flex h-screen min-h-0 flex-col">
			<button id="toggle-view" type="button" onClick={() => setViewMode((mode) => (mode === "split" ? "unified" : "split"))} className="shrink-0">
				toggle
			</button>
			<div className="min-h-0 flex-1">
				<CodeDiffView oldContent={oldText} newContent={newText} filePath="big.ts" viewMode={viewMode} />
			</div>
		</div>
	);
}

createRoot(document.getElementById("root")!).render(<Fixture />);
