import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 极简 React Hook 执行器：直接跑真实生产模块 `useGraphRefFilter`，
 * 不靠正则猜代码长相，验证初始化、分支晚到、手选锁定与换仓重置的真实状态机行为。
 */
function createHookHost() {
	const states = [];
	const refs = [];
	const effects = [];
	let stateCursor = 0;
	let refCursor = 0;
	let effectCursor = 0;

	const reactStub = {
		useState(initial) {
			const idx = stateCursor++;
			if (!(idx in states)) states[idx] = typeof initial === "function" ? initial() : initial;
			const setState = (next) => {
				states[idx] = typeof next === "function" ? next(states[idx]) : next;
			};
			return [states[idx], setState];
		},
		useRef(initial) {
			const idx = refCursor++;
			if (!(idx in refs)) refs[idx] = { current: initial };
			return refs[idx];
		},
		useCallback(fn) {
			return fn;
		},
		useEffect(fn, deps) {
			const idx = effectCursor++;
			const prev = effects[idx];
			const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, i) => !Object.is(d, prev.deps[i]));
			effects[idx] = { fn, deps, dirty: changed };
		},
	};

	const mod = loadTsCommonJs("src/renderer/src/components/app/git/gitGraphFilter.ts", { stubs: { react: reactStub } });

	function render(input) {
		stateCursor = 0;
		refCursor = 0;
		effectCursor = 0;
		const result = mod.useGraphRefFilter(input);
		for (const eff of effects) {
			if (eff.dirty) {
				eff.dirty = false;
				eff.fn();
			}
		}
		// effect 可能触发了 setState，再重渲一次取收敛值
		stateCursor = 0;
		refCursor = 0;
		effectCursor = 0;
		return mod.useGraphRefFilter(input);
	}

	return { ...mod, render };
}

test("initialGraphRef 默认跟随当前本地分支，特殊场景回落「全部」", () => {
	const { initialGraphRef } = loadTsCommonJs("src/renderer/src/components/app/git/gitGraphFilter.ts");
	assert.equal(initialGraphRef("dev", ["dev", "main"]), "dev");
	assert.equal(initialGraphRef(null, ["dev"]), ""); // detached HEAD
	assert.equal(initialGraphRef("dev", []), ""); // 分支列表尚未到达
	assert.equal(initialGraphRef("ghost", ["dev", "main"]), ""); // 不在本地分支列表中
	assert.equal(initialGraphRef("dev", ["dev"], false), ""); // 远端旧 helper 无分支维度
});

test("useGraphRefFilter 跟随晚到的分支信息，用户手选后不再被覆盖，换仓时重新起算", () => {
	const host = createHookHost();

	// 1. 首次挂载分支还没回来 → 暂落「全部」
	let [ref, selectRef] = host.render({ projectId: "p1", currentBranch: null, branches: [] });
	assert.equal(ref, "");

	// 2. 分支信息到达 → 自动对齐到当前分支 dev
	[ref, selectRef] = host.render({ projectId: "p1", currentBranch: "dev", branches: ["dev", "main"] });
	assert.equal(ref, "dev");

	// 3. 用户手选「全部」("") 后，轮询传来新数组引用甚至切分支都不覆盖手选
	selectRef("");
	[ref] = host.render({ projectId: "p1", currentBranch: "dev", branches: ["dev", "main"] });
	assert.equal(ref, "");
	[ref] = host.render({ projectId: "p1", currentBranch: "main", branches: ["main", "dev"] });
	assert.equal(ref, "");

	// 4. 换项目后手选状态清零，按新项目当前分支重新起算
	[ref] = host.render({ projectId: "p2", currentBranch: "release", branches: ["release", "main"] });
	assert.equal(ref, "release");
});
