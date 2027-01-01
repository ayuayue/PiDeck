/**
 * Mock pi（#115 U6 / #113 3.2 会话路径 E2E）：
 * 实现桌面端依赖的最小 stdio JSONL RPC 子集，让 E2E 可以在不安装真实 pi、
 * 不访问网络的前提下跑「新建会话 → 发送 → 流式渲染 → 停止」完整链路。
 *
 * 协议（与 src/main/pi/PiRpcClient.ts 对齐）：
 * - 输入：每行一个 JSON 命令，带 { type, id, ... }
 * - 响应：{ type: "response", id, command, success, data?, error? }
 * - 事件：无 id 的 JSON 对象（agent_start / message_start / message_update /
 *   message_end / agent_end / agent_settled ...）
 *
 * 行为：
 * - prompt：立即 success，然后以 ~80ms 间隔流式输出 12 个 text_delta，
 *   文本为 "Mock 回复：「<消息>」"；prompt 含 "SLOW" 时放慢到 220ms×18，
 *   便于稳定地在中途点击「停止」。
 * - prompt 含 RETRY_OK / RETRY_FAIL：复刻 pi 的自动重试事件序列
 *   （见 simulateRetry；E2E：retry-status-card.spec.ts）。
 * - abort：立即 success；取消进行中的流，发 agent_end + agent_settled。
 * - 其它命令一律 success（桌面端对未知字段宽容），避免误报错误气泡。
 */
"use strict";

// 健康检查路径：桌面端环境检测会对 customPiPath 执行 `--version`（PiLocator），
// 需要可解析的版本输出，否则检测失败、应用进入安装向导而不是欢迎页。
if (process.argv.includes("--version")) {
	process.stdout.write("0.99.0-mock\n");
	process.exit(0);
}

// 模型列表：桌面端模型选择器通过 `pi --list-models` 文本表格获取候选
//（modelListCache.parsePiListModels，无需启动 agent），列序：
// provider  model  context  max-out  thinking  images
if (process.argv.includes("--list-models")) {
	process.stdout.write("provider  model           context  max-out  thinking  images\n" + "mock      mock-model      128000   8192     yes       no\n" + "mock      mock-model-pro  256000   8192     yes       no\n");
	process.exit(0);
}

const readline = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");
const { buildSessionProjection, parseSessionEntries } = require("../src/main/pi/sessionContextProjection.ts");

// 调试：记录收到的命令/发出的响应，便于排查 E2E 状态不同步问题
const LOG_PATH = path.join(require("node:os").tmpdir(), `mock-pi-${process.pid}.log`);
function log(direction, payload) {
	try {
		fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
		fs.appendFileSync(LOG_PATH, `${direction} ${JSON.stringify(payload)}\n`);
	} catch {
		/* 日志失败不影响协议 */
	}
}

// sessionId 按 cwd 稳定哈希：重启 Agent（杀进程重 spawn）后桌面端期望
// 同一会话文件被重新接管（#113 3.2-6 续聊语义），不能按时间乱变。
const crypto = require("node:crypto");
// 关联会话 e2e 在同一项目里同时跑父/子两个会话：按 cwd 哈希会让两者共用一个会话文件。
// 该用例设 PIDECK_MOCK_SESSION_PER_DECK=1，按 PiDeck 注入的会话身份（PIDECK_SESSION_ID）再区分一次。
const deckSessionKey = process.env.PIDECK_MOCK_SESSION_PER_DECK === "1" ? process.env.PIDECK_SESSION_ID : undefined;
let sessionId =
	"mock-" +
	crypto
		.createHash("md5")
		.update(deckSessionKey ? `${process.cwd()}|${deckSessionKey}` : process.cwd())
		.digest("hex")
		.slice(0, 10);
