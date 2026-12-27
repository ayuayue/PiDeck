const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");
const { Icns, IcnsImage } = require("@fiahfy/icns");
const pngToIcoModule = require("png-to-ico");
const pngToIco = pngToIcoModule.default ?? pngToIcoModule;

// 经典标仍可由用户选择，保留原始几何。
const svg = fs.readFileSync(path.join(__dirname, "..", "build", "icon.svg"), "utf8");
if (svg.includes("data:image/png")) {
	throw new Error("build/icon.svg must stay a vector mark; do not embed a PNG");
}
if (!svg.includes("165.29 165.29")) {
	throw new Error("build/icon.svg must keep the Pi lettermark geometry");
}

// 安装包和官网固定用 PiDeck 标识；运行时仍可切换两款旧标。
const root = path.join(__dirname, "..");
const pdSvg = fs.readFileSync(path.join(root, "assets/brand/pideck.svg"), "utf8");
const pdLightSvg = fs.readFileSync(path.join(root, "assets/brand/pideck-light.svg"), "utf8");
const piTuiSvg = fs.readFileSync(path.join(__dirname, "..", "build", "icon-pi-tui.svg"), "utf8");
if (piTuiSvg.includes("data:image/png")) {
	throw new Error("build/icon-pi-tui.svg must stay a vector mark; do not embed a PNG");
}
if (!piTuiSvg.includes('viewBox="0 0 4 4"')) {
	throw new Error("build/icon-pi-tui.svg must keep the 4x4 TUI bitmap geometry");
}

const out = path.join(__dirname, "..", "build");
const iconsDir = path.join(out, "icons");
const iconContentRatio = 0.875;
// Apple 图标网格：1024 画布里圆角底板为 824×824。Dock 按画布原样显示，底板更大就会比同排 App 大一圈。
const macContentRatio = 824 / 1024;
const pngSizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const windowsAppIcoSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const windowsTrayIcoSizes = [16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64];

// macOS decodes PNG-backed icp4/icp5 entries as corrupt pixels in Spotlight.
// Use RGB entries with separate alpha masks for the small 1x icons; unlike
// ARGB entries, these preserve straight-alpha PNG pixels without premultiplication.
const icnsSources = [
	[16, "is32"],
	[16, "s8mk"],
	[32, "il32"],
	[32, "l8mk"],
	[32, "ic11"],
	[64, "icp6"],
	[64, "ic12"],
	[128, "ic07"],
	[256, "ic08"],
	[256, "ic13"],
	[512, "ic09"],
	[512, "ic14"],
	[1024, "ic10"],
];

// 小尺寸任务栏与 T2 托盘微章共用逐档整像素网格：横竖直边 100% 落在整像素边界，
// 且每档水平/垂直通道等宽（gap = r - stroke - tip = c - tip - inset - pStem），彻底消除小数缩放发糊。
const PIXEL_BADGE_SPECS = {
	16: { inset: 3, stroke: 2, tip: 2, pStem: 2, rx: 3.5 },
	20: { inset: 3, stroke: 3, tip: 2, pStem: 3, rx: 4.5 },
	24: { inset: 4, stroke: 3, tip: 3, pStem: 3, rx: 5.5 },
	28: { inset: 4, stroke: 4, tip: 3, pStem: 4, rx: 6.5 },
	32: { inset: 5, stroke: 5, tip: 3, pStem: 5, rx: 7.2 },
	36: { inset: 6, stroke: 5, tip: 4, pStem: 5, rx: 8 },
	40: { inset: 6, stroke: 6, tip: 4, pStem: 6, rx: 9 },
	44: { inset: 7, stroke: 6, tip: 5, pStem: 6, rx: 10 },
	48: { inset: 7, stroke: 7, tip: 6, pStem: 7, rx: 11 },
	56: { inset: 9, stroke: 8, tip: 6, pStem: 8, rx: 12.5 },
	64: { inset: 10, stroke: 9, tip: 7, pStem: 9, rx: 14 },
};

