import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { BUNDLED_CHINESE_LANGUAGE_FILE, localizeInnoScript, resolveChineseLanguageFile } from "./installer-languages.mjs";

const base = '[Setup]\nAppName=PiDeck\n\n[Tasks]\nName: "desktopicon"; Description: "{cm:CreateDesktopIcon}"\n\n[Run]\nFilename: "{app}\\PiDeck.exe"; Description: "{cm:LaunchProgram,PiDeck}"\n';
const english = 'Name: "english"; MessagesFile: "compiler:Default.isl"';
const chinese = 'Name: "chinesesimplified"; MessagesFile: "compiler:Languages\\ChineseSimplified.isl"';

test("adds english and simplified chinese with a visible language selector and saved preference", () => {
	const output = localizeInnoScript(base);
	for (const value of [english, chinese, "ShowLanguageDialog=yes", "LanguageDetectionMethod=uilanguage", "UsePreviousLanguage=yes"]) {
		assert.ok(output.includes(value), value);
	}
	assert.ok(output.endsWith(base.slice(base.indexOf("[Tasks]"))));
});

test("conversion is idempotent for lf, crlf, bom and absent final newline", () => {
	for (const newline of ["\n", "\r\n"]) {
		for (const bom of ["", "\uFEFF"]) {
			for (const trailing of [true, false]) {
				const source = bom + (trailing ? base : base.trimEnd()).replaceAll("\n", newline);
				const output = localizeInnoScript(source);
				assert.equal(localizeInnoScript(output), output);
				assert.equal(output.startsWith("\uFEFF"), Boolean(bom));
				assert.equal(output.endsWith(newline), trailing);
				if (newline === "\r\n") assert.ok(!/(?<!\r)\n/u.test(output));
			}
		}
	}
});

test("repeated mixed-case sections receive each required language and managed directive only once", () => {
	const source = `[sEtUp]\nShowLanguageDialog=no\n[Setup] ; second block\nShowLanguageDialog=auto\nAppId=custom.id\n[Languages]\n${english}\n[LANGUAGES]\n${english}\n${chinese}\n${chinese}\n`;
	const output = localizeInnoScript(source);
	assert.equal(output.match(/ShowLanguageDialog=/gu)?.length, 1);
	assert.equal(output.match(/Name: "english"/gu)?.length, 1);
	assert.equal(output.match(/Name: "chinesesimplified"/gu)?.length, 1);
	assert.ok(output.includes("AppId=custom.id"));
	assert.ok(output.includes("[Setup] ; second block"));
	assert.equal(localizeInnoScript(output), output);
});

test("preserves custom setup values, language resources, extra languages, messages and uninstall code", () => {
	const customEnglish = 'MessagesFile: "C:\\custom;Name: french\\English.isl"; Name: "English"; LicenseFile: "license.txt"';
	const customChinese = 'Name: ChineseSimplified; MessagesFile: "custom-chinese.isl"; InfoBeforeFile: "welcome.txt"';
	const code = "[Code]\nprocedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);\nbegin\n  Log('ShowLanguageDialog=no');\nend;\n";
	const source = `[Setup]\nAppName=Custom\nPrivilegesRequired=lowest\nUninstallDisplayName=Custom removal\nLanguageDetectionMethod=locale\nUsePreviousLanguage=no\n; ShowLanguageDialog=no\n[Languages]\n; ${english}\n${customEnglish}\n${customChinese}\nName: "german"; MessagesFile: "compiler:Languages\\German.isl"\n[CustomMessages]\nenglish.Greeting=Hello\nchinesesimplified.Greeting=你好\n${code}`;
	const output = localizeInnoScript(source);
	for (const value of [customEnglish, customChinese, "AppName=Custom", "PrivilegesRequired=lowest", "UninstallDisplayName=Custom removal", "LanguageDetectionMethod=locale", "UsePreviousLanguage=no", "; ShowLanguageDialog=no", "Name: \"german\"", "chinesesimplified.Greeting=你好"]) {
		assert.ok(output.includes(value), value);
	}
	assert.ok(output.endsWith(code));
	assert.equal(localizeInnoScript(output), output);
	assert.ok(!output.includes(chinese));
});

test("comments and quoted parameter contents do not masquerade as language declarations", () => {
	const source = `[Setup]\nAppName=PiDeck\n[Languages]\n; ${english}\nMessagesFile: "custom; Name: english; say \"\"hello\"\".isl"; Name: "german"\n`;
	const output = localizeInnoScript(source);
	assert.ok(output.includes(`\n${english}\n`));
	assert.ok(output.includes(chinese));
	assert.ok(output.includes('Name: "german"'));
});