// 桌面端 resume 历史会话时会传 --session <path>（PiProcess.start:305 → finalPiArgs.push("--session", sessionPath)）。
// 真实 pi 会加载该文件续写；mock 必须同样尊重它，否则「未启动会话重发」会在 mock 自己的
// mock-<hash>.jsonl 里另起炉灶，丢掉截断前保留的历史（编辑后的首轮回复从时间线消失）。
// A no-session process must neither create nor auto-resume the cwd fixture.
const noSession = process.argv.includes("--no-session");
const sessionArgIndex = process.argv.indexOf("--session");
const resumeSessionPath = sessionArgIndex >= 0 && process.argv[sessionArgIndex + 1] ? process.argv[sessionArgIndex + 1] : null;
// 原生 CLI --fork <path>（技术路线 B 独立分叉用）：启动时从源文件复制出新的分支文件与新 sessionId 打开，
// 源文件一字不改（对齐真实 pi --fork 行为），原会话进程不受干扰。
const forkArgIndex = process.argv.indexOf("--fork");
const forkSourcePath = forkArgIndex >= 0 && process.argv[forkArgIndex + 1] ? process.argv[forkArgIndex + 1] : null;
// 模型/思考级别有状态跟踪：桌面端 set_model/set_thinking_level 后会重新
// get_state 拉取（AgentManager.getRuntimeState），mock 必须返回更新后的值。
const MODELS = [
	{ provider: "mock", id: "mock-model", name: "Mock Model", contextWindow: 128000, reasoning: true },
	{ provider: "mock", id: "mock-model-pro", name: "Mock Model Pro", contextWindow: 256000, reasoning: true },
];
let currentModel = MODELS[0];
let currentThinking = "medium";
// 上下文占比：初始 45% ≥ 30% 门槛，圆环面板压缩按钮可点；compact 成功后降到 12%，
// 按钮应变为「暂无需压缩」禁用态。
let contextPercent = 45;
// 记录收到的用户 prompt：fork 用例的 get_fork_messages 按文本匹配 entryId。
const userPrompts = [];
// 每条 prompt 写进会话文件后的真实 entry id：get_fork_messages 必须返回文件里真实存在的 id，
// 否则 fork 拿到的锚点在文件里查不到（旧实现回 entry-N 假 id，掩盖了 mock 没实现 fork 这件事）。
const userEntryIds = [];
// 内存消息列表：get_messages 在 fork/reload 后需要返回真实对话，
// 否则 refreshRuntimeAfterSessionReplacement 会把时间线清空。
const conversationMessages = [];
/** 把 cwd 编码成 pi sessions 目录名（与 SessionScanner.decodeSessionDir 对偶） */
function encodeSessionDir(cwd) {
	const norm = path.resolve(cwd).replace(/\\/g, "/");
	if (/^[A-Za-z]:/.test(norm)) {
		const drive = norm[0].toUpperCase();
		const rest = norm.slice(2).replace(/^\//, "").replace(/\//g, "-");
		return `--${drive}--${rest}--`;
	}
	return `--${norm.replace(/^\//, "").replace(/\//g, "-")}--`;
}

// 会话文件双写：
// 1) tmp 路径作为 get_state.sessionFile（fork/reattach 原语义，不绑项目路径）
// 2) 项目 cwd/.pi/sessions 镜像，SessionScanner 扫历史（#113 3.2-9）
let sessionFile = resumeSessionPath;
let sessionHeaderWritten = false;
const PROJECT_SESSIONS_DIR = path.join(process.cwd(), ".pi", "sessions");
let PROJECT_SESSION_FILE_PATH = path.join(PROJECT_SESSIONS_DIR, sessionId + ".jsonl");
// Session identity tests need the RPC-reported file and scanner file to be the same,
// as with real pi; retain the older dual-file fixture for existing recovery tests.
const TMP_SESSION_FILE_PATH = process.env.PIDECK_MOCK_SESSION_IN_PROJECT === "1" ? PROJECT_SESSION_FILE_PATH : path.join(require("node:os").tmpdir(), sessionId + ".jsonl");
function ensureSessionFile() {
	if (noSession || sessionFile) return;
	try {
		fs.mkdirSync(PROJECT_SESSIONS_DIR, { recursive: true });
		fs.writeFileSync(TMP_SESSION_FILE_PATH, "", { flag: "a" });
		const settingsPath = path.join(process.cwd(), ".pi", "settings.json");
		if (!fs.existsSync(settingsPath)) {
			fs.writeFileSync(settingsPath, JSON.stringify({ sessionDir: ".pi/sessions" }, null, 2));
		}
		fs.writeFileSync(PROJECT_SESSION_FILE_PATH, "", { flag: "a" });
	} catch {
		/* 写失败仅影响 fork/历史恢复类用例 */
	}
	sessionFile = TMP_SESSION_FILE_PATH;
}
// 重启后的新进程：tmp 文件已存在则恢复 sessionFile（桌面端 reattach 语义）。
// resume 模式下 sessionFile 已指向 --session 传入的文件，不能被残留的 tmp 文件覆盖。
if (!resumeSessionPath && forkSourcePath && fs.existsSync(forkSourcePath)) {
	try {
		const branchId = "mockfork-" + crypto.randomBytes(5).toString("hex");
		sessionId = branchId;
		const srcLines = fs
			.readFileSync(forkSourcePath, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => {
				try {
					const e = JSON.parse(line);
					if (e.type === "session") return JSON.stringify({ ...e, id: branchId, parentSession: forkSourcePath });
				} catch {
					/* 原样保留 */
				}
				return line;
			});
		const branchPath = path.join(path.dirname(forkSourcePath), branchId + ".jsonl");
		fs.writeFileSync(branchPath, srcLines.join("\n") + "\n");
		PROJECT_SESSION_FILE_PATH = branchPath; // 镜像路径同步指向新分支文件，绝不写原会话镜像路径
		sessionFile = branchPath;
		sessionHeaderWritten = true;
	} catch {
		/* 读取失败走默认新建 */
	}
}
if (!noSession && !resumeSessionPath && !sessionHeaderWritten && fs.existsSync(TMP_SESSION_FILE_PATH)) {
	sessionFile = TMP_SESSION_FILE_PATH;
	try {
		sessionHeaderWritten = fs.statSync(TMP_SESSION_FILE_PATH).size > 0;
	} catch {
		/* ignore */
	}
}
// 启动即落盘：get_state 必须返回真实 sessionFile，桌面端才会给 catalog 记录 attach
// filePath（canAttachRuntimeMetadata），会话才走「有文件」的编辑/删除/重发路径而非匿名路径。
// 旧实现等首次 prompt 才建文件，spawn 时 get_state 返回 undefined，整个会话被当成匿名。
ensureSessionFile();
let streamTimer = null;
let streamStep = 0;
let streamChunks = [];
let streamIntervalMs = 80;
let streaming = false;
// steer/followUp 中途到达的 prompt 排队串行处理：真实 pi 也是单 run 语义，
// 桌面端排队用例依赖「先到的先答、后到的接着答」的顺序性。
const pendingPrompts = []; // { text, streamingBehavior }
// 真实 pi 的 steer 语义（pi-coding-agent dist/core/agent-session.js + bundle runLoop）：
// 流式中 prompt 带 streamingBehavior=steer → _queueSteer 入 steeringQueue；当前 run 的
// 工具循环结束后 runLoop 在同一 run 内 drain 队列：先 emit message_start(user)+
// message_end(user)，再继续下一次 LLM 调用；整轮 _runAgentPrompt 完成才发一次
// agent_end，其 finally 才发一次 agent_settled。因此 steer 队列非空时，run A 与 run B
// 之间没有 agent_end/agent_settled 间隔（渲染层 isRuntimeBusy 全程 true）。
// mock 旧行为是 pendingPrompts 串行排队（每轮独立 agent_end+settled），与真实语义
// 差异即「steer 打断轮无 settled/无 run 边界」——steer 相关用例需要它。

// ── Ask 模拟（E2E：ask-ui.spec.ts / ask-skip-matrix.spec.ts）──
// prompt 含 ASK_* 标记时，先发 extension_ui_request（桌面端渲染提问卡片），
// 挂起等待 extension_ui_response 后再流式回复（回复包含用户答案，供断言结果正确）。

/** 批量问答卡信封：桌面端 extensionUiGate.tryParseBatchAskEnvelope 按 __piDeckBatchAsk 解析 */
function batchMarker(questions, options = {}) {
	return {
		method: "input",
		title: JSON.stringify({
			__piDeckBatchAsk: 1,
			questions,
			...(options.review ? { review: true } : {}),
		}),
	};
}

const MIX5_QUESTIONS = [
	{ id: "m1", type: "select", question: "选择框架", options: ["React", "Vue"], allowOther: false },
	{ id: "m2", type: "multi_select", question: "选择要启用的特性", options: ["日志", "缓存", "测试"] },
	{ id: "m3", type: "confirm", question: "使用 TypeScript？" },
	{ id: "m4", type: "input", question: "项目名", placeholder: "my-app" },
	{ id: "m5", type: "editor", question: "备注", placeholder: "多行内容" },
];

const ASK_MARKERS = {
	ASK_SELECT: { method: "select", title: "请选择操作", options: ["选项A", "选项B"], allowOther: false },
	ASK_SELECT_CUSTOM: { method: "select", title: "请选择或输入", options: ["选项A", "选项B"], allowOther: true },
	ASK_SELECT_NOOPTS: { method: "select", title: "无选项提问（应降级为输入）", options: [] },
	ASK_CONFIRM: { method: "confirm", title: "确认继续吗？" },
	ASK_INPUT: { method: "input", title: "请输入你的名字", placeholder: "例如：张三" },
	ASK_EDITOR: { method: "editor", title: "请写下修改意见", placeholder: "多行内容" },
	ASK_BATCH: {
		method: "input",
		title: JSON.stringify({
			__piDeckBatchAsk: 1,
			questions: [
				{ id: "b1", type: "select", question: "选择框架", options: ["React", "Vue"] },
				{ id: "b2", type: "confirm", question: "使用 TypeScript？" },
				{ id: "b3", type: "input", question: "项目名", placeholder: "my-app" },
			],
		}),
	},
	ASK_BATCH_PREFILL: {
		method: "input",
		title: JSON.stringify({
			__piDeckBatchAsk: 1,
			questions: [
				{ id: "p1", type: "select", question: "选择框架", options: ["React", "Vue"] },
				{ id: "p2", type: "editor", question: "备注", prefill: "预填的默认备注" },
			],
		}),
	},
	// ── 跳过矩阵用（ask-skip-matrix.spec.ts）：覆盖 5 种题型 × 单题/多题 × 跳过/作答/审阅 ──
	/** 五题型混合，5 题；非审阅（末题即提交） */
	ASK_BATCH_MIX5: batchMarker(MIX5_QUESTIONS),
	/** 五题型混合 + 审阅页 */
	ASK_BATCH_MIX5_REVIEW: batchMarker(MIX5_QUESTIONS, { review: true }),
	/** 单题批次：skip 一个就等于整卡 skip，专门验证 total===1 的边界 */
	ASK_BATCH_ONE_SELECT: batchMarker([{ id: "o1", type: "select", question: "单选一题", options: ["甲", "乙"], allowOther: true }]),
	ASK_BATCH_ONE_MULTI: batchMarker([{ id: "o2", type: "multi_select", question: "多选一题", options: ["A", "B", "C"] }]),
	ASK_BATCH_ONE_CONFIRM: batchMarker([{ id: "o3", type: "confirm", question: "确认一题？" }]),
	ASK_BATCH_ONE_INPUT: batchMarker([{ id: "o4", type: "input", question: "输入一题", placeholder: "在此输入" }]),
	ASK_BATCH_ONE_EDITOR: batchMarker([{ id: "o5", type: "editor", question: "编辑一题" }]),
	/** 两题：前一题跳过、后一题作答（以及反向） */
	ASK_BATCH_TWO: batchMarker([
		{ id: "t1", type: "select", question: "先选题", options: ["一", "二"] },
		{ id: "t2", type: "input", question: "再输入", placeholder: "文本" },
	]),
	/** 三题审阅：跳过后审阅页应显示已跳过，未答完不能提交 */
	ASK_BATCH_REVIEW: batchMarker(
		[
			{ id: "r1", type: "select", question: "审阅单选", options: ["甲", "乙"] },
			{ id: "r2", type: "multi_select", question: "审阅多选", options: ["A", "B"] },
			{ id: "r3", type: "editor", question: "审阅备注" },
		],
		{ review: true },
	),
};
let pendingAsk = null; // { requestId, method, title, marker }
let askAnswerLog = []; // 记录每次 ask 的答案，供 E2E 主进程侧断言

function emitAsk(marker, markerConfig) {
	const requestId = "ask-" + nextEntrySeq++;
	pendingAsk = { requestId, method: markerConfig.method, marker };
	emit({
		type: "extension_ui_request",
		id: requestId,
		method: markerConfig.method,
		title: markerConfig.title,
		...(markerConfig.options ? { options: markerConfig.options } : {}),
		...(markerConfig.placeholder ? { placeholder: markerConfig.placeholder } : {}),
		...(markerConfig.prefill ? { prefill: markerConfig.prefill } : {}),
		...(markerConfig.allowOther !== undefined ? { allowOther: markerConfig.allowOther } : {}),
	});
}

function handleAskResponse(payload) {
	if (!pendingAsk || payload.id !== pendingAsk.requestId) return;
	const { requestId, marker } = pendingAsk;
	pendingAsk = null;
	const answer = payload.value !== undefined ? String(payload.value) : payload.cancelled ? "[取消]" : "[空]";
	askAnswerLog.push({ requestId, marker, answer, confirmed: payload.confirmed ?? undefined });
	// 答案拼进回复（raw 模式不截断），E2E 通过会话文本断言「点击选项 → 结果正确」
	startStream(`你选择了「${marker}」，答案：${answer}`, { raw: true });
}

function send(payload) {
	log(">", payload);
	process.stdout.write(JSON.stringify(payload) + "\n");
}

function respond(cmd, data) {
	send({ type: "response", id: cmd.id, command: cmd.type, success: true, data });
}

/** compact nothing-to-do 等失败路径：success:false + error 文案，桌面端映射友好 toast */
function respondFail(cmd, error) {
	send({ type: "response", id: cmd.id, command: cmd.type, success: false, error });
}

// SessionHistoryReader 沿 parentId 回溯活动分支；每条 entry 必须有稳定 id。
let nextEntrySeq = 1;
let lastEntryId = null;

// 跨进程续接：重启后的新进程（重发/重启 Agent 会 spawn 新进程）必须从既有文件
// 恢复条目序号与 leaf，否则新写入的 entry 会复用 e1/e2 等旧 id——与文件头/旧消息
// 撞 id，SessionHistoryReader 的 byId 索引错乱，活动分支投影残缺（重发后时间线
// 回退成只有第一轮）。resume（--session）时读的是截断/编辑后的真实文件，同样适用。
if (sessionFile && fs.existsSync(sessionFile)) {
	try {
		// Limit the mock runtime's resume window too; otherwise V8's string size
		// limit is hit before PiDeck can exercise the real paged reader.
		const size = fs.statSync(sessionFile).size;
		let content;
		if (size > 32 * 1024 * 1024) {
			const fd = fs.openSync(sessionFile, "r");
			try {
				const tail = Buffer.alloc(8 * 1024 * 1024);
				const bytes = fs.readSync(fd, tail, 0, tail.length, size - tail.length);
				const boundary = tail.indexOf(10);
				if (boundary < 0) throw new Error("mock session tail has no complete entry");
				content = tail.toString("utf8", boundary + 1, bytes);
				sessionHeaderWritten = true;
			} finally {
				fs.closeSync(fd);
			}
		} else content = fs.readFileSync(sessionFile, "utf8");
		let maxSeq = 0;
		const entries = parseSessionEntries(content.split("\n"));
		const projection = buildSessionProjection(entries);
		const projectedMessages = new Map(projection.projectedEntries.map((item) => [item.entryId, item.messages[0]]));
		for (const rawLine of content.split("\n")) {
			const trimmed = rawLine.trim();
			if (!trimmed) continue;
			try {
				const entry = JSON.parse(trimmed);
				if (entry.type === "session") sessionHeaderWritten = true;
				if (typeof entry.id === "string") {
					const match = /^e(\d+)$/.exec(entry.id);
					if (match) maxSeq = Math.max(maxSeq, Number(match[1]));
					// 活动分支 leaf = 最后一条「非墓碑」记录；deleted 行（删除/resend 截断）
					// 不在父链上，新写入的 user 消息不能 parent 到它们。
					if (entry.type !== "deleted") lastEntryId = entry.id;
				}
				// 重建内存对话：get_messages 在 fork/reload 后要返回既有历史（对齐真实 pi 的 resume）。
				const effective = projectedMessages.get(entry.id);
				if (entry.type === "message" && effective) {
					const role = effective.role;
					if (role === "user" || role === "assistant") {
						const text = Array.isArray(effective.content)
							? effective.content
									.filter((b) => b && b.type === "text")
									.map((b) => b.text)
									.join("")
							: (effective.content ?? "");
						if (text) {
							conversationMessages.push({ role, content: [{ type: "text", text }] });
							// fork 锚点也要覆盖**落盘过的历史** user 条目：真实 pi 的
							// get_fork_messages 直接读会话文件，不依赖「本进程收到过哪些 prompt」。
							// 缺这一步时，在历史会话里编辑/重发 → fork 拿不到锚点 → 静默退化，
							// mock 把新消息追加到同一文件，时间线出现「旧 + 新」两份。
							if (role === "user" && typeof entry.id === "string") {
								userPrompts.push(text);
								userEntryIds.push(entry.id);
							}
						}
					}
				}
			} catch {
				/* 单行损坏跳过 */
			}
		}
		if (maxSeq > 0) nextEntrySeq = maxSeq + 1;
	} catch {
		/* 读失败保持默认序号 */
	}
}

/** 把对话写成可被 SessionHistoryReader 分页读取的真实 JSONL（#113 3.2-9）
 * startedAt/finishedAt 让文件时间戳与真实 pi 一致：user 条目在提问时落盘，assistant
 * 条目在回复写完时落盘，内容里带 timestamp(请求开始)+durationMs(实测耗时)。
 * 不传时退化为「现在写盘」，供子代理重放等即时场景使用。 */
function appendSessionMessages(userText, assistantText, startedAt, finishedAt, processMessages = [], phase = "complete") {
	ensureSessionFile();
	if (!sessionFile) return;
	const now = Date.now();
	const turnStartedAt = typeof startedAt === "number" ? startedAt : now;
	const turnFinishedAt = typeof finishedAt === "number" ? finishedAt : now;
	const lines = [];
	if (!sessionHeaderWritten) {
		const headerId = `e${nextEntrySeq++}`;
		lines.push(
			JSON.stringify({
				// 文件头必须是 type "session"：SessionFileEditor 以此统计 header
				//（type "session_info" 只是追加的改名记录，头用它会报「found 0 headers」）。
				type: "session",
				version: 3,
				id: headerId,
				parentId: null,
				name: userText.slice(0, 40) || "mock session",
				cwd: process.cwd(),
				timestamp: new Date(now).toISOString(),
			}),
		);
		lastEntryId = headerId;
		sessionHeaderWritten = true;
	}
	let parentId = lastEntryId;
	if (phase !== "answer") {
		const userId = `e${nextEntrySeq++}`;
		userEntryIds.push(userId);
		lines.push(
			JSON.stringify({
				type: "message",
				id: userId,
				parentId,
				timestamp: new Date(turnStartedAt).toISOString(),
				message: { role: "user", content: [{ type: "text", text: userText }], timestamp: turnStartedAt },
			}),
		);
		parentId = userId;
	}
	for (const message of processMessages) {
		const id = `e${nextEntrySeq++}`;
		lines.push(JSON.stringify({ type: "message", id, parentId, timestamp: new Date(turnStartedAt).toISOString(), message }));
		parentId = id;
	}
	if (phase !== "question") {
		const assistantId = `e${nextEntrySeq++}`;
		lines.push(
			JSON.stringify({
				type: "message",
				id: assistantId,
				parentId,
				timestamp: new Date(turnFinishedAt).toISOString(),
				message: {
					role: "assistant",
					content: [{ type: "text", text: assistantText }],
					timestamp: turnStartedAt,
					durationMs: Math.max(0, turnFinishedAt - turnStartedAt),
					...(phase === "answer" ? { stopReason: "stop" } : {}),
				},
			}),
		);
		parentId = assistantId;
	}
	lastEntryId = parentId;
	const payload = lines.join("\n") + "\n";
	// 双写：tmp（runtime sessionFile）+ 项目 sessions（历史扫描）。
	// resume 模式下 sessionFile 已在项目 sessions 目录（--session 指向），
	// 项目镜像就是同一文件，再写一次会把整段对话重复一遍。
	try {
		fs.appendFileSync(sessionFile, payload);
	} catch {
		/* ignore */
	}
	if (phase === "complete" && PROJECT_SESSION_FILE_PATH !== sessionFile) {
		try {
			fs.mkdirSync(PROJECT_SESSIONS_DIR, { recursive: true });
			fs.appendFileSync(PROJECT_SESSION_FILE_PATH, payload);
		} catch {
			/* ignore */
		}
	}
}

function emit(event) {
	send(event);
}

/** 自动重试模拟用的错误原文（与真实 5xx 网关错误同形）。 */
const RETRY_ERROR = "HTTP 429 Too Many Requests";

/**
 * 自动重试事件序列模拟（E2E：retry-status-card.spec.ts）。
 * 对齐真实 pi（dist/core/agent-session.js）：
 * - 每次重试前发 auto_retry_start{attempt,maxAttempts,delayMs,errorMessage}；
 * - 重试由 agent.continue() 继续，continue 会再发一次 agent_start；
 * - 成功那次 assistant message_end **之后**才发 auto_retry_end{success:true} 并把计数归零
 *   ——计数按「一次 LLM 调用」归零，所以同一轮 run 内多次 5xx 会连发多组 success，
 *   桌面端据此各留一张成功卡（用户反馈「重试成功卡堆一排」的复现路径）；
 * - 耗尽则发 auto_retry_end{success:false,finalError}，本轮 run 以 error 收尾。
 *
 * RETRY_OK：同一轮内连续 3 个「网关空响应 → 重试成功」周期（真实空响应形态：重试后的
 *   调用成功但没有任何正文，所以时间线上只看得到一排重试卡），随后用 SLOW 节奏流式输出
 *   正常回答——留出足够窗口让 E2E 在「本轮仍在跑」时断言时间线上没有成功卡。
 *   必须在轮内断言：agent_settled 会重读会话文件，PiDeck 本地卡片本来就会被清掉。
 * RETRY_FAIL：重试耗尽 → 桌面端保留失败卡留痕。
 */
function simulateRetry(userText) {
	const failOnly = userText.includes("RETRY_FAIL");
	const backoffMs = 1500;
	streaming = true;
	emit({ type: "agent_start" });
	const runCycle = (left) => {
		if (left <= 0) {
			if (failOnly) {
				// 失败卡同理要留出稳定断言窗口：agent_settled 会重读会话文件，
				// 只隔一帧就收尾的话 E2E 拿不到「失败卡留在时间线上」的稳定状态。
				setTimeout(() => {
					streaming = false;
					emit({
						type: "agent_end",
						messages: [{ role: "assistant", content: [{ type: "text", text: "" }], stopReason: "error", errorMessage: RETRY_ERROR }],
					});
					emit({ type: "agent_settled" });
				}, 2500);
				return;
			}
			// 重试全部收敛后、最终回答前留一段空窗：E2E 要在这段时间内断言
			// 「时间线上没有成功卡」。不能等到回答流式开始再断言——流式途中渲染层
			// 会因窗口/前缀重算把这几张卡清掉，那时断言等于什么都没测。
			setTimeout(() => startStream("SLOW " + userText), 4000);
			return;
		}
		emit({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: backoffMs, errorMessage: RETRY_ERROR });
		setTimeout(() => {
			if (failOnly) {
				emit({ type: "auto_retry_end", success: false, attempt: 1, maxAttempts: 3, finalError: RETRY_ERROR });
				runCycle(0);
				return;
			}
			emit({ type: "agent_start" });
			// 网关空响应：这次调用算「成功」但没有任何正文。
			// stopReason 用 toolUse 而不是 stop：真实重试多发在工具循环中间（重试后的调用
			// 继续要工具），而 stop 会在渲染层断开 agent-run；一旦断成多个 run，turn 挂载
			// 窗口只保留尾部 3 轮，早于窗口起点的重试卡会被 slice 掉，反而复现不出「堆一排」。
			emit({ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "" }] } });
			emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "" }], stopReason: "toolUse" } });
			emit({ type: "auto_retry_end", success: true, attempt: 1 });
			runCycle(left - 1);
		}, backoffMs);
	};
	runCycle(failOnly ? 1 : 3);
}

