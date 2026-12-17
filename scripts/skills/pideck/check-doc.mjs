// 判据：Web API 文档（references/web-api/actions.md）第 7 节的动作表与端点表，逐条对得上源码 WebApiRoutes.ts。
// 用法：node check-doc.mjs [文档路径]  —— 不给参数就校验 resources/skills/pideck/references/web-api/actions.md。
// 为什么要有它：这两张表是照着源码抄的，抄漏抄多都没人看得见。
// 会红的五种：文档漏动作、文档多动作、7.1/7.2 表整段被删（空集一律判红）、
//   7.2 的某条端点在源码里没有完整路由（不是只查前缀）、7.2 的方法列与源码不一致。
// 口径上限：源码里路由若由模板串拼接构造，切不出整条时会漏，routes.size 的下限守卫让它报红而不是静默变绿。
// 参数：--src=路径 指定源码根（src 或 src/main 都行），前后都要带等号：写成 `--src 路径`（空格分隔）
//   时路径会被当成文档位置参数，报出来的错是「找不到源码 .../src/main/...」，看不出是参数形式问题。
// 参数：--update-routes 重写路由台账 check-doc-routes.json（改了源码路由之后跑一次）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// 必须先跑：变异 compareActions 时第一行就要红，不能让统计行先打印。
// 自检坏样本：7.1 的漏与多两个方向都必须非空。把 compareActions 改成恒空，这里立刻退出。
{
	const onlySrc = compareActions(["x", "y"], ["x"]);
	const onlyDoc = compareActions(["x"], ["x", "z"]);
	if (onlySrc.missing.length !== 1 || onlySrc.missing[0] !== "y") {
		console.log("FAIL 自检坏样本：源码里多一个动作没被判出来");
		process.exit(1);
	}
	if (onlyDoc.extra.length !== 1 || onlyDoc.extra[0] !== "z") {
		console.log("FAIL 自检坏样本：文档里多一个动作没被判出来");
		process.exit(1);
	}
}

const here = path.dirname(fileURLToPath(import.meta.url));
// 收到 --selftest 必须报错退出：这条判据没有自检，静默照常跑会让读者以为「自检跑过了」。
// 2026-11-16 实测：改之前 node check-doc.mjs --selftest 返回 0 且打印正常判据结果。
if (process.argv.includes("--selftest")) {
	console.log("FAIL check-doc 没有自检：它每条判据都要真的路由表，用 --src= 指过去。带 --selftest 的只有 check-paths / check-format / check-fields");
	process.exit(2);
}
const srcArg = process.argv.find((a) => a.startsWith("--src="));
const pick = (base) => (fs.existsSync(path.join(base, "web/WebApiRoutes.ts")) ? base : fs.existsSync(path.join(base, "main/web/WebApiRoutes.ts")) ? path.join(base, "main") : base);
const SRC_BASE = pick(srcArg ? path.resolve(srcArg.slice(6)) : path.resolve(here, "../../../src/main"));
// 2026-11-22：默认不再写死单个 actions.md。web-api 已按主题拆成 9 份，错误码表搬到 endpoints.md，
// 写死单文件会让判据读不到拆分后的内容，报「文档缺 N 个错误码」——那是判据瞎了，不是文档错。
// 现在默认读整个 web-api 目录拼合；仍可用位置参数指定单个文件。
const WEBAPI_DIR = path.resolve(here, "../../..", "resources/skills/pideck/references/web-api");
const docArg = process.argv.slice(2).find((a) => !a.startsWith("--"));
const SKILL = docArg ? path.resolve(docArg) : path.join(WEBAPI_DIR, "actions.md");
const SRC = path.join(SRC_BASE, "web/WebApiRoutes.ts");
const EXTRA = path.join(SRC_BASE, "web/WebServiceManager.ts");
// 路由实现按域拆在多个文件里（WebApiReadRoutes / WebApiSessionRoutes / WebApiRuntimeRoutes），
// 只读 WebApiRoutes.ts 会漏掉 `switch (action)` 与大部分端点——2026-11-18 实测：拆完之后
// 「源码 switch 里只切出 0 个 body 字段」，而这条判据报的是「判据自己坏了」，不是文档错。
// 按什么筛？曾经按前缀 `WebApi*`，那条规则把 `WebWorkspaceRoutes.ts`（11 条）与
// `WebPromptTemplateRoutes.ts`（1 条）排除在外——它们挂在 `startup/webService.ts:24`，
// 是活路由，只是命名不以 WebApi 开头。于是台账 60 条不是全集、文档一条没写、所有判据全绿。
// 真正的约定是后缀：路由文件都叫 *Routes.ts。按后缀筛，新增 WebXxxRoutes.ts 自动进来。
const SIBLINGS = fs
	.readdirSync(path.join(SRC_BASE, "web"))
	.filter((f) => /^Web.*Routes\.ts$/.test(f))
	.sort()
	.map((f) => path.join(SRC_BASE, "web", f));