test("normalizes only known desktop task and app launch descriptions, preserving custom entries", () => {
	const task = 'Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional icons:"; Flags: unchecked';
	const run = 'Filename: "{app}\\PiDeck.exe"; Description: "Launch PiDeck"; Flags: nowait postinstall skipifsilent';
	const custom = 'Name: "custom"; Description: "Create a desktop shortcut"; GroupDescription: "Additional icons:"';
	const otherExecutable = 'Filename: "{app}\\Other.exe"; Description: "Launch PiDeck"';
	const customRun = 'Filename: "{app}\\PiDeck.exe"; Description: "Open a custom; workspace"';
	const source = `[Setup]\nAppName=PiDeck\n[Tasks]\n${task}\n${custom}\n[Run]\n${run}\n${otherExecutable}\n${customRun}\n`;
	const output = localizeInnoScript(source);
	assert.ok(output.includes('Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked'));
	assert.ok(output.includes('Description: "{cm:LaunchProgram,PiDeck}"; Flags: nowait postinstall skipifsilent'));
	for (const line of [custom, otherExecutable, customRun]) assert.ok(output.includes(line));
	assert.equal(localizeInnoScript(output), output);
});

test("known accented desktop label and spaced app names use standard custom messages", () => {
	const source = '[Setup]\nAppName=PiDeck NSH\n[Tasks]\nName: desktopicon; Description: "Create a &desktop shortcut"; GroupDescription: "Additional shortcuts:"\n[Run]\nFilename: "{app}\\PiDeck NSH.exe"; Description: "Run PiDeck NSH"\n';
	const output = localizeInnoScript(source);
	assert.ok(output.includes('Description: "{cm:CreateDesktopIcon}"'));
	assert.ok(output.includes('Description: "{cm:LaunchProgram,PiDeck NSH}"'));
	assert.equal(localizeInnoScript(output), output);
});

test("supports explicit local resource paths including spaces and unicode", () => {
	const file = "C:\\构建 资源\\ChineseSimplified.isl";
	const output = localizeInnoScript(base, file);
	assert.ok(output.includes(`MessagesFile: "${file}"`));
	assert.equal(localizeInnoScript(output, file), output);
});

test("rejects missing setup and invalid resource paths without returning a partial script", () => {
	assert.throws(() => localizeInnoScript("[Files]\nSource: app\n"), /missing \[Setup\]/u);
	assert.throws(() => localizeInnoScript(null), TypeError);
	for (const path of ["", null, 'bad"path', "bad\npath", "bad\rpath", "bad\0path"]) {
		assert.throws(() => localizeInnoScript(base, path), /Invalid Inno/u);
	}
});

test("resolves installed language files next to the selected compiler, including unofficial directory", () => {
	for (const relative of ["Languages\\ChineseSimplified.isl", "Languages\\Unofficial\\ChineseSimplified.isl"]) {
		const file = win32.join("C:\\Inno Setup 6", relative);
		assert.equal(resolveChineseLanguageFile("C:\\Inno Setup 6\\ISCC.exe", { exists: (candidate) => candidate === file }), file);
	}
});

test("explicit local override takes precedence and invalid overrides fail instead of silently falling back", () => {
	const file = "D:\\资源\\ChineseSimplified.isl";
	assert.equal(resolveChineseLanguageFile("C:\\Inno\\ISCC.exe", { override: file, exists: () => true }), file);
	for (const override of ["relative.isl", "C:\\missing.isl"]) {
		assert.throws(() => resolveChineseLanguageFile("C:\\Inno\\ISCC.exe", { override, exists: () => false }), /INNO_CHINESE_LANGUAGE_FILE/u);
	}
	assert.throws(() => resolveChineseLanguageFile("C:\\Inno\\ISCC.exe", { exists: () => false }), /ChineseSimplified\.isl.*不会联网下载/u);
});

test("bundled translation is the default even if the compiler already has chinese installed", () => {
	assert.equal(resolveChineseLanguageFile("C:\\Inno\\ISCC.exe", { exists: () => true }), BUNDLED_CHINESE_LANGUAGE_FILE);
	assert.ok(existsSync(resolveChineseLanguageFile("C:\\missing\\ISCC.exe", { exists: existsSync })));
});

function parseLanguageFile(source) {
	const sections = new Map();
	let section;
	for (const rawLine of source.replace(/^\uFEFF/u, "").split(/\r?\n/u)) {
		const line = rawLine.trim();
		if (!line || line.startsWith(";")) continue;
		const header = /^\[([^\]]+)\]$/u.exec(line);
		if (header) {
			assert.ok(!sections.has(header[1]), `duplicate section: ${header[1]}`);
			section = new Map();
			sections.set(header[1], section);
			continue;
		}
		const entry = /^([^=]+)=(.*)$/u.exec(line);
		assert.ok(entry && section, `invalid language entry: ${line}`);
		assert.ok(!section.has(entry[1]), `duplicate message: ${entry[1]}`);
		section.set(entry[1], entry[2]);
	}
	return sections;
}