const TASKBAR_BADGE_PALETTE = {
	bgTop: "#1C2D3D",
	bgBot: "#0F1923",
	rimTop: "rgba(255,255,255,0.26)",
	rimBot: "rgba(255,255,255,0.08)",
	d: "#FFFFFF",
	p: "#FF7648",
};

const TRAY_LIGHT_BADGE_PALETTE = {
	bgTop: "#1C2D3D",
	bgBot: "#0F1923",
	rimTop: "rgba(0,0,0,0.08)",
	rimBot: "rgba(0,0,0,0.14)",
	d: "#FFFFFF",
	p: "#FF7648",
};

const TRAY_DARK_BADGE_PALETTE = {
	bgTop: "#1C2D3D",
	bgBot: "#0F1923",
	rimTop: "rgba(255,255,255,0.38)",
	rimBot: "rgba(255,255,255,0.22)",
	d: "#FFFFFF",
	p: "#FF7648",
};

function pixelFramedBadgeSvg(size, palette) {
	const spec = PIXEL_BADGE_SPECS[size];
	if (!spec) throw new Error(`Missing pixel badge spec for ${size}px`);
	const center = size / 2;
	const { inset, stroke, tip, pStem, rx } = spec;
	const radius = center - inset;
	const inner = radius - stroke;
	const bottom = size - inset;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${palette.bgTop}"/>
      <stop offset="100%" stop-color="${palette.bgBot}"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${palette.rimTop}"/>
      <stop offset="100%" stop-color="${palette.rimBot}"/>
    </linearGradient>
  </defs>
  <rect width="${size}" height="${size}" rx="${rx}" fill="url(#bg)"/>
  <rect x="0.5" y="0.5" width="${size - 1}" height="${size - 1}" rx="${Math.max(1, rx - 0.5)}" fill="none" stroke="url(#rim)" stroke-width="1"/>
  <path fill="${palette.d}" d="M${inset} ${inset}H${center}a${radius} ${radius} 0 0 1 0 ${2 * radius}h-${tip}v-${stroke}h${tip}a${inner} ${inner} 0 0 0 0 -${2 * inner}H${inset}Z"/>
  <path fill="${palette.p}" d="M${inset} ${center - tip}H${center}a${tip} ${tip} 0 0 1 0 ${2 * tip}H${inset + pStem}V${bottom}H${inset}Z"/>
</svg>`;
}

/** 官网导航栏 24px 透明底裸字标（整像素直边、无底板）。 */
function siteNavMarkSvg(size, { outer, accent }) {
	const center = size / 2;
	const inset = 3;
	const stroke = 4;
	const tip = 3;
	const pStem = 4;
	const radius = center - inset;
	const inner = radius - stroke;
	const bottom = size - inset;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <path fill="${outer}" d="M${inset} ${inset}H${center}a${radius} ${radius} 0 0 1 0 ${2 * radius}h-${tip}v-${stroke}h${tip}a${inner} ${inner} 0 0 0 0 -${2 * inner}H${inset}Z"/>
  <path fill="${accent}" d="M${inset} ${center - tip}H${center}a${tip} ${tip} 0 0 1 0 ${2 * tip}H${inset + pStem}V${bottom}H${inset}Z"/>
</svg>`;
}

/** 渲染圆角图标；Linux 默认保留边距，macOS 传 macContentRatio，Windows 传 1；省略 target 时直接供 ICO 编码。 */
async function renderPng(size, target, sourceSvg = pdSvg, contentRatio = iconContentRatio) {
	let innerSize = Math.max(1, Math.round(size * contentRatio));
	if (innerSize > 1) innerSize -= innerSize % 2;
	const icon = await sharp(Buffer.from(sourceSvg)).resize(innerSize, innerSize).png().toBuffer();

	// Linux 每边 6.25% 留白，macOS 约 9.8%；Windows 直接铺满画布，避免图标比同排软件小一圈。
	const png = await sharp({
		create: {
			width: size,
			height: size,
			channels: 4,
			background: { r: 0, g: 0, b: 0, alpha: 0 },
		},
	})
		.composite([
			{
				input: icon,
				left: Math.floor((size - innerSize) / 2),
				top: Math.floor((size - innerSize) / 2),
			},
		])
		.png()
		.toBuffer();
	if (target) await fs.promises.writeFile(target, png);
	return png;
}

