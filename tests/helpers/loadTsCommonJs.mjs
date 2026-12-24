import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import vm from "node:vm";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);

function resolveLocalModule(fromFile, specifier) {
	const base = resolve(dirname(fromFile), specifier);
	// Locale-qualified modules such as rendererCopy.en-US still need TypeScript
	// extension resolution; only actual JS/TS suffixes are terminal paths.
	const candidates = /\.(?:[cm]?[jt]sx?)$/i.test(base) ? [base] : [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, resolve(base, "index.ts"), resolve(base, "index.tsx"), resolve(base, "index.js")];
	const match = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
	if (!match) {
		throw new Error(`Cannot resolve local test module ${specifier} from ${fromFile}`);
	}
	return match;
}

/**
 * Load the production TypeScript dependency graph in a CommonJS VM for Node tests.
 * This keeps tests independent from bundler-only extension resolution without asking
 * production imports to change solely for the test runner.
 */
export function loadTsCommonJs(filePath, options = {}) {
	const cache = new Map();
	const stubs = options.stubs ?? {};
	// 可选源码改写（如把打包器专用的 `import.meta.url` 换成固定基准）：vm 脚本模式不支持 import.meta。
	const rewriteSource = options.rewriteSource;

	function load(resolvedPath) {
		const absolutePath = resolve(resolvedPath);
		if (cache.has(absolutePath)) return cache.get(absolutePath).exports;

		const source = readFileSync(absolutePath, "utf8");
		const output = ts.transpileModule(rewriteSource ? rewriteSource(source, absolutePath) : source, {
			compilerOptions: {
				module: ts.ModuleKind.CommonJS,
				target: ts.ScriptTarget.ES2022,
				esModuleInterop: true,
				jsx: ts.JsxEmit.ReactJSX,
			},
			// `.mjs` 文件被 TS 当作 ESM，transpileModule 会保留 import 语句，vm 里就不是
			// 模块而直接 SyntaxError。按 .ts 命名才能强制降级成 CommonJS（生产由打包器
			// 处理，这里只为测试能同步 require 生产依赖图）。
			fileName: /\.mjs$/i.test(absolutePath) ? absolutePath.replace(/\.mjs$/i, ".ts") : absolutePath,
		}).outputText;
		const module = { exports: {} };
		cache.set(absolutePath, module);

		const localRequire = (specifier) => {
			if (Object.hasOwn(stubs, specifier)) return stubs[specifier];
			// electron-vite emits a bundled worker path; Node 24 can run the same TS entry directly.
			if (specifier.endsWith("?modulePath")) return resolveLocalModule(absolutePath, specifier.slice(0, -"?modulePath".length));
			if (specifier.startsWith(".") || specifier.startsWith("/")) {
				return load(resolveLocalModule(absolutePath, specifier));
			}
			// renderer 的 bundler 别名（electron.vite.config.ts 的 resolve.alias）：ui-shadcn 原语
			// 统一写 `@/lib/utils`，Node 解析不到，也不该为测试去改生产 import。
			for (const [prefix, root] of [
				["@renderer/", "src/renderer/src/"],
				["@shared/", "src/shared/"],
				["@/", "src/renderer/src/"],
			]) {
				if (!specifier.startsWith(prefix)) continue;
				// resolveLocalModule 以「调用方（生产文件）」的目录名为基准，这里用 cwd 下的假文件充当它。
				const aliased = resolveLocalModule(resolve(process.cwd(), "index.js"), root + specifier.slice(prefix.length));
				if (aliased) return load(aliased);
			}
			// 项目根相对导入（"src/shared/..."，bundler root 语义）：node 解析不到、
			// 也不是包名。npm test 以项目根为 cwd，先按项目根解析本地 TS 文件；
			// 解析不到（node_modules 包）再回退 npm require。
			let rootResolved;
			try {
				rootResolved = resolveLocalModule(process.cwd(), specifier);
			} catch {
				rootResolved = null;
			}
			if (rootResolved) return load(rootResolved);
			return nodeRequire(specifier);
		};

		vm.runInNewContext(
			output,
			{
				module,
				exports: module.exports,
				require: localRequire,
				__filename: absolutePath,
				__dirname: dirname(absolutePath),
				console,
				process,
				Buffer,
				URL,
				URLSearchParams,
				TextDecoder,
				TextEncoder,
				AbortController,
				AbortSignal,
				setTimeout,
				clearTimeout,
				setInterval,
				clearInterval,
				setImmediate,
				clearImmediate,
				queueMicrotask,
				crypto: globalThis.crypto,
				// Node 自带的标准全局，vm 沙箱不会自动继承；shared/htmlPreview.ts 的 base64url 需要
				btoa: globalThis.btoa,
				atob: globalThis.atob,
				// Node 17+ 的深拷贝标准 API：同样是宿主全局，vm 沙箱不继承。不加这行，
				// 任何用 structuredClone 的生产模块在测试里直接 ReferenceError——而它正是
				// JSON.parse(JSON.stringify()) 的正确替代（保留 Date/Map/Set/undefined）。
				structuredClone: globalThis.structuredClone,
				// 构建期 define（electron.vite.config.ts）在沙箱里同样是编译期常量：
				// 不给默认值，任何 import 到 deepLinkScheme / channelIdentity / buildIdentity 的生产模块
				// 都会在求值时整片 ReferenceError。默认 stable 通道 + 非发布构建；测 dev 通道 /
				// 发布构建的用例经 options.globals 覆盖（见 tests/channelIdentity.test.mjs、tests/buildOrigin.test.mjs）。
				__PIDECK_DEV_BUILD__: false,
				__PIDECK_RELEASE_BUILD__: false,
				// vm 是独立的 realm：不给宿主 Error，模块抛的 Error 在测试里 instanceof 失败、
				// assert.rejects(promise, ErrorClass) 一律失配（hostPluginScaffold 踩过）。
				Error,
				TypeError,
				RangeError,
				SyntaxError,
				...options.globals,
			},
			{ filename: absolutePath },
		);
		return module.exports;
	}

	return load(filePath);
}
