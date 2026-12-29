import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { scanUiDesignDiscipline } from "./uiDesignDisciplineGuard.mjs";

function withSampleRenderer(files, run) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-ui-discipline-"));
	try {
		for (const [relPath, content] of Object.entries(files)) {
			const abs = join(dir, relPath);
			mkdirSync(dirname(abs), { recursive: true });
			writeFileSync(abs, content, "utf8");
		}
		return run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("全仓 renderer UI 设计纪律零违例（死阴影变量 / 越界圆角 / 字面状态色 / 过淡正文 / contents+ref / web transition-all / 裸 hex / 原生 select）", () => {
	const { definedShadows, violations } = scanUiDesignDiscipline();
	assert.ok(definedShadows.includes("--shadow-composer"), "必须能从 foundation.css 扫到既有阴影变量");
	assert.deepEqual(violations, {
		deadShadowVariables: [],
		arbitraryOrOversizedRadii: [],
		literalStatusColors: [],
		fadedReadableText: [],
		refOnDisplayContents: [],
		webTransitionAll: [],
		unregisteredHexLiterals: [],
		rawNativeSelect: [],
	});
});

test("反例：引用未定义的 --shadow-* 变量必须报错，已定义的放行", () => {
	withSampleRenderer(
		{
			"styles/foundation.css": ":root { --shadow-modal: 0 10px 15px rgba(0,0,0,0.1); }",
			"components/Good.tsx": 'export const Good = () => <div className="shadow-[var(--shadow-modal)]" />;',
			"components/Bad.tsx": 'export const Bad = () => <div className="shadow-[var(--shadow-card)]" />;',
		},
		(rendererRoot) => {
			const { violations } = scanUiDesignDiscipline({ rendererRoot });
			assert.deepEqual(violations.deadShadowVariables, ["components/Bad.tsx: --shadow-card"]);
		},
	);
});

test("反例：越界圆角与字面状态色在自研组件报错，在 DESIGN.md 白名单与 ui-shadcn 内豁免", () => {
	withSampleRenderer(
		{
			"styles/foundation.css": ":root { --shadow-sm: 0 1px 2px rgba(0,0,0,0.05); }",
			"components/ui-shadcn/dialog.tsx": 'export const D = () => <div className="rounded-2xl text-emerald-500" />;',
			"components/Allowed.tsx": 'export const A = () => <div className="rounded-xl rounded-[2px] rounded-[14px] text-success" />;',
			"components/Offender.tsx": 'export const O = () => <div className="rounded-[20px] rounded-2xl bg-amber-500 text-rose-400" />;',
		},
		(rendererRoot) => {
			const { violations } = scanUiDesignDiscipline({ rendererRoot });
			assert.deepEqual(violations.arbitraryOrOversizedRadii, ["components/Offender.tsx: rounded-[20px]", "components/Offender.tsx: rounded-2xl"]);
			assert.deepEqual(violations.literalStatusColors, ["components/Offender.tsx: bg-amber-500, text-rose-400"]);
		},
	);
});

test("反例：可读文本被 text-muted-foreground/50 压淡报错，aria-hidden 装饰图标与分隔点豁免", () => {
	withSampleRenderer(
		{
			"styles/foundation.css": ":root {}",
			"components/Decor.tsx": ["export const Decor = () => (", "  <div>", '    <svg className="text-muted-foreground/50" aria-hidden="true" />', '    <span className="text-muted-foreground/60">·</span>', "  </div>", ");"].join("\n"),
			"components/FadedCopy.tsx": ["export const FadedCopy = () => (", "  <div>", '    <p className="text-muted-foreground/50">辅助说明文字</p>', '    <span className="text-muted-foreground/30" aria-hidden="true" />', "  </div>", ");"].join("\n"),
		},
		(rendererRoot) => {
			const { violations } = scanUiDesignDiscipline({ rendererRoot });
			assert.deepEqual(violations.fadedReadableText, ["components/FadedCopy.tsx:3: text-muted-foreground/50", "components/FadedCopy.tsx:4: text-muted-foreground/30"]);
		},
	);
});

test("反例：display:contents 元素同时挂 ref（clientWidth 恒为 0）与 web transition-all 必须被拦截", () => {
	withSampleRenderer(
		{
			"styles/foundation.css": ":root {}",
			"components/SettingsShell.tsx": 'export const S = ({ layoutRef }) => <div ref={layoutRef} className="contents"><span /></div>;',
			"web/WebHeader.tsx": 'export const W = () => <button className="transition-all">Menu</button>;',
		},
		(rendererRoot) => {
			const { violations } = scanUiDesignDiscipline({ rendererRoot });
			assert.equal(violations.refOnDisplayContents.length, 1);
			assert.match(violations.refOnDisplayContents[0], /^components\/SettingsShell\.tsx:/);
			assert.deepEqual(violations.webTransitionAll, ["web/WebHeader.tsx"]);
		},
	);
});

test("反例：未登记的裸 #hex 颜色报错，已登记豁免文件 / 注释 / URL 片段豁免", () => {
	withSampleRenderer(
		{
			"styles/foundation.css": ":root {}",
			"components/Brand.tsx": 'export const Brand = () => <div className="bg-[#3370FF]" />;',
			"components/CommentOnly.tsx": ["// legacy #ff00aa color note", "/* block #123456 comment */", 'export const Ok = () => <a href="https://example.com/docs">ok</a>;'].join("\n"),
			"components/BadHex.tsx": ['export const BadHex = () => <div className="text-[#ed5528]" />;', 'export const BadShort = () => <span style={{ color: "#abc" }} />;'].join("\n"),
		},
		(rendererRoot) => {
			const { violations } = scanUiDesignDiscipline({
				rendererRoot,
				ignoreFiles: ["src/renderer/src/components/Brand.tsx"],
			});
			assert.deepEqual(violations.unregisteredHexLiterals, ["components/BadHex.tsx:1: #ed5528", "components/BadHex.tsx:2: #abc"]);
		},
	);
});

test("反例：桌面自研 TSX 的原生 <select> 报错，注释 / ui-shadcn / web 豁免", () => {
	withSampleRenderer(
		{
			"styles/foundation.css": ":root {}",
			"components/ui-shadcn/select.tsx": "export const S = () => <select />;",
			"web/WebSelect.tsx": "export const W = () => <select />;",
			"components/CommentSelect.tsx": "// replace <select> later\nexport const C = () => <div />;",
			"components/BadSelect.tsx": 'export const B = () => <select className="h-9"><option value="a">A</option></select>;',
		},
		(rendererRoot) => {
			const { violations } = scanUiDesignDiscipline({ rendererRoot });
			assert.deepEqual(violations.rawNativeSelect, ["components/BadSelect.tsx:1: <select>"]);
		},
	);
});
