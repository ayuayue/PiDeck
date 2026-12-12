const fs = require("fs");
const src = fs.readFileSync("scripts/turn-index-check.cjs", "utf8");
const cut = src.indexOf("\tconst steps = [];");
const head = src.slice(0, cut);
const tail = [
	"",
	'\tconst panel = win.locator(".session-outline-panel input").first();',
	"\tconst bounds = [];",
	'\tconst totalText = await win.locator(".session-outline-panel").first().innerText().catch(() => "");',
	"\tconst totalMatch = /(\\d+)\\s*条/.exec(totalText);",
	"\tconst lastTurn = totalMatch ? Number(totalMatch[1]) : undefined;",
	"\tfor (const target of [1, lastTurn]) {",
	"\t\tif (!target) continue;",
	"\t\tawait win.mouse.move(box.x + box.width - 8, box.y + box.height / 2);",
	"\t\tawait win.waitForTimeout(600);",
	"\t\tawait rail.nth(0).click({ force: true }).catch(() => {});",
	"\t\tawait win.waitForTimeout(800);",
	"\t\tawait panel.click();",
	'\t\tawait panel.press("Control+a");',
	"\t\tawait panel.pressSequentially(String(target), { delay: 30 });",
	'\t\tawait panel.press("Enter");',
	"\t\tawait win.waitForTimeout(4000);",
	"\t\tconst r = await read();",
	"\t\tbounds.push({ target, turns: r.turns, ok: r.turns.includes(target), h: r.h });",
	"\t}",
	'\tconsole.log("[T] bounds=" + JSON.stringify(bounds));',
	"\tawait app.close();",
	'})().catch((e) => console.log("[T] ERR " + e.message));',
	"",
].join("\n");
fs.writeFileSync("scripts/turn-bounds-check.cjs", head + tail);
console.log("written");