/* ── PiDeck #262 前台子代理 widget 帧重放（E2E：subagents-foreground.spec.ts）──
 * 真实链路里这些帧由内置桥接扩展 resources/extensions/pi-deck-subagents.ts 在
 * subagents:started / subagents:completed 事件上经 ctx.ui.setWidget 推送；mock 不跑
 * pi 的扩展加载器，改为直接重放该生产文件本身（typescript 转译 + 最小扩展 API），
 * 再以 pi 原生 extension_ui_request{method:"setWidget"} 帧发给桌面端。
 * 帧在桥接回调触发瞬间转发（含桥接自身 200ms 去抖），mock 不设任何本地定时器。
 * 载荷形状对齐 @gotgenes/pi-subagents 21.7.4（#262 记录的版本：前台 spawnAndWait 只发
 * started、无 created，载荷仅 id/type/description；completed 自带 result/toolUses/
 * durationMs/tokens）——该包**不参与运行时**，E2E 不安装/不执行它，形状只是夹具依据；
 * 生产桥接顶部 docstring 里的 @tintinweb/pi-subagents 是项目内旧署名，此处以 #262 的
 * @gotgenes 记录为准。帧由生产函数生成，桥接逻辑一改帧就跟着变，不是手写静态 JSON。
 */
const SUBAGENT_FG_MARKER = "SUBAGENTS_FG";
const SUBAGENT_FG_ENTRY_ID = "fg-e2e-262";
let subagentReplay = null;

