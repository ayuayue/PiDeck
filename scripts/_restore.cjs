const fs = require("fs");
const p = "src/main/pi/AgentManager.ts";
let s = fs.readFileSync(p, "utf8");
const anchor = "\t/** 缓存优先的历史翻页收口在 RuntimeHistoryLoader";
const add = [
	"\t/** 从同一份历史显示索引读取模型/思考元数据，避免再次走 SessionScanner 摘要读取。 */",
	'\tasync readSessionDisplayMetadata(sessionPath: string): Promise<Pick<SessionMessagePage, "model" | "thinkingLevel">> {',
	"\t\treturn this.sessionHistoryReader.readSessionMetadata(sessionPath);",
	"\t}",
	"",
	"\t/** 会话分支树（右侧抽屉「分支」面板）：文件索引读取，不走 get_tree RPC（冻窗风险）。 */",
	"\tasync readSessionBranchTree(sessionPath: string): Promise<SessionBranchTree> {",
	"\t\treturn this.sessionHistoryReader.readBranchTree(sessionPath);",
	"\t}",
	"",
	"",
].join("\n");
if (s.includes("readSessionDisplayMetadata")) {
	console.log("already");
} else if (s.includes(anchor)) {
	s = s.replace(anchor, add + anchor);
	fs.writeFileSync(p, s);
	console.log("restored");
} else console.log("anchor MISS");
