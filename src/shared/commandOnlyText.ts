/**
 * 判定「这条用户消息是不是纯斜杠命令」。
 *
 * 为什么放在 shared 而不是渲染层：刻度有两个来源——会话里已加载的消息（渲染层
 * buildOutline）和主进程的索引目录（readSessionOutline）。两侧收的集合必须同源，
 * 否则界面上仍然会冒出纯命令刻度：实测只改渲染层时 e2e 刻度数 7 根一根没少，
 * 因为命令是从目录那一侧进来的。规则写在一处，两边都调用它。
 *
 * 判据：整段只有一行、以 /命令 开头、且命令名之后只跟 ASCII 参数（resume / advance
 * / on / off 这类）。带正文的「/goal 任务：证明考拉兹猜想」不算——它有内容可作标题。
 */
export function isCommandOnlyText(text: string): boolean {
	const nonEmpty = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	if (nonEmpty.length !== 1) return false;
	return /^\/[A-Za-z][\w-]*(?:\s+[A-Za-z0-9_.:-]+)*\s*$/.test(nonEmpty[0]!);
}