function createSubagentReplay() {
	// Node 24 loads this erasable TypeScript module natively, with its own path as the import base.
	const bridgeModule = require("../resources/extensions/pi-deck-subagents.ts");
	const handlers = new Map();
	const lifecycle = new Map();
	// 最小 pi 扩展 API（与 tests/piSubagentsBridge.test.mjs 的 createMockPi 同构）
	bridgeModule.default({
		events: { on: (name, cb) => handlers.set(name, cb) },
		on: (name, cb) => lifecycle.set(name, cb),
		appendEntry: () => {},
	});
	// 桥接真正调用 ctx.ui.setWidget 时**立即**转发为 pi 原生 RPC——不猜去抖时间、
	// 不复制帧。下一帧的 requestId + 期望状态在 started/completed 触发前登记，回调
	// 按登记消费；未登记的回调（session_start 的初始空帧）忽略。帧状态与阶段不符时
	// 直接抛错（响亮失败），避免把错阶段的帧贴上本阶段的 requestId 蒙混过关。
	let pendingFrame = null;
	const ctx = {
		ui: {
			setWidget: (key, lines) => {
				const pending = pendingFrame;
				pendingFrame = null;
				if (!pending) return;
				const snapshot = JSON.parse(lines[0]);
				const entry = (snapshot.agents ?? []).find((agent) => agent.id === SUBAGENT_FG_ENTRY_ID);
				if (entry?.status !== pending.expectStatus) {
					throw new Error(`#262 重放帧与阶段不符：期望 ${pending.expectStatus}，实际 ${entry?.status ?? "<无条目>"}（${lines[0]}）`);
				}
				emit({ type: "extension_ui_request", id: pending.requestId, method: "setWidget", widgetKey: key, widgetLines: lines });
			},
		},
	};
	lifecycle.get("session_start")({ type: "session_start" }, ctx);
	return {
		started() {
			pendingFrame = { requestId: "subagents-fg-running", expectStatus: "running" };
			handlers.get("subagents:started")({ id: SUBAGENT_FG_ENTRY_ID, type: "Explore", description: "查找认证相关文件" });
		},
		completed() {
			pendingFrame = { requestId: "subagents-fg-completed", expectStatus: "completed" };
			handlers.get("subagents:completed")({
				id: SUBAGENT_FG_ENTRY_ID,
				type: "Explore",
				description: "查找认证相关文件",
				status: "completed",
				result: "找到 3 个认证文件",
				toolUses: 5,
				durationMs: 42000,
				tokens: { input: 100, output: 200, total: 300 },
			});
		},
	};
}