function messageContract(sections) {
	const entries = [];
	for (const name of ["Messages", "CustomMessages"]) {
		for (const [key, value] of sections.get(name)) {
			entries.push([name, key, (value.match(/%%|%\d+|%[nt]|\[(?:name(?:\/ver)?|gb|mb)\]/gu) || []).sort(), (value.match(/&/gu) || []).length, value === ""]);
		}
	}
	return entries.sort((a, b) => a[0].localeCompare(b[0], "en") || a[1].localeCompare(b[1], "en"));
}

const bundledLanguage = parseLanguageFile(readFileSync(BUNDLED_CHINESE_LANGUAGE_FILE, "utf8"));
// Contract extracted from local Default.isl marked 6.5.0+: section + key +
// placeholder multiset + accelerator count + empty marker, never English prose.
const defaultContractSha256 = "c3f881955ed087d88ee9e834e22c99dea1ff848006c46149c01a19ac7badbff7";

test("bundled translation covers all default messages and preserves every placeholder and accelerator count offline", () => {
	assert.deepEqual([...bundledLanguage.keys()], ["LangOptions", "Messages", "CustomMessages"]);
	assert.deepEqual(Object.fromEntries(bundledLanguage.get("LangOptions")), {
		LanguageName: "简体中文", LanguageID: "$0804", LanguageCodePage: "0",
	});
	assert.equal(bundledLanguage.get("Messages").size, 281);
	assert.equal(bundledLanguage.get("CustomMessages").size, 12);
	const digest = createHash("sha256").update(JSON.stringify(messageContract(bundledLanguage))).digest("hex");
	assert.equal(digest, defaultContractSha256);
	const symbolic = new Set(["ComponentSize1", "ComponentSize2", "UninstallDisplayNameMark", "UninstallDisplayNameMarks"]);
	for (const name of ["Messages", "CustomMessages"]) {
		for (const [key, value] of bundledLanguage.get(name)) {
			if (value && !symbolic.has(key)) assert.match(value, /\p{Script=Han}/u, `${name}.${key} is not translated`);
		}
	}
});

const isccPath = [
	process.env.ISCC_PATH,
	process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs", "Inno Setup 6", "ISCC.exe"),
	"C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
	"C:\\Program Files\\Inno Setup 6\\ISCC.exe",
].find((file) => file && existsSync(file));
const localDefault = isccPath && join(dirname(isccPath), "Default.isl");

test("when installed, local Default.isl independently confirms key and per-message parameter parity", {
	skip: !localDefault || !existsSync(localDefault),
}, () => {
	const expected = messageContract(parseLanguageFile(readFileSync(localDefault, "utf8")));
	assert.deepEqual(messageContract(bundledLanguage), expected);
});

// Exercise the actual packager functions against an in-memory filesystem and
// stubbed build/sign commands: no NSH invocation, certificate access or packaging.
const packager = readFileSync(new URL("./package.mjs", import.meta.url), "utf8");
function windowsFixture({ signed = false, skipInstaller = false, missingScript = false, missingLanguage = false, compilerFails = false, noCompilerOutput = false } = {}) {
	const events = [];
	const stage = "C:\\stage\\windows";
	const setup = win32.join(stage, "PiDeck-setup.exe");
	const iss = win32.join(stage, "PiDeck.iss");
	const files = new Map([
		[win32.join(stage, "PiDeck"), "directory"],
		[win32.join(stage, "PiDeck", "PiDeck.exe"), "app"],
		[win32.join(stage, "PiDeck.zip"), "zip"],
		[setup, "initial single-language setup"],
	]);
	if (!missingScript) files.set(iss, base);
	if (!missingLanguage) files.set(BUNDLED_CHINESE_LANGUAGE_FILE, "bundled language resource");
	const context = {
		APP_NAME: "PiDeck", stageRoot: "C:\\stage", opts: { skipInstaller, version: "1.0.0", arch: "x64" },
		join: win32.join, basename: win32.basename, process: { env: {} }, console: { log() {} },
		existsSync: (file) => files.has(file), statSync: () => ({ isFile: () => true }),
		readFileSync: (file) => files.get(file), writeFileSync: (file, value) => { events.push("write-iss"); files.set(file, value); },
		rmSync: (file) => { events.push("remove-setup"); files.delete(file); },
		runNshPackage: () => events.push("nsh-package"), resolveWindowsCertificate: () => signed ? {} : null,
		findSigntool: () => "signtool", findIscc: () => "C:\\Inno\\ISCC.exe",
		signWindowsFile: (_tool, _cert, file) => events.push(file === setup ? "sign-setup" : "sign-app"),
		recompressWindowsApp: () => events.push("zip-signed-app"), localizeInnoScript, resolveChineseLanguageFile,
		run: (_command, args) => {
			events.push("compile");
			assert.deepEqual(Array.from(args), ["/O.", "PiDeck.iss"]);
			assert.ok(files.get(iss).startsWith("\uFEFF"));
			assert.ok(files.get(iss).includes(english));
			assert.ok(files.get(iss).includes("chinesesimplified"));
			if (compilerFails) throw new Error("compiler failed");
			if (!noCompilerOutput) files.set(setup, "multilingual setup");
		},
		addArtifact: (artifacts, file) => { events.push("artifact"); artifacts.push(file); },
	};
	for (const name of ["compileInnoInstaller", "packageWindows"]) {
		const declaration = packager.match(new RegExp(`function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?\\n\\}`))?.[0];
		assert.ok(declaration, `missing ${name}`);
		runInNewContext(declaration, context);
	}
	return { events, files, setup, run: context.packageWindows };
}

