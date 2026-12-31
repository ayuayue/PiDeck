# Windows 安装器简体中文资源

`ChineseSimplified.isl` 是 PiDeck 项目自行完成的简体中文翻译，依据本机安装的 Inno Setup 6 `Default.isl` 的完整英文消息键与含义翻译；没有复制或下载其他中文翻译，也不是 Inno Setup 官方发布的语言包。

## 版本、内容与编码

- 对应默认消息文件头：`Inno Setup version 6.5.0+ English messages`。这里记录的是消息格式基线，不将它误认为编译器的精确补丁版本。
- 完整覆盖 `[Messages]` 的 **281** 个键与 `[CustomMessages]` 的 **12** 个键，共 **293** 个消息键；包括安装、语言选择、错误处理、快捷方式、完成页和卸载消息。
- `[LangOptions]` 使用 `LanguageName=简体中文`、`LanguageID=$0804`、`LanguageCodePage=0`。当前默认文件的实际字段是 `LanguageCodePage`，不是 `CodePage`。
- 文件使用带 BOM 的 UTF-8。`LanguageCodePage=0` 与本机默认文件一致；中文文本通过 Unicode 文件编码保存。
- 保留 `%1`、`%2` 等位置参数、`%n` 换行占位符、`[name]`、`[name/ver]`、`[gb]`、`[mb]` 等向导参数的逐消息数量。中文语序可以调整位置参数的顺序，但不得丢失或增加参数。
- 原消息中的 `&` 按钮加速键在中文中保留为 `(&X)`；原本没有加速键的按钮不擅自增加。空消息仍为空，不自行填充 `TranslatorNote` 等原本空白的字段。
- Inno Setup 将安装时选定的语言保存在卸载数据中，卸载器据此使用同一语言，不需要另写卸载语言选择脚本。

## 打包接线

Windows 打包默认使用本目录中的 `ChineseSimplified.isl`，不依赖 CI 安装目录是否额外包含中文语言文件，不需要添加 workflow 环境变量，也不会联网获取语言资源。

解析优先级：

1. 显式 `INNO_CHINESE_LANGUAGE_FILE` 本地绝对路径；无效时直接报错，不静默回退。
2. 随仓库交付的本文件。
3. 所选 Inno 编译器旁的 `Languages/ChineseSimplified.isl`。
4. 编译器旁的 `Languages/Unofficial/ChineseSimplified.isl`。

`package.mjs` 在安装器重新编译之前处理 NSH 生成的 `.iss`，写入 English 与简体中文语言定义及语言选择策略。NSH 已生成的初始 setup 不会被直接交付；最终多语言 setup 在重编译完成后才签名。现有自定义语言资源、其他语言、自有设置与卸载代码保留。

本机 `.nsh/package/windows-x64/windows/PiDeck.iss` 的标准 Tasks/Run 已使用 `{cm:CreateDesktopIcon}`、`{cm:AdditionalIcons}` 与 `{cm:LaunchProgram,PiDeck}`。转换函数也兼容标准 `desktopicon` 任务的已知英文描述，以及明确指向当前应用 exe 的标准 `Launch <AppName>` / `Run <AppName>` 描述；其他自定义任务、描述和可执行文件不改写。

## 离线验证与后续维护

在 `nsh-app` 下运行：

```text
node --test scripts/installer-languages.test.mjs
```

测试中保存的默认契约 SHA-256 是：

```text
c3f881955ed087d88ee9e834e22c99dea1ff848006c46149c01a19ac7badbff7
```

此指纹来自本机原始 `Default.isl`，按英文排序规则排序后的 JSON 数组计算。每项依次为 section、消息键、排序后的占位符多重集合、`&` 数量、是否为空；不存储原英文句子。因而没有安装 Inno 的 CI 仍能校验消息键、参数、加速键和空值是否完整保留，而非仅检查行数。

本机存在 Inno 时，测试还直接比较其 `Default.isl` 与本资源的逐消息契约，并调用本地 `ISCC.exe` 编译一个极小的双语测试安装器，包含卸载器和标准 CustomMessages 引用。编译证据保存在 `.nsh/installer-language-smoke-*/`：`smoke.iss`、`compile.log` 与 `installer-language-smoke.exe`。测试不会运行该 exe，不会安装或卸载任何软件，不调用 NSH 打包。没有编译器的环境明确跳过这两项本机检查，但固定基线完整性测试仍然执行。

更新 Inno 后，如本机契约比较失败，应逐项检查新增或变更消息并补译；只在核对新的原始默认文件后更新基线指纹，不以忽略告警、少译消息或直接修改指纹代替兼容性核对。

## 上游许可与修改标识

本文件中的中文措辞由 PiDeck 自译；默认英文消息的原软件归属及许可如下，摘自本机 Inno Setup 6 的 `license.txt`。本翻译按该许可作为明确标记的修改版资源分发，不声称创作了 Inno Setup 原软件。

```text
Inno Setup License
==================

Except where otherwise noted, all of the documentation and software included in the Inno
Setup package is copyrighted by Jordan Russell.

Copyright (C) 1997-2026 Jordan Russell. All rights reserved.
Portions Copyright (C) 2000-2026 Martijn Laan. All rights reserved.

This software is provided "as-is," without any express or implied warranty. In no event shall
the author be held liable for any damages arising from the use of this software.

Permission is granted to anyone to use this software for any purpose, including commercial
applications, and to alter and redistribute it, provided that the following conditions are met:

1. All redistributions of source code files must retain all copyright notices that are currently
   in place, and this list of conditions without modification.

2. All redistributions in binary form must retain all occurrences of the above copyright notice
   and web site addresses that are currently in place (for example, in the About boxes).

3. The origin of this software must not be misrepresented; you must not claim that you wrote
   the original software. If you use this software to distribute a product, an acknowledgment
   in the product documentation would be appreciated but is not required.

4. Modified versions in source or binary form must be plainly marked as such, and must not
   be misrepresented as being the original software.


Jordan Russell
jr-2020 AT jrsoftware.org
https://jrsoftware.org/
```
