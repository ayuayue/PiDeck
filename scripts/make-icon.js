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

/** 托盘沿用同一份主体几何，但不应把窗口的圆角底板和阴影带进 16px 图标。 */
async function renderTrayPng(sourceSvg, target) {
	const traySvg = sourceSvg.replace(/<rect width="(?:1024|16)" height="(?:1024|16)" rx="[^"]+" fill="[^"]+"\/>/, "").replace(' filter="url(#logo-shadow)"', "");
	return renderPng(256, target, traySvg, 1);
}

// 托盘与官网共用小尺寸字标。直边对齐整像素，圆弧保留抗锯齿。
function markColors(sourceSvg) {
	const [outer, accent] = Array.from(sourceSvg.matchAll(/<path fill="(#[a-f0-9]+)"/gi), (match) => match[1]);
	if (!outer || !accent) throw new Error("Missing PD mark colors");
	return { outer, accent };
}

function smallMarkSvg(size, { outer, accent }, style = "") {
	const center = size / 2;
	const inset = Math.round(size * 0.09);
	const radius = center - inset;
	const stroke = Math.round(radius * 0.46);
	const inner = radius - stroke;
	const tip = Math.round(radius * 0.31);
	const bottom = size - inset;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${style}
  <path fill="${outer}" d="M${inset} ${inset}H${center}a${radius} ${radius} 0 0 1 0 ${2 * radius}h-${tip}v-${stroke}h${tip}a${inner} ${inner} 0 0 0 0 -${2 * inner}H${inset}Z"/>
  <path fill="${accent}" d="M${inset} ${center - tip}H${center}a${tip} ${tip} 0 0 1 0 ${2 * tip}H${inset + stroke}V${bottom}H${inset}Z"/>
</svg>`;
}

async function writeTrayIco(target, sourceSvg) {
	const colors = markColors(sourceSvg);
	const frames = [16, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64].map((size) =>
		sharp(Buffer.from(smallMarkSvg(size, colors)))
			.png()
			.toBuffer(),
	);
	await fs.promises.writeFile(target, await pngToIco(await Promise.all(frames)));
}

function writeSiteMarks() {
	const site = path.join(root, "docs-site/public");
	const light = markColors(pdLightSvg);
	const dark = markColors(pdSvg);
	fs.writeFileSync(path.join(site, "icon.svg"), pdSvg);
	fs.writeFileSync(path.join(site, "pd-light.svg"), smallMarkSvg(24, light));
	fs.writeFileSync(path.join(site, "pd-dark.svg"), smallMarkSvg(24, dark));
	// 标签页跟随浏览器配色，与站内手动切换的导航主题无关。
	const style = `
  <style>@media (prefers-color-scheme: dark) { path:first-of-type { fill: ${dark.outer}; } path:last-of-type { fill: ${dark.accent}; } }</style>`;
	fs.writeFileSync(path.join(site, "favicon.svg"), smallMarkSvg(16, light, style));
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

	// ICO 独立渲染，不能复用带 Dock 留白的 PNG；Windows 各档图标均铺满画布。
	const ico = await pngToIco(await Promise.all([16, 24, 32, 48, 64, 128, 256].map((size) => renderPng(size, undefined, pdSvg, 1))));
	await fs.promises.writeFile(path.join(out, "icon.ico"), ico);
	await writeIcns(path.join(out, "icon.icns"));

	// Linux 直接使用 icons/512x512.png，Windows/macOS 运行时分别匹配 ICO/ICNS。
	await renderPng(256, path.join(out, "icon-pideck-windows.png"), pdSvg, 1);
	await renderPng(512, path.join(out, "icon-pideck-mac.png"), pdSvg, macContentRatio);
	await renderTrayPng(pdLightSvg, path.join(out, "icon-pideck-tray.png"));
	await renderTrayPng(pdSvg, path.join(out, "icon-pideck-tray-dark.png"));
	await writeTrayIco(path.join(out, "icon-pideck-tray.ico"), pdLightSvg);
	await writeTrayIco(path.join(out, "icon-pideck-tray-dark.ico"), pdSvg);
	await renderPng(512, path.join(out, "icon.png"), svg);
	await renderPng(256, path.join(out, "icon-classic-windows.png"), svg, 1);
	// macOS 运行时 Dock 图标与 icns 同占比，避免启动后 setIcon 又变大。
	await renderPng(512, path.join(out, "icon-classic-mac.png"), svg, macContentRatio);
	await renderPng(512, path.join(out, "icon-pi-tui-mac.png"), piTuiSvg, macContentRatio);
	await renderPng(256, path.join(out, "icon-pi-tui.png"), piTuiSvg);
	// Windows 运行时窗口/任务栏同样取消外层留白，避免启动后又缩回 Dock 尺寸。
	await renderPng(256, path.join(out, "icon-pi-tui-windows.png"), piTuiSvg, 1);
	await renderTrayPng(svg, path.join(out, "icon-classic-tray.png"));
	await renderTrayPng(svg.replaceAll("#18181b", "#ffffff"), path.join(out, "icon-classic-tray-dark.png"));
	await renderTrayPng(piTuiSvg, path.join(out, "icon-pi-tui-tray.png"));

	writeSiteMarks();
	const webIcons = path.join(root, "src/renderer/public/icons");
	for (const size of [192, 512]) await renderPng(size, path.join(webIcons, `icon-${size}.png`), pdSvg, 1);
	// 系统自行裁圆角。maskable 内容收进中心直径 80% 的安全圆。
	for (const [name, size, ratio] of [
		["apple-touch-icon.png", 180, 1],
		["maskable-512.png", 512, 0.8],
	]) {
		const png = await renderPng(size, undefined, pdSvg, ratio);
		await sharp(png).flatten({ background: "#16222D" }).png().toFile(path.join(webIcons, name));
	}
	await renderPng(256, path.join(root, "src/renderer/src/assets/brand-mark.png"), pdSvg, 1);
	await renderPng(512, path.join(root, "assets/brand/pideck.png"), pdSvg, 1);
	const notification = await renderTrayPng(pdLightSvg);
	await sharp(notification).resize(128).png().toFile(path.join(root, "resources/notification-logo.png"));
	console.log("Wrote PiDeck icons and optional classic/pi-tui runtime icons");
}

// 测试会 require 本文件取渲染函数，只有直接执行时才写 build/。
if (require.main === module) {
	main().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}

module.exports = { macContentRatio, renderPng };