/** 旧版可选标（classic / pi-tui）托盘沿用透明底主体，去掉窗口白底与阴影。 */
async function renderLegacyTrayPng(sourceSvg, target) {
	const traySvg = sourceSvg.replace(/<rect width="(?:1024|16)" height="(?:1024|16)" rx="[^"]+" fill="[^"]+"\/>/, "").replace(' filter="url(#logo-shadow)"', "");
	return renderPng(256, target, traySvg, 1);
}

/** PD 托盘采用 T2 迷你圆角微章：深色托盘提高轮廓护边亮度防止融底。 */
function pdTrayBadgeSvg(dark) {
	if (!dark) return pdSvg;
	return pdSvg.replace("rgba(255,255,255,0.22)", "rgba(255,255,255,0.40)").replace("rgba(255,255,255,0.06)", "rgba(255,255,255,0.20)");
}

async function renderWindowsAppIco() {
	const frames = await Promise.all(
		windowsAppIcoSizes.map((size) => {
			if (size <= 48) {
				return sharp(Buffer.from(pixelFramedBadgeSvg(size, TASKBAR_BADGE_PALETTE)))
					.png()
					.toBuffer();
			}
			return renderPng(size, undefined, pdSvg, 1);
		}),
	);
	return pngToIco(frames);
}

async function writeTrayIco(target, palette) {
	const frames = windowsTrayIcoSizes.map((size) =>
		sharp(Buffer.from(pixelFramedBadgeSvg(size, palette)))
			.png()
			.toBuffer(),
	);
	await fs.promises.writeFile(target, await pngToIco(await Promise.all(frames)));
}

function writeSiteMarks() {
	const site = path.join(root, "docs-site/public");
	fs.writeFileSync(path.join(site, "icon.svg"), pdSvg);
	fs.writeFileSync(path.join(site, "pd-light.svg"), siteNavMarkSvg(24, { outer: "#15222E", accent: "#ED5528" }));
	fs.writeFileSync(path.join(site, "pd-dark.svg"), siteNavMarkSvg(24, { outer: "#FAF8F2", accent: "#FF7648" }));
	// 浏览器标签页采用 T2 紧凑圆角微章，明暗标签页都一眼可辨。
	fs.writeFileSync(path.join(site, "favicon.svg"), pixelFramedBadgeSvg(16, TASKBAR_BADGE_PALETTE));
}

async function writeIcns(target) {
	const icns = new Icns();
	for (const [size, osType] of icnsSources) {
		// 不能复用 build/icons：那套是 Linux 图标，留白比 macOS 小。
		const buffer = await renderPng(size, undefined, pdSvg, macContentRatio);
		icns.append(IcnsImage.fromPNG(buffer, osType));
	}
	await fs.promises.writeFile(target, icns.data);

	const header = await fs.promises.readFile(target, { encoding: null });
	if (header.subarray(0, 4).toString("ascii") !== "icns") {
		throw new Error("generated icon.icns is invalid: missing icns file header");
	}
}

