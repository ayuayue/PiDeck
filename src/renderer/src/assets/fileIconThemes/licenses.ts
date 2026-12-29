/**
 * 内置文件图标主题上游许可证原文（MIT 合规），供设置页「查看许可」弹窗独立按需读取。
 */
import materialLicense from "./material.LICENSE.txt?raw";
import catppuccinLicense from "./catppuccin.LICENSE.txt?raw";
import symbolsLicense from "./symbols.LICENSE.txt?raw";
import type { BuiltinFileIconThemeId } from "../../../../shared/types/fileIconTheme";

export const BUILTIN_ICON_THEME_LICENSES: Array<{ id: BuiltinFileIconThemeId; label: string; text: string }> = [
	{ id: "material", label: "Material Icon Theme", text: materialLicense },
	{ id: "catppuccin", label: "Catppuccin Icons", text: catppuccinLicense },
	{ id: "symbols", label: "Symbols", text: symbolsLicense },
];
