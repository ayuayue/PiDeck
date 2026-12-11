const fs = require("fs");
const p = "src/renderer/src/hooks/useSessionTimelineController.ts";
let s = fs.readFileSync(p, "utf8");
// 删掉放错位置的那份（660 行附近的 ports 对象里没有它，678 行可能在别的对象；先定位再删）
s = s.replace('\t\t/** 按会话内名次直接跳转（侧边栏输入条数）：一次取页，不逐页逼近。 */\n\t\tjumpToRank: (rank: number) => loadMoreMessages("button", rank),\n', "");
// 加到真正的 return 对象
const A = "\treturn {\n\t\ttimelineRef,\n\t\tmessages,";
const B = '\treturn {\n\t\ttimelineRef,\n\t\t/** 按会话内名次直接跳转（侧边栏输入第 N 条）：一次取页，不逐页逼近。 */\n\t\tjumpToRank: (rank: number) => loadMoreMessages("button", rank),\n\t\tmessages,';
if (s.includes(A)) {
	s = s.replace(A, B);
	console.log("added");
} else console.log("MISS");
fs.writeFileSync(p, s);
console.log("count", (s.match(/jumpToRank/g) || []).length);
