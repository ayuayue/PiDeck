/**
 * 文件图标与类型标签门面模块。
 * 图标渲染统一走 <FileTypeIcon>（内置 A Material / B Catppuccin / C Symbols + 第三方导入包，官方 manifest 驱动）。
 */
export { FileTypeIcon } from "./fileIconTheme/FileTypeIcon";
export type { FileTypeIconProps } from "./fileIconTheme/FileTypeIcon";

export function getFileTypeLabel(fileName: string): string {
	const base = fileName.split("/").pop()?.split("\\").pop() ?? fileName;
	const normalizedBase = base.toLowerCase();
	const special: Record<string, string> = {
		"package.json": "npm",
		"tsconfig.json": "TS Config",
		dockerfile: "Docker",
		"readme.md": "README",
		license: "LICENSE",
		".gitignore": "Git",
		".env": "ENV",
	};
	if (normalizedBase in special) return special[normalizedBase];

	const dot = base.lastIndexOf(".");
	if (dot <= 0 || dot === base.length - 1) return "FILE";
	const ext = base.slice(dot).toLowerCase();
	const labels: Record<string, string> = {
		".ts": "TypeScript",
		".tsx": "React TSX",
		".js": "JavaScript",
		".jsx": "React JSX",
		".css": "CSS",
		".scss": "SCSS",
		".html": "HTML",
		".md": "Markdown",
		".json": "JSON",
		".yaml": "YAML",
		".yml": "YAML",
		".py": "Python",
		".go": "Go",
		".rs": "Rust",
		".java": "Java",
		".rb": "Ruby",
		".php": "PHP",
		".sh": "Shell",
		".sql": "SQL",
		".svg": "SVG",
		".xml": "XML",
		".png": "PNG",
		".jpg": "JPEG",
		".gif": "GIF",
		".mp4": "MP4",
		".mp3": "MP3",
		".zip": "ZIP",
		".ttf": "TTF",
		".woff2": "WOFF2",
	};
	return labels[ext] ?? ext.slice(1).toUpperCase();
}
