import type { AppSettings } from "../../shared/types";
import { APP_DISPLAY_NAME_MAX_LENGTH, CUSTOM_LOGO_DATA_URL_MAX_LENGTH, DEFAULT_LOGO_STYLE, isLogoStyle } from "../../shared/types/settings";

/** 按磁盘原值判定：合并后的默认值已带标记，无法区分旧版自动保存的三色标。 */
export function migrateBrandLogo(settings: AppSettings, parsed: Partial<AppSettings>): boolean {
	// 其他风格也随下次保存写入标记，否则之后手选三色标会被误迁移。
	settings.logoStylePdMigrated = true;
	if (parsed.logoStyle !== "pi-tui" || parsed.logoStylePdMigrated === true) return false;
	settings.logoStyle = DEFAULT_LOGO_STYLE;
	return true;
}

/** 迁移标记只由主进程维护，非法值丢弃并保留原设置。 */
export function sanitizeBrandingPatch(safePatch: Partial<AppSettings>): void {
	delete safePatch.logoStylePdMigrated;
	if ("logoStyle" in safePatch && !isLogoStyle(safePatch.logoStyle)) {
		delete safePatch.logoStyle;
	}
	// 自定义 logo 图：只收内联 data:image/*（挡住本地路径/远程 URL），并封顶长度——base64 图会直接进设置文件。
	if ("logoCustomImage" in safePatch) {
		const logoImage = safePatch.logoCustomImage;
		const usable = typeof logoImage === "string" && (logoImage === "" || (logoImage.startsWith("data:image/") && logoImage.length <= CUSTOM_LOGO_DATA_URL_MAX_LENGTH));
		if (!usable) delete safePatch.logoCustomImage;
	}
	// 显示名称：非字符串/超长丢弃（保持原设置），两端空白裁掉；裁完为空 = 回落默认 PiDeck。
	if ("appDisplayName" in safePatch) {
		const displayName = safePatch.appDisplayName;
		if (typeof displayName !== "string" || displayName.trim().length > APP_DISPLAY_NAME_MAX_LENGTH) {
			delete safePatch.appDisplayName;
		} else {
			safePatch.appDisplayName = displayName.trim();
		}
	}
}