async function main() {
	fs.mkdirSync(iconsDir, { recursive: true });
	fs.writeFileSync(path.join(out, "icon.svg"), svg);

	// electron-builder 在 Linux 下会从 build/icons 读取多尺寸 PNG；
	// Windows 安装包需要 .ico，macOS 需要 .icns。显式生成这些格式，
	// 避免只存在 SVG 时各平台回退到默认 Electron 图标。
	// 这三者都是打包静态图标 → 统一取 PD 底图（renderPng 的 sourceSvg 默认值）。
	await Promise.all(pngSizes.map((size) => renderPng(size, path.join(iconsDir, `${size}x${size}.png`))));

	// Windows 安装包与运行时窗口共用像素对齐多尺寸 ICO，彻底避免 16/24/32px 任务栏二次缩放发糊。
	const ico = await renderWindowsAppIco();
	await fs.promises.writeFile(path.join(out, "icon.ico"), ico);
	await fs.promises.writeFile(path.join(out, "icon-pideck-windows.ico"), ico);
	await writeIcns(path.join(out, "icon.icns"));

	// Linux 直接使用 icons/512x512.png，Windows/macOS 运行时分别匹配 ICO/ICNS。
	await renderPng(256, path.join(out, "icon-pideck-windows.png"), pdSvg, 1);
	await renderPng(512, path.join(out, "icon-pideck-mac.png"), pdSvg, macContentRatio);
	await renderPng(256, path.join(out, "icon-pideck-tray.png"), pdTrayBadgeSvg(false), 1);
	await renderPng(256, path.join(out, "icon-pideck-tray-dark.png"), pdTrayBadgeSvg(true), 1);
	await writeTrayIco(path.join(out, "icon-pideck-tray.ico"), TRAY_LIGHT_BADGE_PALETTE);
	await writeTrayIco(path.join(out, "icon-pideck-tray-dark.ico"), TRAY_DARK_BADGE_PALETTE);
	await renderPng(512, path.join(out, "icon.png"), svg);
	await renderPng(256, path.join(out, "icon-classic-windows.png"), svg, 1);
	// macOS 运行时 Dock 图标与 icns 同占比，避免启动后 setIcon 又变大。
	await renderPng(512, path.join(out, "icon-classic-mac.png"), svg, macContentRatio);
	await renderPng(512, path.join(out, "icon-pi-tui-mac.png"), piTuiSvg, macContentRatio);
	await renderPng(256, path.join(out, "icon-pi-tui.png"), piTuiSvg);
	// Windows 运行时窗口/任务栏同样取消外层留白，避免启动后又缩回 Dock 尺寸。
	await renderPng(256, path.join(out, "icon-pi-tui-windows.png"), piTuiSvg, 1);
	await renderLegacyTrayPng(svg, path.join(out, "icon-classic-tray.png"));
	await renderLegacyTrayPng(svg.replaceAll("#18181b", "#ffffff"), path.join(out, "icon-classic-tray-dark.png"));
	await renderLegacyTrayPng(piTuiSvg, path.join(out, "icon-pi-tui-tray.png"));

	writeSiteMarks();
	const webIcons = path.join(root, "src/renderer/public/icons");
	for (const size of [192, 512]) await renderPng(size, path.join(webIcons, `icon-${size}.png`), pdSvg, 1);
	// 系统自行裁圆角。maskable 内容收进中心直径 80% 的安全圆。
	for (const [name, size, ratio] of [
		["apple-touch-icon.png", 180, 1],
		["maskable-512.png", 512, 0.8],
	]) {
		const png = await renderPng(size, undefined, pdSvg, ratio);
		await sharp(png).flatten({ background: "#15222E" }).png().toFile(path.join(webIcons, name));
	}
	await renderPng(256, path.join(root, "src/renderer/src/assets/brand-mark.png"), pdSvg, 1);
	await renderPng(512, path.join(root, "assets/brand/pideck.png"), pdSvg, 1);
	await renderPng(128, path.join(root, "resources/notification-logo.png"), pdSvg, 1);
	console.log("Wrote PiDeck R1 icons, pixel-aligned Windows taskbar/tray ICOs, and legacy runtime icons");
}

// 测试会 require 本文件取渲染函数，只有直接执行时才写 build/。
if (require.main === module) {
	main().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}

module.exports = { macContentRatio, renderPng, windowsAppIcoSizes, windowsTrayIcoSizes };