if (!fs.existsSync(SRC)) {
	console.log("FAIL 找不到源码 " + SRC + "（用 --src= 指向完整 src 目录）；这是环境缺失，rc=2");
	process.exit(2);
}
// 只读 actions.md：§7.1/§7.2 的表格边界靠「跑到文件末尾」切，拼合多份会把它撑成 42 行。
// 跨文件的检查（错误码、路由覆盖）走下面已有的 CORPUS，那一份是目录拼合。
const skill = fs.readFileSync(SKILL, "utf8");
const BS = String.fromCharCode(92);
const QUOTE = String.fromCharCode(34);
const TICK = String.fromCharCode(96);
const src = [SRC, ...SIBLINGS.filter((f) => f !== SRC), EXTRA]
	.filter((f) => fs.existsSync(f))
	.map((f) =>
		fs
			.readFileSync(f, "utf8")
			.split(BS + "/")
			.join("/"),
	);

const m = src[0].match(/runtime\/\(([a-z|-]+)/);
if (!m) {
	console.log("FAIL 源码里找不到 runtime 路由");
	process.exit(1);
}
const srcActions = m[1].split("|");
if (srcActions.length < 10) {
	console.log("FAIL 源码动作数只有 " + srcActions.length);
	process.exit(1);
}

const sec71 = skill.split("### 7.1")[1];
if (!sec71) {
	console.log("FAIL 文档里没有 7.1 节");
	process.exit(1);
}
const docActions = [...sec71.matchAll(/^\| \x60([a-z-]+)\x60/gm)].map((x) => x[1]);
if (!docActions.length) {
	console.log("FAIL 7.1 表格一行都没匹配到");
	process.exit(1);
}

const { missing, extra } = compareActions(srcActions, docActions);
console.log("源码 " + srcActions.length + " 个，文档 " + docActions.length + " 行");
console.log("漏: " + (missing.join(",") || "无") + "  多: " + (extra.join(",") || "无"));
const okA = !missing.length && !extra.length && srcActions.length === docActions.length;

// 源码里的完整路由集合：组合式 (update|delete|copy) 展开成多条，参数段 ([^/]+) 归一成 :id。
// 只查前缀会让 /api/sessions/<id>（源码里没有这条路由）判绿——2026-11-14 实测的漏。
/** 一条源码里的路由写法 → 归一化后的完整路由列表（组合式 (update|delete|copy) 展开成多条）。 */
function expandRoute(token) {
	const route = token.split("$").join("").split("([^/]+)").join(":id");
	let acc = [""];
	for (const raw of route.split("/").filter(Boolean)) {
		const seg = raw.replace(/^\(/, "").replace(/\)$/, "");
		if (!seg) continue;
		const alts = seg.includes("|") ? seg.split("|").map((s) => s.replace(/^\(|\)$/g, "")) : [seg];
		const next = [];
		for (const a of acc) for (const alt of alts) next.push(a + "/" + alt);
		acc = next;
	}
	return acc;
}
/** 7.1 动作表与源码动作集合的差集。
 *  抽成纯函数只为一个目的：自检能喂假集合，证明「漏」与「多」两个方向都会非空。
 *  2026-11-15 变异实测：把 missing 改成恒空数组之后，文档侧两个变异（删一行动作、加一行假动作）
 *  全都静默变绿——判据坏了，而它自己一句话都不说。
 *  与 guard 的 replayCandidate 是同一个动作：判据逻辑住在顶层，坏样本就喂不进去。 */
function compareActions(srcList, docList) {
	return {
		missing: srcList.filter((x) => !docList.includes(x)),
		extra: docList.filter((x) => !srcList.includes(x)),
	};
}

const routes = new Set();
const routeRe = new RegExp(BS + "/api" + BS + "/[^" + QUOTE + TICK + " ,;]*", "g");
for (const m2 of src.join("\n").matchAll(routeRe)) for (const r of expandRoute(m2[0])) routes.add(r);
if (routes.size < 20) {
	console.log("FAIL 源码里只切出 " + routes.size + " 条完整路由，判据自己坏了");
	process.exit(1);
}
const docNorm = (p) => p.replace(/\/$/, "").replace(/<[^>]+>/g, ":id");
for (const [p, want] of [
	["/api/sessions/<id>/delete", true],
	["/api/sessions/<id>", false],
	["/api/sessions/<id>/deleteXXX", false],
]) {
	if (routes.has(docNorm(p)) !== want) {
		console.log("FAIL 自检坏样本 " + p + "：完整路由存在性判定与预期不符");
		process.exit(1);
	}
}

const sec72 = skill.split("### 7.2")[1];
if (!sec72) {
	console.log("FAIL 文档里没有 7.2 节");
	process.exit(1);
}
const srcLineSets = src.map((s) => s.split(/\r?\n/));
/** 每条归一化路由出现在哪个源码文件的哪一行（fileIndex:lineIndex）。
 *  两个源码文件都要扫：/api/health 与 /api/events 只在 WebServiceManager.ts 里注册，
 *  只扫 WebApiRoutes.ts 会让这两条端点定位不到方法，于是写错方法也判绿（2026-11-15 实测）。 */
const routeLines = new Map();
for (let fi = 0; fi < srcLineSets.length; fi++) {
	const ls = srcLineSets[fi];
	for (let li = 0; li < ls.length; li++) {
		for (const m3 of ls[li].matchAll(routeRe)) {
			for (const r of expandRoute(m3[0])) {
				if (!routeLines.has(r)) routeLines.set(r, []);
				routeLines.get(r).push(fi + ":" + li);
			}
		}
	}
}
/** 源码里这条端点注册过哪些 HTTP 方法。
 *  同一端点可能注册两种方法：export-html 既是记录层动作组的 POST，也是单独的 GET，
 *  所以收集全部，不取第一个。返回空数组表示「源码里定不到位」，调用方要当红处理。 */
function methodsInSource(ep) {
	const out = [];
	for (const ref of routeLines.get(docNorm(ep)) || []) {
		const [fi, li] = ref.split(":").map(Number);
		const ls = srcLineSets[fi];
		for (let k = li; k < Math.min(li + 4, ls.length); k++) {
			const mm = ls[k].match(/request\.method === "(GET|POST)"/);
			if (mm) {
				if (!out.includes(mm[1])) out.push(mm[1]);
				break;
			}
		}
	}
	return out;
}
/** 方法列与源码不符时返回源码里的方法列表，相符返回 null。
 *  抽成函数只为一个目的：自检坏样本能直接喂错方法，证明这条判据会红。
 *  2026-11-16 变异实验：删掉这段比对，check-doc 照样 PASS——此前它没有坏样本。 */
function methodMismatch(ep, docMethod) {
	const real = methodsInSource(ep);
	return real.length && !real.includes(docMethod) ? real : null;
}

let bad = 0;
// ── 路由台账：源码里有哪些完整路由，基线存成文件 ─────────────
// 为什么不是「源码路由 ⊆ 文档」：2026-11-16 实测这条口径不成立。文档用模板写路径
// （/api/sessions/<id>/runtime/<action>、/api/sessions/<目标>/prompt），还有 $PIDECK_SESSION_ID 这种
// shell 变量写法，自动比对会红 25 条，其中至少 5 条是假红（/api/sessions/:id/messages 文档里确实有）。
// 所以这里只判一件事：源码里少了一条曾经存在过的路由。文档侧仍有 7.1 动作表与 7.2 端点表各自的正向比对。
// 台账是生成物，别手改：node check-doc.mjs --update-routes
const LEDGER = path.join(here, "check-doc-routes.json");
// 残缺串不进台账：routeRe 在 `pathname === "/api"` 这类边界上会截出 "/api"，通配会截出 "/api/*"。
// 源码注释里的 `/** GET /api/files、GET /api/file-content */` 会截成 "/api/files、GET"。
// 判据：路由不含非 ASCII 字符——源码里的路由字符串都是 ASCII，出现了就是被注释或标点污染。
// 曾按中文字符范围过滤，漏掉全角逗号（U+FF0C）与顿号（U+3001），台账里混进 3 条假路由。
// 它们不是路由，进了台账就变成「源码里少了这条就红」的假基线。
const skipped = [];
const routeList = [...routes]
	.filter((r) => {
		const segs = r.split("/").filter(Boolean);
		const bad = /[^\x20-\x7e]/.test(r) || segs.length < 2 || segs[1] === "*";
		if (bad) skipped.push(r);
		return !bad;
	})
	.sort();
if (process.argv.includes("--update-routes")) {
	if (skipped.length) console.log("跳过 " + skipped.length + " 条残缺串：" + skipped.join(" | "));
	fs.writeFileSync(LEDGER, JSON.stringify({ updated: "2026-11-16", routes: routeList }, null, 2) + "\n");
	console.log("已写 " + LEDGER + "（" + routeList.length + " 条）");
	process.exit(0);
}
if (!fs.existsSync(LEDGER)) {
	console.log("FAIL 路由台账 " + LEDGER + " 不存在，先跑 node check-doc.mjs --update-routes");
	process.exit(1);
}
const ledger = JSON.parse(fs.readFileSync(LEDGER, "utf8")).routes;
for (const r of ledger)
	if (!routeList.includes(r)) {
		console.log("  源码里少了路由 " + r + "（台账基线里有；删路由要连台账一起改，并在提交信息里说清为什么）");
		bad++;
	}
for (const r of routeList) if (!ledger.includes(r)) console.log("  源码新增路由 " + r + "（跑 --update-routes 更新台账）");
console.log("路由台账 " + ledger.length + " 条，源码现在 " + routeList.length + " 条");
// 自检坏样本：方法比对必须能红。删掉比对或让它恒返回 null，这里立刻退出。
const MM_PROBE = "/api/sessions/<id>/copy";
if (!methodMismatch(MM_PROBE, "GET")) {
	console.log("FAIL 自检坏样本：方法列写错没被判出来（" + MM_PROBE + "）");
	process.exit(1);
}
if (methodMismatch(MM_PROBE, "POST")) {
	console.log("FAIL 自检正样本：正确方法被误判（" + MM_PROBE + "）");
	process.exit(1);
}
// 2026-11-15 交叉审查抓到的漏：父路径端点（/api/sessions）此前因末段匹配过宽，
// 把它下面所有子孙路由的方法都收了进来，写错方法也判绿。下面两条锁住它。
const PREFIX_PROBE = "/api/sessions";
if (!methodMismatch(PREFIX_PROBE, "GET")) {
	console.log("FAIL 自检坏样本：父路径端点写错方法没被判出来（" + PREFIX_PROBE + " 写 GET，源码只有 POST）");
	process.exit(1);
}
if (methodMismatch(PREFIX_PROBE, "POST")) {
	console.log("FAIL 自检正样本：父路径端点的正确方法被误判（" + PREFIX_PROBE + "）");
	process.exit(1);
}
// 只被 WebServiceManager.ts 注册的端点也要能定位到方法，这条锁住「只扫第一个源码文件」。
if (JSON.stringify(methodsInSource("/api/events")) !== JSON.stringify(["GET"])) {
	console.log("FAIL 自检坏样本：/api/events 的方法定不到（应只在 WebServiceManager.ts 里是 GET）");
	process.exit(1);
}

// 标题里写死的条数必须与表格行数一致。加表格的人常常忘了改标题——
// 2026-11-18 实测：`## 7 动作：运行时 21 个，记录层 8 个` 里的 21 改成 22，单条判据全绿，
// 因为它只是散文里的一个数字，而表格行数才是真值。这条把两处锁在一起。
const sec7 = skill.split(/\n## 7 /)[1] || "";
const mRuntime = sec7.match(/运行时 ([0-9]+) 个/);
const mLedger = sec7.match(/记录层 ([0-9]+) 个/);
if (!mRuntime || !mLedger) {
	console.log("FAIL §7 标题里找不到「运行时 N 个，记录层 N 个」");
	process.exit(1);
}
if (Number(mRuntime[1]) !== docActions.length) {
	console.log("FAIL §7 标题说运行时 " + mRuntime[1] + " 个，7.1 表格是 " + docActions.length + " 行");
	process.exit(1);
}

// 7.2 表格必须有多少行。写死是必要的：没有基数就抓不到「文档少了一条端点」——
// 2026-11-15 实测，删掉 export-html 那一行后判据照样 PASS。增删端点时同步改这个数。
const EXPECTED_72_ROWS = 8;
let checked = 0;
for (const line of sec72.split(/\r?\n/)) {
	const mt = line.match(/^\| \x60(\/api[^\x60]*)\x60 \| ([A-Za-z]+) \|/);
	if (!mt) continue;
	const ep = mt[1];
	const docMethod = mt[2];
	checked++;
	if (!routes.has(docNorm(ep))) {
		console.log("  源码里没有完整路由 " + ep);
		bad++;
		continue;
	}
	if (docMethod !== "GET" && docMethod !== "POST") {
		console.log("  " + ep + " 的方法列写了 " + docMethod + "，不是 GET/POST");
		bad++;
		continue;
	}
	const real = methodsInSource(ep);
	if (!real.length) {
		console.log("  " + ep + " 在源码里定不到方法（判据自己漏了路由）");
		bad++;
		continue;
	}
	if (!real.includes(docMethod)) {
		console.log("  " + ep + " 文档写 " + docMethod + "，源码是 " + real.join("/"));
		bad++;
	}
}
if (Number(mLedger[1]) !== checked) {
	console.log("FAIL §7 标题说记录层 " + mLedger[1] + " 个，7.2 表格是 " + checked + " 行");
	process.exit(1);
}
if (checked !== EXPECTED_72_ROWS) {
	console.log("FAIL 7.2 表格 " + checked + " 行，基线是 " + EXPECTED_72_ROWS);
	process.exit(1);
}

console.log("7.2 端点 " + checked + " 条（路径 + 方法都比对），" + (bad ? bad + " 处与源码不符" : "全部对得上"));
// 运行时动作和 ACP 配置是两个独立端点。固定长度的文本窗口会跨过 switch，
// 把后一个方法的字段算到动作表里。只在各自的语法节点内收集实际读取。
function bodyFields(root) {
	const fields = new Set();
	function visit(node) {
		if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "body") fields.add(node.name.text);
		ts.forEachChild(node, visit);
	}
	if (root) visit(root);
	return fields;
}

const runtimeFields = new Set();
const acpFields = new Set();
for (const file of SIBLINGS) {
	const text = fs.readFileSync(file, "utf8");
	if (!text.includes("routeSessionRuntime") && !text.includes("routeAcpConfig")) continue;
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
	for (const declaration of source.statements.filter(ts.isClassDeclaration)) {
		for (const method of declaration.members.filter(ts.isMethodDeclaration)) {
			if (method.name.text === "routeSessionRuntime") {
				const action = method.body?.statements.find((node) => ts.isSwitchStatement(node) && ts.isIdentifier(node.expression) && node.expression.text === "action");
				for (const field of bodyFields(action)) runtimeFields.add(field);
			}
			if (method.name.text === "routeAcpConfig") {
				for (const field of bodyFields(method.body)) acpFields.add(field);
			}
		}
	}
}
if (runtimeFields.size < 8 || acpFields.size < 2) {
	console.log("FAIL 源码字段提取不完整：运行时 " + runtimeFields.size + " 个，ACP 配置 " + acpFields.size + " 个");
	process.exit(1);
}

const docRowFields = sec71
	.split(/\r?\n/)
	.filter((l) => /^\| \x60[a-z-]+\x60 \|/.test(l))
	.map((l) => l.split("|")[2])
	.join(" ");
// 可选字段在文档里写成 `prompt?`，问号在反引号里面，所以这里要允许一个问号。
function checkBodyFields(label, fields, column) {
	const docFields = new Set([...column.matchAll(/\x60([a-zA-Z]+)\??\x60/g)].map((x) => x[1]));
	for (const f of fields) {
		if (!docFields.has(f)) {
			console.log("  " + label + " 漏了字段 " + f + "（源码读过 body." + f + "）");
			bad++;
		}
	}
	for (const f of docFields) {
		if (!fields.has(f)) {
			console.log("  " + label + " 多写了字段 " + f + "（源码未读取）");
			bad++;
		}
	}
}
checkBodyFields("7.1", runtimeFields, docRowFields);
const endpoints = fs.readFileSync(path.join(path.dirname(SKILL), "endpoints.md"), "utf8");
const acpRow = endpoints.split(/\r?\n/).find((line) => line.startsWith("| `/api/sessions/<id>/acp-config` | POST |"));
checkBodyFields("acp-config", acpFields, acpRow?.split("|")[3] ?? "");

// ── 反方向：源码的每条路由，文档必须写到 ─────────────────────
// 「文档里写了错端点」由 check-paths.mjs 管；这里管反方向：「源码里有、文档没写」。
// 上游 2026-11-16 试过这条口径，因「红 25 条、至少 5 条假红」放弃。假红全部来自归一不足，
// 三类，逐条处理：
//   1. <目标> 这类中文占位符——路径字符集不含中文，匹配到 /api/sessions/ 就断
//   2. $PIDECK_SESSION_ID 这类 shell 变量
//   3. runtime 的 21 个动作共用模板 /runtime/<action>，文档只在 7.1 表里列动作名，
//      从不重复全路径——重复 21 遍是冗余，不是遗漏
// 三类都归一对之后 60 条 0 假红。它挡的是 2026-11-18 实测过的事故：上游把技能拆成
// 九份，会话之外 29 条端点一条都没写，十一条判据全绿——因为每一条都只验「文档→源码」。
const SKILL_ROOT = path.resolve(path.dirname(SKILL), "../..");
const CORPUS = [path.join(SKILL_ROOT, "SKILL.md")]
	.concat(
		fs
			.readdirSync(path.dirname(SKILL))
			.filter((f) => f.endsWith(".md"))
			.map((f) => path.join(path.dirname(SKILL), f)),
	)
	.filter((f) => fs.existsSync(f));
if (CORPUS.length < 5) {
	console.log("FAIL 文档只找到 " + CORPUS.length + " 份，references/web-api/ 全套没读到（判据自己坏了）");
	process.exit(1);
}
const PH = /<[^>\/]+>|\$[A-Za-z_][A-Za-z0-9_]*|:[A-Za-z][A-Za-z0-9]*/g;
const normPath = (s) => {
	let x = s.split("?")[0];
	for (let i = 0; i < 4; i++) x = x.replace(PH, ":id");
	return x.replace(/\/$/, "");
};
// 路径字符集必须放进中文：文档写 <目标>，只认 ASCII 会在 /api/sessions/ 处截断，
// 于是 prompt 与 messages/page 两条被误报成「文档没写」。这是上游 5 条假红里的 2 条。
const DOC_PATH_RE = /\/api\/[^\s`"'|()\[\]，。、）】]+/g;
const docPaths = new Set();
for (const f of CORPUS) for (const mm of fs.readFileSync(f, "utf8").matchAll(DOC_PATH_RE)) docPaths.add(normPath(mm[0]));
// 自检：一条确定写了的、一条编造的。两条都不对，说明归一或语料读错了，后面的结论不可信。
if (!docPaths.has(normPath("/api/sessions/<id>/messages"))) {
	console.log("FAIL 自检坏样本：文档里明明有 /api/sessions/<id>/messages，判据没读到");
	process.exit(1);
}
if (docPaths.has(normPath("/api/sessions/<id>/zzzNotARoute"))) {
	console.log("FAIL 自检正样本：编造的路由被判成「文档写了」");
	process.exit(1);
}
const runtimeTemplate = docPaths.has(normPath("/api/sessions/<id>/runtime/<action>"));
if (!runtimeTemplate) {
	console.log("FAIL 文档里找不到 runtime 模板 /api/sessions/<id>/runtime/<action>，21 个动作会全部误报");
	process.exit(1);
}
let viaTemplate = 0;
let uncovered = 0;
for (const r of ledger) {
	if (docPaths.has(normPath(r))) continue;
	const act = r.match(/\/runtime\/([a-z-]+)$/);
	if (act && docActions.includes(act[1])) {
		viaTemplate++;
		continue;
	}
	console.log("  文档没写这条路由 " + r + "（源码里有）");
	uncovered++;
	bad++;
}
console.log("文档覆盖：台账 " + ledger.length + " 条，直写 " + (ledger.length - viaTemplate - uncovered) + " 条 + runtime 模板 " + viaTemplate + " 条" + (uncovered ? "，缺 " + uncovered + " 条" : ""));

// ── 错误码：源码里每一个，文档都必须写到 ─────────────────────
// 与上面路由那条同构。check-fields 只验「文档里的标识符在源码存在」，反方向没人管：
// 源码新增一个错误码、文档不写，所有判据照样绿。2026-11-18 实测：43 个码文档只提 10 个，
// 漏掉的 `stripsUnavailable`（subagents/todo 那一对 503）与 `requestIdRequired` 正是
// 读者最容易撞上的两个。
// 口径不含白名单：endpoints.md 有一张穷举码表，43 个全在。新增码就红，逼你写一行。
const srcCodes = new Set([...src.join("\n").matchAll(/"(webError\.[A-Za-z0-9_]+)"/g)].map((mm) => mm[1]));
if (srcCodes.size < 30) {
	console.log("FAIL 源码里只切出 " + srcCodes.size + " 个 webError 码，判据自己坏了");
	process.exit(1);
}
const docAll = CORPUS.map((f) => fs.readFileSync(f, "utf8")).join("\n");
let missingCodes = 0;
for (const code of srcCodes)
	if (!docAll.includes(code)) {
		console.log("  文档没写错误码 " + code + "（源码在用）");
		bad++;
		missingCodes++;
	}
console.log("错误码 " + srcCodes.size + " 个，文档缺 " + missingCodes + " 个");

console.log(okA && !bad ? "PASS" : "FAIL");
process.exit(okA && !bad ? 0 : 1);