/** #262 重放的 run 外壳：started 期间 UI 处于运行中；终态帧后正常收尾本轮。 */
function beginSubagentReplayRun() {
	streaming = true;
	emit({ type: "agent_start" });
	emit({ type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "" }] } });
}

function finishSubagentReplayRun(userText) {
	streaming = false;
	const reply = "前台子代理已完成。";
	appendSessionMessages(userText, reply);
	// 与 startStream 正常收尾一致：内存对话同步更新，get_messages 才能返回本轮
	conversationMessages.push({ role: "user", content: [{ type: "text", text: userText }] }, { role: "assistant", content: [{ type: "text", text: reply }] });
	const full = { role: "assistant", content: [{ type: "text", text: reply }], stopReason: "stop" };
	emit({ type: "message_end", message: full });
	emit({ type: "agent_end", messages: [full] });
	emit({ type: "agent_settled" });
}

function stopStream(settled) {
	if (streamTimer) {
		clearTimeout(streamTimer);
		streamTimer = null;
	}
	if (settled) {
		emit({ type: "agent_end", messages: [] });
		emit({ type: "agent_settled" });
	}
}

function startStream(userText, options = {}) {
	streaming = true;
	// 本轮请求开始时刻：message_start/message_end 都带它，message_end 另带 durationMs。
	// 真实 pi 的 timestamp 是「请求开始」而不是「写完」，桌面端轮末耗时按
	// startedAt+durationMs 冻结（见 AgentManager.upsertAssistantMessage）。
	const turnStartedAt = Date.now();
	const slow = userText.includes("SLOW");
	// This turn pauses after its first visible text delta until the client sends abort.
	const holdStream = userText.startsWith("HOLD_STREAM ");
	// SLOWDRIP：给「必须在流式中完成的交互」用的超长慢流（600ms × 40 ≈ 24s）。
	// 普通 SLOW（220ms × ~15 ≈ 3.3s）在这台机器上常在两三秒内就结算，测试点到一半
	// agent 已经 idle，断言到的是结算后的状态（session-history-agent-states 流中删除用例曾因此误判）。
	const slowLong = userText.includes("SLOWDRIP");
	streamIntervalMs = slowLong ? 600 : slow ? 220 : 80;
	// BURST 模式：模拟真实 LLM 突发输出——前 6 个 chunk 慢速（250ms），
	// 之后 15ms 密集推送（复现「开头吐字、后面蹦字」）。
	const burst = userText.includes("BURST");
	// TOOLMANY 模式（过程组内部跟底 e2e 用）：`TOOLMANY <n>` 会**逐个**推 n 次工具调用，
	// 每次之间隔 manyToolDelayMs，用于制造「组体已展开、成员仍在继续到达」的增长窗口。
	// 刻意不夹中间文本（tool 之间没有 text_delta）——一旦夹了，分组层会把它们切成多个组
	// （中间回复是组边界），组体就撑不出内部滚动，测不到跟底。
	const manyToolCount = (() => {
		const match = /TOOLMANY\s+(\d+)/.exec(userText);
		return match ? Number(match[1]) : 0;
	})();
	const manyToolDelayMs = Math.max(streamIntervalMs, 250);
	const outlineProbe = userText.startsWith("SLOWDRIP OUTLINE_ACK");
	const stagedReplay = outlineProbe || Boolean(process.env.PIDECK_REAL_HISTORY_REPLAY && manyToolCount > 0 && userText.includes("WRITE_EACH_TOOL"));
	if (stagedReplay) {
		// Keep these tool calls in their own user turn, not the preceding historical reply.
		const relative = resumeSessionPath && path.relative(PROJECT_SESSIONS_DIR, resumeSessionPath);
		if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === ".." || sessionFile !== resumeSessionPath) throw new Error("Expected to append to the isolated resumed replay file");
		appendSessionMessages(userText, "", turnStartedAt, undefined, [], "question");
		if (outlineProbe) {
			const content = [{ type: "text", text: userText }];
			emit({ type: "message_start", message: { role: "user", content } });
			emit({ type: "message_end", message: { role: "user", content, timestamp: turnStartedAt } });
		}
	}
	let manyToolEmitted = 0;
	// prompt 含 "MDEMO" 时回复富 markdown，用于截图巡检渲染元素（链接/代码/表格/引用）
	// raw 模式（Ask 回答回显）：不套模板、不截断，保证长 JSON 答案完整回传
	const reply = userText.startsWith("MATH_REPRO\n")
		? userText.slice("MATH_REPRO\n".length)
		: options.raw
			? userText
			: userText.includes("BURST")
				? "Mock 回复：「BURST」" + "第一段缓慢吐字节奏稳定，然后密集输出段以极快速度连续推送多字符用于复现真实模型突发输出导致的蹦字现象，这段文本会在一两百毫秒内一次性灌入渲染层。"
				: userText.includes("LONG")
					? "Mock 回复：「LONG」" +
						Array.from({ length: 120 })
							.map((_, i) => `第 ${i + 1} 行：长回答示例文本，用于撑高时间线高度（滚动/贴底类用例需要内容溢出视口）。${i === 119 && /^LONG 轮次-\d{2}$/.test(userText) ? ` [${userText}]` : ""}`)
							.join("\n")
					: userText.includes("MDEMO")
						? [
								"以下是渲染元素巡检：",
								"",
								"修改了 src/main/index.ts 和 ./docs/ui-2.0-revamp-plan.md，详见 https://github.com/miaojingang/pi-desktop 。",
								"",
								"> 引用块：重构期间禁止静默吞掉对方改动，每个冲突都要确认能力归属。",
								"",
								"行内代码 `npm run typecheck` 必须通过。",
								"",
								"```ts",
								"const gate = await runTypecheck();",
								'if (!gate.ok) throw new Error("typecheck failed");',
								"```",
								"",
								"| 批次 | 状态 | 说明 |",
								"| --- | --- | --- |",
								"| U2 | ✅ | Streamdown 渲染管线 |",
								"| U5 | ✅ | 组件清扫 |",
								"",
								"```mermaid",
								"graph LR",
								"  A[启动] --> B{校验}",
								"  B -->|通过| C[执行]",
								"  B -->|失败| D[报错]",
								"  C --> E[结束]",
								"```",
								"",
								"行内公式 $x^2 + y^2 = z^2$ 与块级公式：",
								"",
								"$$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$$",
							].join("\n")
						: userText.includes("HDEMO")
							? ["# 一级标题：标题不比正文响", "", "二级与三级标题靠字重分层，不靠字号：", "", "## 二级标题：+2px 刻度", "", "### 三级标题：同字号 semibold", "", "#### 四级标题：同字号 semibold", "", "正文段落：验证标题压平后的行内代码 `typecheck` 缩档与正文 16px 的比例关系。", "", "- 列表项一", "- 列表项二"].join(
									"\n",
								)
							: `Mock 回复：「${userText.slice(0, 40)}」流式渲染验证完成。`;
	const chunkCount = slowLong ? 40 : slow ? 18 : burst ? 24 : 12;
	const per = Math.max(1, Math.ceil(reply.length / chunkCount));
	streamChunks = [];
	if (holdStream) {
		const boundary = reply.indexOf("」") + 1;
		streamChunks.push(reply.slice(0, boundary), reply.slice(boundary));
	} else {
		for (let i = 0; i < reply.length; i += per) streamChunks.push(reply.slice(i, i + per));
	}
	streamStep = 0;

	emit({ type: "agent_start" });
	// 折叠回归：真实后端会把交替的中间回复和工具结果一起写进历史，不能只发临时通知。
	const processMessages = [];
	const groups = Number(/^PROCESS (\d+)/.exec(userText)?.[1] ?? 0);
	for (let i = 0; i < groups; i++) {
		const call = { type: "toolCall", id: "fold-" + turnStartedAt + "-" + i, name: "bash", arguments: { command: "echo phase-" + i } };
		const message = { role: "assistant", content: [{ type: "thinking", thinking: "plan-" + i }, { type: "text", text: "phase-" + i }, call], timestamp: turnStartedAt, stopReason: "toolUse" };
		const result = { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "result-" + i }], timestamp: turnStartedAt, isError: false };
		processMessages.push(message, result);
		emit({ type: "message_start", message });
		emit({ type: "message_end", message });
		emit({ type: "tool_execution_start", toolName: call.name, toolCallId: call.id, args: call.arguments });
		emit({ type: "tool_execution_end", toolCallId: call.id, result });
	}
	emit({
		type: "message_start",
		message: { role: "assistant", content: [{ type: "text", text: "" }], timestamp: turnStartedAt },
	});

	// 思考/工具帧模拟（E2E：web-service.spec.ts 断言 reasoning/tool 卡片渲染）：
	// - 含 "THINK" 的 prompt 先推 thinking_delta，WebEventStream 翻译为 reasoning 帧
	// - 含 "TOOL" 的 prompt 推 tool_execution_start/end，翻译为 tool-input/output 帧
	if (userText.includes("THINK")) {
		const thoughts = ["推理：先分析文件结构...", "推理：再定位目标函数。"];
		for (const delta of thoughts) {
			emit({
				type: "message_update",
				message: { role: "assistant", content: [{ type: "text", text: "" }] },
				assistantMessageEvent: { type: "thinking_delta", delta },
			});
		}
	}
	if (manyToolCount === 0 && userText.includes("TOOL")) {
		emit({
			type: "tool_execution_start",
			toolName: "bash",
			toolCallId: "tool-e2e-1",
			args: { command: "ls" },
		});
		emit({ type: "tool_execution_end", toolCallId: "tool-e2e-1" });
	}

	// BURST 模式：模拟真实 LLM 突发输出——前 6 个 chunk 慢速（250ms），
	// 之后 15ms 密集推送（复现「开头吐字、后面蹦字」）。
	const chunkDelay = (step) => (burst ? (step < 6 ? 250 : 15) : streamIntervalMs);
	// 真实 pi runLoop（bundle）：一轮 turn 结束后在**同一 run 内**检查 steeringQueue：
	// 有 steer 则先 emit message_start(user)+message_end(user)，再继续下一轮 LLM 调用；
	// 整轮 runPromptMessages 全部结束才发一次 agent_end，_runAgentPrompt 的 finally 才发
	// agent_settled。因此 steer 插入时 run A 与 run B 之间**没有** agent_end/agent_settled。
	const drainSteerMessagesIntoRun = () => {
		const steerIndex = pendingPrompts.findIndex((p) => p.streamingBehavior === "steer");
		if (steerIndex < 0) return false;
		const [queued] = pendingPrompts.splice(steerIndex, 1);
		const userContent = [{ type: "text", text: queued.text }];
		emit({ type: "message_start", message: { role: "user", content: userContent } });
		emit({ type: "message_end", message: { role: "user", content: userContent } });
		conversationMessages.push({ role: "user", content: userContent });
		// run B 继续流式（agent_start 是 mock 简化：真实 pi 同 run 内无 agent_start；
		// 桌面端把 agent_start 当 running，此时已 running，无行为差异）
		streaming = false;
		startStream(queued.text);
		return true;
	};
	const emitChunk = () => {
		// TOOLMANY：先把 n 个工具调用逐个推完，再进入正文流。
		// 每个 tick 只推一个，组体在这段时间里持续增高（跟底用例的增长窗口）。
		if (manyToolEmitted < manyToolCount) {
			const id = `tool-e2e-many-${manyToolEmitted}`;
			emit({ type: "tool_execution_start", toolName: "bash", toolCallId: id, args: { command: `echo step-${manyToolEmitted}` } });
			manyToolEmitted += 1;
			// 将执行窗口留在 start / end 之间，组头只展示仍在运行的工具详情。
			streamTimer = setTimeout(() => {
				if (userText.includes("WRITE_EACH_TOOL") && sessionFile) {
					// Persist this actual tick before emitting the completion, so a concurrent
					// history read observes a growing JSONL rather than a replay after agent_end.
					const parentId = lastEntryId;
					const callId = `e${nextEntrySeq++}`;
					const resultId = `e${nextEntrySeq++}`;
					const timestamp = new Date().toISOString();
					const call = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name: "bash", arguments: { command: "echo " + id } }] };
					const result = { role: "toolResult", toolCallId: id, toolName: "bash", isError: false, content: [{ type: "text", text: id }] };
					fs.appendFileSync(sessionFile, JSON.stringify({ type: "message", id: callId, parentId, timestamp, message: call }) + "\n" + JSON.stringify({ type: "message", id: resultId, parentId: callId, timestamp, message: result }) + "\n");
					lastEntryId = resultId;
				}
				emit({ type: "tool_execution_end", toolCallId: id });
				emitChunk();
			}, manyToolDelayMs);
			return;
		}
		if (streamStep >= streamChunks.length) {
			streamTimer = null;
			const turnFinishedAt = Date.now();
			const full = {
				role: "assistant",
				content: [{ type: "text", text: reply }],
				stopReason: "stop",
				timestamp: turnStartedAt,
				durationMs: turnFinishedAt - turnStartedAt,
			};
			appendSessionMessages(userText, reply, turnStartedAt, turnFinishedAt, processMessages, stagedReplay ? "answer" : "complete");
			conversationMessages.push({ role: "user", content: [{ type: "text", text: userText }], timestamp: turnStartedAt }, ...processMessages, { role: "assistant", content: [{ type: "text", text: reply }], timestamp: turnStartedAt, durationMs: turnFinishedAt - turnStartedAt, stopReason: "stop" });
			emit({ type: "message_end", message: full });
			// steer 队列非空：同 run 继续（无 agent_end/agent_settled 间隔）
			if (drainSteerMessagesIntoRun()) return;
			streaming = false;
			emit({ type: "agent_end", messages: [full] });
			emit({ type: "agent_settled" });
			// followUp/剩余排队：settled 之后的独立新 run（真实 followUp 语义）
			const next = pendingPrompts.shift();
			if (next !== undefined) startStream(next.text);
			return;
		}
		const accumulated = streamChunks.slice(0, streamStep + 1).join("");
		emit({
			type: "message_update",
			message: { role: "assistant", content: [{ type: "text", text: accumulated }] },
			assistantMessageEvent: { type: "text_delta", delta: streamChunks[streamStep] },
		});
		streamStep += 1;
		streamTimer = holdStream ? null : setTimeout(emitChunk, chunkDelay(streamStep));
	};
	streamTimer = setTimeout(emitChunk, chunkDelay(0));
}

