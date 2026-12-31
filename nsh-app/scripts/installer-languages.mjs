import { win32 } from "node:path";
import { fileURLToPath } from "node:url";

export const BUNDLED_CHINESE_LANGUAGE_FILE = fileURLToPath(new URL("../assets/installer/ChineseSimplified.isl", import.meta.url));

function innoParameters(line) {
	if (/^\s*[;#]/u.test(line)) return [];
	const parameters = [];
	let quoted = false;
	let start = 0;
	for (let index = 0; index <= line.length; index++) {
		if (line[index] === '"') {
			if (quoted && line[index + 1] === '"') index++;
			else quoted = !quoted;
		} else if (index === line.length || (line[index] === ";" && !quoted)) {
			const match = /^(\s*([A-Za-z]+)\s*:\s*)(.*?)(\s*)$/u.exec(line.slice(start, index));
			if (match) {
				const raw = match[3];
				parameters.push({
					name: match[2].toLowerCase(),
					value: raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw,
					start: start + match[1].length,
					end: start + match[1].length + raw.length,
				});
			}
			start = index + 1;
		}
	}
	return parameters;
}

function localizeStandardEntries(sections) {
	const appName = sections.filter((section) => section.name === "setup")
		.flatMap((section) => section.lines)
		.map((line) => /^\s*AppName\s*=\s*(.+?)\s*$/iu.exec(line)?.[1])
		.find(Boolean);
	for (const section of sections.filter((section) => ["tasks", "run"].includes(section.name))) {
		section.lines = section.lines.map((line) => {
			const parameters = innoParameters(line);
			const value = (name) => parameters.find((parameter) => parameter.name === name)?.value;
			const replacements = new Map();
			if (section.name === "tasks" && value("name")?.toLowerCase() === "desktopicon") {
				if (["Create a desktop shortcut", "Create a &desktop shortcut"].includes(value("description"))) {
					replacements.set("description", "{cm:CreateDesktopIcon}");
				}
				if (["Additional icons:", "Additional shortcuts:"].includes(value("groupdescription"))) {
					replacements.set("groupdescription", "{cm:AdditionalIcons}");
				}
			}
			if (section.name === "run" && appName && !/[{},]/u.test(appName)
				&& value("filename")?.toLowerCase() === `{app}\\${appName}.exe`.toLowerCase()
				&& [`Launch ${appName}`, `Run ${appName}`].includes(value("description"))) {
				replacements.set("description", `{cm:LaunchProgram,${appName}}`);
			}
			for (const parameter of parameters.toReversed()) {
				if (replacements.has(parameter.name)) {
					line = line.slice(0, parameter.start) + `"${replacements.get(parameter.name).replaceAll('"', '""')}"` + line.slice(parameter.end);
				}
			}
			return line;
		});
	}
}

/** Resolve only local Inno language resources; never download during packaging. */
export function resolveChineseLanguageFile(isccPath, { override, exists }) {
	if (override) {
		if (!win32.isAbsolute(override) || !exists(override)) {
			throw new Error("INNO_CHINESE_LANGUAGE_FILE 必须指向本地已存在的简体中文 .isl 文件（绝对路径）");
		}
		return override;
	}
	if (exists(BUNDLED_CHINESE_LANGUAGE_FILE)) return BUNDLED_CHINESE_LANGUAGE_FILE;
	const compilerDir = win32.dirname(isccPath);
	for (const relative of ["Languages\\ChineseSimplified.isl", "Languages\\Unofficial\\ChineseSimplified.isl"]) {
		const candidate = win32.join(compilerDir, relative);
		if (exists(candidate)) return candidate;
	}
	throw new Error(
		"随包及本地 Inno Setup 均缺少 ChineseSimplified.isl。请恢复 assets/installer/ChineseSimplified.isl，或设置 INNO_CHINESE_LANGUAGE_FILE 为本地绝对路径；打包器不会联网下载。",
	);
}

/**
 * Add installer languages without changing application settings, custom messages,
 * other languages or Pascal code. Inno stores the selected language in its
 * uninstall data, so the uninstaller automatically uses the installation language.
 */
export function localizeInnoScript(source, chineseMessagesFile = "compiler:Languages\\ChineseSimplified.isl") {
	if (typeof source !== "string") throw new TypeError("Inno script must be a string");
	if (typeof chineseMessagesFile !== "string" || !chineseMessagesFile || /["\r\n\0]/u.test(chineseMessagesFile)) {
		throw new Error("Invalid Inno Chinese language file path");
	}
	const bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
	const text = source.slice(bom.length);
	const newline = text.includes("\r\n") ? "\r\n" : "\n";
	const trailingNewline = text.endsWith("\n");
	const lines = text.split(/\r?\n/u);
	if (trailingNewline) lines.pop();
	const sections = [{ name: "", lines: [] }];
	for (const line of lines) {
		const header = /^\s*\[([^\]]+)\]\s*(?:;.*)?$/u.exec(line);
		if (header) sections.push({ name: header[1].trim().toLowerCase(), lines: [line] });
		else sections.at(-1).lines.push(line);
	}
	const setup = sections.find((section) => section.name === "setup");
	if (!setup) throw new Error("Inno script is missing [Setup]");

	// This directive is owned by the multilingual installer. Preserve the user's
	// detection method and previous-language preference when explicitly supplied.
	let showDialog = false;
	const setupKeys = new Set();
	for (const section of sections.filter((section) => section.name === "setup")) {
		section.lines = section.lines.filter((line, index) => {
			if (index === 0) return true;
			const directive = /^\s*([A-Za-z]+)\s*=/u.exec(line)?.[1].toLowerCase();
			if (directive) setupKeys.add(directive);
			if (directive !== "showlanguagedialog") return true;
			if (showDialog) return false;
			showDialog = true;
			return true;
		}).map((line) => /^\s*ShowLanguageDialog\s*=/iu.test(line) ? "ShowLanguageDialog=yes" : line);
	}
	if (!showDialog) setup.lines.push("ShowLanguageDialog=yes");
	if (!setupKeys.has("languagedetectionmethod")) setup.lines.push("LanguageDetectionMethod=uilanguage");
	if (!setupKeys.has("usepreviouslanguage")) setup.lines.push("UsePreviousLanguage=yes");

	let languages = sections.find((section) => section.name === "languages");
	if (!languages) {
		languages = { name: "languages", lines: ["[Languages]"] };
		sections.splice(sections.indexOf(setup) + 1, 0, languages);
	}
	const required = new Map([
		["english", 'Name: "english"; MessagesFile: "compiler:Default.isl"'],
		["chinesesimplified", `Name: "chinesesimplified"; MessagesFile: "${chineseMessagesFile}"`],
	]);
	const seen = new Set();
	for (const section of sections.filter((section) => section.name === "languages")) {
		section.lines = section.lines.filter((line, index) => {
			if (index === 0) return true;
			const key = innoParameters(line).find((parameter) => parameter.name === "name")?.value.toLowerCase();
			if (!required.has(key)) return true;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}
	for (const [name, entry] of required) {
		if (!seen.has(name)) languages.lines.push(entry);
	}
	localizeStandardEntries(sections);
	return bom + sections.flatMap((section) => section.lines).join(newline) + (trailingNewline ? newline : "");
}