test("rebuilds an existing NSH setup even without a signing certificate", () => {
	const fixture = windowsFixture();
	fixture.run();
	assert.equal(fixture.files.get(fixture.setup), "multilingual setup");
	assert.deepEqual(fixture.events, ["nsh-package", "remove-setup", "write-iss", "compile", "artifact", "artifact"]);
});

test("signed app is embedded before installer compilation and installer signing happens afterwards", () => {
	const fixture = windowsFixture({ signed: true });
	assert.equal(fixture.run().signed, true);
	assert.deepEqual(fixture.events, ["nsh-package", "sign-app", "zip-signed-app", "remove-setup", "write-iss", "compile", "sign-setup", "artifact", "artifact"]);
});

test("skip-installer never reads languages, compiles, signs or exports the initial installer", () => {
	for (const signed of [false, true]) {
		const fixture = windowsFixture({ signed, skipInstaller: true, missingScript: true, missingLanguage: true });
		assert.equal(fixture.run().artifacts.length, 1);
		assert.equal(fixture.files.get(fixture.setup), "initial single-language setup");
		assert.ok(!fixture.events.some((event) => ["compile", "write-iss", "sign-setup", "remove-setup"].includes(event)));
	}
});

test("real iscc compiles a minimal bilingual installer and uninstaller using the bundled translation", { skip: !isccPath }, (t) => {
	const scratch = new URL("../.nsh/", import.meta.url);
	mkdirSync(scratch, { recursive: true });
	const directory = mkdtempSync(join(fileURLToPath(scratch), "installer-language-smoke-"));
	const scriptPath = join(directory, "smoke.iss");
	const resource = BUNDLED_CHINESE_LANGUAGE_FILE.replaceAll("/", "\\");
	const script = [
		"[Setup]", "AppName=PiDeck Installer Language Smoke", "AppVersion=0.0.0",
		"DefaultDirName={localappdata}\\PiDeck Installer Language Smoke", "PrivilegesRequired=lowest",
		"OutputDir=.", "OutputBaseFilename=installer-language-smoke", "Uninstallable=yes",
		"[Tasks]", 'Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"',
		"[Files]", `Source: "${join(dirname(resource), "README.md")}"; DestDir: "{app}"`,
		"[Run]", 'Filename: "{app}\\README.md"; Description: "{cm:LaunchProgram,PiDeck Installer Language Smoke}"; Flags: shellexec postinstall skipifsilent',
	].join("\r\n");
	writeFileSync(scriptPath, "\uFEFF" + localizeInnoScript(script, resource), "utf8");
	const result = spawnSync(isccPath, [scriptPath], { encoding: "utf8", timeout: 60_000 });
	const log = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
	writeFileSync(join(directory, "compile.log"), log, "utf8");
	t.diagnostic(`compiler evidence: ${directory}`);
	assert.ifError(result.error);
	assert.equal(result.status, 0, log);
	assert.doesNotMatch(log, /Warning:/iu);
	assert.ok(existsSync(join(directory, "installer-language-smoke.exe")));
});

test("missing script, missing language, failed compiler or absent compiler output prevents signing and exporting setup", () => {
	for (const [options, error] of [
		[{ missingScript: true }, /NSH 未生成 Inno/u],
		[{ missingLanguage: true }, /ChineseSimplified/u],
		[{ compilerFails: true }, /compiler failed/u],
		[{ noCompilerOutput: true }, /未生成 Windows 安装包/u],
	]) {
		const fixture = windowsFixture({ signed: true, ...options });
		assert.throws(fixture.run, error);
		assert.ok(!fixture.events.includes("sign-setup"));
		assert.ok(!fixture.events.includes("artifact"));
	}
});
