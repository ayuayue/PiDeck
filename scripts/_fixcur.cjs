const fs = require("fs");
const p = "src/main/pi/sessionReader/sessionDisplayPaging.ts";
let s = fs.readFileSync(p, "utf8");
const A = "\t\tconst withSequence = applySessionContextEdits(projected, index.contextEdits).map((message) => {";
const B = "\t\t// 页首锚点：start 位置的全局轮号（拿不到就从 0 起）\n\t\tconst pageTurnBase = globalTurnIndex(start) ?? 0;\n\t\tlet pageTurnCursor = pageTurnBase;\n\t\tconst withSequence = applySessionContextEdits(projected, index.contextEdits).map((message) => {";
if (s.includes(A)) {
	s = s.replace(A, B);
	console.log("cursor added");
} else console.log("A MISS");
const A2 = "function sliceActiveEntries(index: SessionDisplayIndex, start: number, end: number): SessionDisplayEntry[] {";
const B2 = "function sliceActiveEntries(index: SessionDisplayIndex & { activeMessageList?: SkipListIndex }, start: number, end: number): SessionDisplayEntry[] {";
if (s.includes(A2)) {
	s = s.replace(A2, B2);
	console.log("slice type ok");
} else console.log("A2 MISS");
fs.writeFileSync(p, s);