/**
 * 关联会话（linked-sessions.spec.ts）：复刻 pi-deck-linked-sessions 扩展的 start_session 工具调用——
 * 推 tool_execution_start → 按扩展同一线格式 POST 宿主端点（offer 会挂到用户点卡片）→ tool_execution_end
 * 带端点结果 → 再流一段正文收尾。端点 env 来自 PiProcess 注入，缺失时按扩展语义返回失败。
 */
async function runLinkedStart(text) {
	const initiation = /LINKED_START\s+(offer|user_asked|own_initiative)/.exec(text)?.[1] ?? "offer";
	streaming = true;
	emit({ type: "agent_start" });
	const toolCallId = `linked-e2e-${Date.now()}`;
	const args = { title: "补登录页单测", prompt: "LINKED_CHILD 给 login.ts 补单测，跑通后汇报结果。", initiation };
	emit({ type: "tool_execution_start", toolName: "start_session", toolCallId, args });
	let resultText;
	const url = process.env.PIDECK_LINKED_SESSIONS_URL;
	const token = process.env.PIDECK_LINKED_SESSIONS_TOKEN;
	if (!url || !token) {
		resultText = "失败：no-endpoint";
	} else {
		try {
			const response = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json", "x-pideck-linked-token": token },
				body: JSON.stringify({ op: "start", toolCallId, ...args }),
			});
			const body = await response.json();
			resultText = body.ok ? JSON.stringify(body.data, null, 2) : `失败：${body.error}`;
		} catch (error) {
			resultText = `失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}
	emit({ type: "tool_execution_end", toolName: "start_session", toolCallId, result: { content: [{ type: "text", text: resultText }] }, isError: resultText.startsWith("失败：") });
	streaming = false;
	startStream(`开会话请求已处理（${initiation}）`);
}

function handleCommand(cmd) {
	switch (cmd.type) {
		case "get_state":
			respond(cmd, {
				sessionId,
				sessionName: "Mock Agent",
				isStreaming: Boolean(streaming),
				isCompacting: false,
				sessionFile: sessionFile ?? undefined,
				model: currentModel,
				thinkingLevel: currentThinking,
			});
			return;
		case "get_messages":
			respond(cmd, { messages: conversationMessages.slice() });
			return;
		case "get_entries":
			respond(cmd, { entries: [] });
			return;
		case "get_session_stats":
			respond(cmd, { tokens: { input: 100, output: 50 }, contextUsage: { percent: contextPercent } });
			return;
		case "get_commands": {
			// 提示词模板清单：渲染层靠这里的 source=prompt + sourceInfo.path 去读正文，
			// 从而在发送前本地展开并保留 `/<模板名>` 身份（会话文件里存 <prompt_template>）。
			// 路径固定取项目内 .pi/e2e-template.md（用例负责写入）；文件不存在时主进程
			// 读正文会跳过，渲染层退回「交给 pi 展开」——不影响其他用例。
			const templatePath = path.join(process.cwd(), ".pi", "e2e-template.md");
			const commands = [{ name: "pideck-tree-rewind", description: "Mock in-place tree rewind", source: "extension", sourceInfo: { path: path.resolve(__dirname, "../resources/extensions/pi-deck-tree-rewind.ts") } }];
			if (fs.existsSync(templatePath)) commands.push({ name: "e2e-template", description: "E2E 模板", source: "prompt", sourceInfo: { path: templatePath } });
			respond(cmd, { commands });
			return;
		}
		case "get_available_models":
			respond(cmd, { models: MODELS });
			return;
		case "set_model": {
			const found = MODELS.find((m) => m.provider === cmd.provider && m.id === cmd.modelId);
			if (found) currentModel = found;
			respond(cmd, { model: currentModel });
			return;
		}
		case "set_thinking_level":
			currentThinking = typeof cmd.level === "string" ? cmd.level : currentThinking;
			respond(cmd, {});
			return;
		case "cycle_thinking_level": {
			const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
			const idx = levels.indexOf(currentThinking);
			currentThinking = levels[(idx + 1) % levels.length];
			respond(cmd, {});
			return;
		}
		case "prompt": {
			// 模拟内部扩展 pi-deck-tree-rewind（真实 pi 里是扩展调 ctx.navigateTree + pi.appendEntry）：
			// 不新建会话文件、不换 sessionId；文件末尾追加 parentId = 目标父节点的 custom 标记（持久化 leaf），
			// 内存上下文截断到目标 user 之前；回 disposition=handled，不触发 mock LLM 推流。
			if (typeof cmd.message === "string" && cmd.message.startsWith("/pideck-tree-rewind ")) {
				const anchorId = cmd.message.slice("/pideck-tree-rewind ".length).trim();
				const userIdx = userEntryIds.indexOf(anchorId);
				if (sessionFile && fs.existsSync(sessionFile) && userIdx >= 0) {
					try {
						const lines = fs.readFileSync(sessionFile, "utf8").split("\n").filter(Boolean);
						let expectedParent = null;
						let found = false;
						for (const line of lines) {
							try {
								const e = JSON.parse(line);
								if (e.id === anchorId) {
									expectedParent = typeof e.parentId === "string" ? e.parentId : null;
									found = true;
									break;
								}
							} catch {
								/* 跳过坏行 */
							}
						}
						if (found) {
							const marker = { type: "custom", customType: "pi-deck-tree-rewind", id: "rw" + crypto.randomBytes(4).toString("hex"), parentId: expectedParent, timestamp: new Date().toISOString(), data: { targetUserId: anchorId } };
							const nextContent = [...lines, JSON.stringify(marker)].join("\n") + "\n";
							fs.writeFileSync(sessionFile, nextContent);
							if (PROJECT_SESSION_FILE_PATH && PROJECT_SESSION_FILE_PATH !== sessionFile) {
								try {
									fs.writeFileSync(PROJECT_SESSION_FILE_PATH, nextContent);
								} catch {
									/* 镜像失败忽略 */
								}
							}
							userPrompts.length = userIdx;
							userEntryIds.length = userIdx;
							conversationMessages.length = Math.min(conversationMessages.length, userIdx * 2);
							lastEntryId = marker.id;
							sessionHeaderWritten = true;
						}
					} catch {
						/* 出错时返回 handled 但不写 marker，由宿主 leafId 核验判失败 */
					}
				}
				respond(cmd, { disposition: "handled" });
				return;
			}
			// 先回 success（桌面端据此认为已受理），再异步推流
			respond(cmd, {});
			const text = typeof cmd.message === "string" ? cmd.message : "";
			ensureSessionFile();
			if (text) userPrompts.push(text);
			// Ask 模拟：命中 ASK_* 标记 → 发提问卡片并挂起，等用户回答后再流式。
			// 最长标记优先匹配（ASK_SELECT_NOOPTS 不能先命中前缀 ASK_SELECT）
			const askMarker = Object.keys(ASK_MARKERS)
				.filter((key) => text.includes(key))
				.sort((left, right) => right.length - left.length)[0];
			if (askMarker) {
				emitAsk(askMarker, ASK_MARKERS[askMarker]);
				return;
			}
			// CRASH 模拟（E2E：崩溃后消息编辑/删除场景）：先推一个 chunk 再异常退出，
			// 不发送 agent_end/agent_settled（真实异常中断语义）；桌面端应识别进程退出
			// 并清理 runtime，后续历史操作走「无 runtime 直接改文件」路径。
			if (text.includes("CRASH")) {
				streaming = true;
				emit({ type: "agent_start" });
				emit({
					type: "message_start",
					message: { role: "assistant", content: [{ type: "text", text: "" }] },
				});
				setTimeout(() => {
					emit({
						type: "message_update",
						message: { role: "assistant", content: [{ type: "text", text: "崩溃前最后输出" }] },
						assistantMessageEvent: { type: "text_delta", delta: "崩溃前最后输出" },
					});
					// 留出一整帧 IPC/renderer 处理窗口，确保最后一个崩溃前 chunk 可观测。
					setTimeout(() => process.exit(1), 250);
				}, 80);
				return;
			}
			// PiDeck #262：前台子代理 started/completed widget 帧重放。
			// 放在 streaming 排队判断之前——终态帧由第二条 prompt（..._DONE）触发。
			if (text.includes(SUBAGENT_FG_MARKER)) {
				subagentReplay = subagentReplay ?? createSubagentReplay();
				if (text.includes(`${SUBAGENT_FG_MARKER}_DONE`)) {
					subagentReplay.completed();
					finishSubagentReplayRun(text);
				} else {
					beginSubagentReplayRun();
					subagentReplay.started();
				}
				return;
			}
			if (text.includes("RETRY_OK") || text.includes("RETRY_FAIL")) {
				simulateRetry(text);
				return;
			}
			// 只认开头：子会话简报会引用父会话标题（也含这个标记），不能让子会话再开一次
			if (text.startsWith("LINKED_START") && !streaming) {
				void runLinkedStart(text);
				return;
			}
			if (streaming) {
				// 真实 pi：流式中 prompt 带 streamingBehavior=steer 时入 steeringQueue，
				// 由当前 run 的工具循环结束后 drain 并同 run 内投递；不带时按旧顺序排队。
				pendingPrompts.push({ text, streamingBehavior: cmd.streamingBehavior });
			} else {
				startStream(text);
			}
			return;
		}
		case "compact":
			// prompt 含 NOTHING 时走失败路径：success:false + "nothing to compact"，
			// 桌面端映射 app.compactNothingToDo 友好 toast（#113 3.2-7）。
			if (typeof cmd.prompt === "string" && cmd.prompt.includes("NOTHING")) {
				respondFail(cmd, "nothing to compact");
				return;
			}
			// 模拟 pi 压缩事件序列：compaction_start → RPC success → compaction_end
			// → agent_settled。桌面端据此 running → 重载消息 → idle；
			// compaction_end 触发 emitRuntimeState，占比下降后压缩按钮禁用。
			emit({ type: "compaction_start", reason: "manual" });
			setTimeout(() => {
				respond(cmd, {});
				contextPercent = 12;
				setTimeout(() => {
					emit({ type: "compaction_end", reason: "manual" });
					emit({ type: "agent_settled" });
				}, 150);
			}, 100);
			return;
		case "get_fork_messages":
			respond(cmd, {
				messages: userPrompts.map((text, i) => ({ entryId: userEntryIds[i], text })),
			});
			return;
		case "fork": {
			const index = userEntryIds.indexOf(cmd.entryId);
			const found = index >= 0 ? userPrompts[index] : undefined;
			// 仿真真实 pi 的 fork：从锚点截出新会话文件（旧文件保持不动）+ 进程切到新会话，
			// 之后的 get_state 必须报新 sessionFile/sessionId——桌面端 replaceLiveSession
			// 靠它推导 targetSessionId 才做尾部替换。只回 text 不切会话时，桌面端会在原会话里
			// 直接重发同一条 prompt，时间线出现两遍（e2e resend「不产生重复」用例因此恒红）。
			if (index >= 0 && sessionFile) {
				try {
					const newId = "mock-" + crypto.randomBytes(5).toString("hex");
					const newPath = path.join(path.dirname(sessionFile), newId + ".jsonl");
					const lines = fs.readFileSync(sessionFile, "utf8").split("\n").filter(Boolean);
					let cut = -1;
					for (let i = 0; i < lines.length; i++) {
						try {
							if (JSON.parse(lines[i]).id === cmd.entryId) {
								cut = i;
								break;
							}
						} catch {
							/* 跳过坏行 */
						}
					}
					// 真实 pi 的 fork 默认 position:"before"（agent-session-runtime.js）：
					// 新会话的 leaf 是锚点的**父节点**，锚点这条 user 消息本身不进分支，
					// 它的文本由 RPC 回给客户端去重发。旧实现 slice(0, cut + 1) 把锚点也留了下来，
					// 于是重发/编辑后新分支里「旧消息 + 重发的新消息」并存（时间线出现两份）。
					const keepCount = cut > 0 ? cut : 0;
					const kept = keepCount > 0 ? lines.slice(0, keepCount).join("\n") + "\n" : "";
					fs.writeFileSync(newPath, kept);
					let newLeafId = null;
					for (let i = keepCount - 1; i >= 0; i -= 1) {
						try {
							const keptEntry = JSON.parse(lines[i]);
							if (keptEntry.type !== "deleted" && typeof keptEntry.id === "string") {
								newLeafId = keptEntry.id;
								break;
							}
						} catch {
							/* 跳过坏行 */
						}
					}
					// 内存态随 fork 截断：锚点（含）之后全部丢弃
					userPrompts.length = index;
					userEntryIds.length = index;
					conversationMessages.length = Math.min(conversationMessages.length, index * 2);
					sessionFile = newPath;
					sessionId = newId;
					sessionHeaderWritten = keepCount > 0;
					lastEntryId = newLeafId;
					const projectMirror = path.join(PROJECT_SESSIONS_DIR, newId + ".jsonl");
					try {
						fs.mkdirSync(PROJECT_SESSIONS_DIR, { recursive: true });
						fs.writeFileSync(projectMirror, kept);
						PROJECT_SESSION_FILE_PATH = projectMirror;
					} catch {
						/* 镜像写失败不影响 runtime 语义 */
					}
				} catch {
					/* 落盘失败时退回「只回 text」，由用例自己暴露 */
				}
			}
			// 桌面端读取 result.text 预填回输入框；cancelled 为空对象语义
			respond(cmd, { text: found ?? "" });
			return;
		}
		case "clone": {
			// 仿真真实 pi 的 clone（runtimeHost.fork(leafId, { position: "at" })）：全量复制当前分支
			// 到新会话文件 + 新 sessionId，进程切到新会话；不截断内存消息、不返回 prompt 文本
			// （桌面端 AI 回复栏「最后一轮分叉」走 clone 时要求输入框留空）。
			if (sessionFile) {
				try {
					const newId = "mock-" + crypto.randomBytes(5).toString("hex");
					const newPath = path.join(path.dirname(sessionFile), newId + ".jsonl");
					const lines = fs.readFileSync(sessionFile, "utf8").split("\n").filter(Boolean);
					const kept = lines.length > 0 ? lines.join("\n") + "\n" : "";
					fs.writeFileSync(newPath, kept);
					let newLeafId = null;
					for (let i = lines.length - 1; i >= 0; i--) {
						try {
							const keptEntry = JSON.parse(lines[i]);
							if (keptEntry.type !== "deleted" && typeof keptEntry.id === "string") {
								newLeafId = keptEntry.id;
								break;
							}
						} catch {
							/* 跳过坏行 */
						}
					}
					sessionFile = newPath;
					sessionId = newId;
					sessionHeaderWritten = lines.length > 0;
					lastEntryId = newLeafId;
					const projectMirror = path.join(PROJECT_SESSIONS_DIR, newId + ".jsonl");
					try {
						fs.mkdirSync(PROJECT_SESSIONS_DIR, { recursive: true });
						fs.writeFileSync(projectMirror, kept);
						PROJECT_SESSION_FILE_PATH = projectMirror;
					} catch {
						/* 镜像写失败不影响 runtime 语义 */
					}
				} catch {
					/* 落盘失败时保持原 sessionFile，由上层 identity 校验暴露 */
				}
			}
			respond(cmd, { cancelled: false });
			return;
		}
		case "clear_queue":
			respond(cmd, { cleared: true });
			return;
		case "abort":
			respond(cmd, {});
			pendingPrompts.length = 0;
			streaming = false;
			stopStream(true);
			return;
		default:
			// set_model / set_thinking_level / cycle_* / set_session_name /
			// compact / bash / export_html / clone / fork / switch_session ...
			respond(cmd, {});
	}
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
	const trimmed = line.trim();
	if (!trimmed) return;
	let cmd;
	try {
		cmd = JSON.parse(trimmed);
	} catch {
		return; // 非 JSON 输入直接忽略（桌面端也只记录 protocol-error）
	}
	try {
		const parsed = JSON.parse(trimmed);
		// 桌面端发送的 Ask 回答（extension_ui_response 协议）
		if (parsed && parsed.type === "extension_ui_response") {
			handleAskResponse(parsed);
			return;
		}
		log("<", cmd);
		handleCommand(parsed);
	} catch (error) {
		// 命令处理异常不能击穿进程：桌面端依赖进程存活性判断
		send({
			type: "response",
			id: cmd.id,
			command: cmd.type,
			success: false,
			error: error instanceof Error ? error.message : String(error),
		});
	}
});

// 保持进程存活；父进程杀死时自然退出
process.stdin.on("end", () => process.exit(0));
