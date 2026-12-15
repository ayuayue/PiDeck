# 修复报告：Android 更新下载 URL 主机白名单（AppUpdaterPlugin）

状态：源码补丁完成，`testDebugUnitTest` 与 `assembleDebug` 全绿。**未提交**，未复制交付 APK 到仓库根。
工作区：`C:/Users/14012/pi-desktop-dev-capacitor-charlie`（分支 `legion/capacitor-charlie`，仓库已有大量并行未提交改动，本任务只碰下列文件）。

## 缺口

`mobile-capacitor/android/app/src/main/java/com/pideck/mobile/AppUpdaterPlugin.java` 的
`openFollowingRedirects` 逐跳只校验 `https` + 无 userinfo + 非空 host，**不限制主机**：WebView 传来的
APK URL 或任意一跳 `Location` 都能把原生下载指到任意外部 HTTPS 服务器。

## 生产要求核查（是否允许自定义更新 host）

存在，而且是既有契约，不是新增需求：

- `mobile-capacitor/src/updates/config.ts:24-31` `DEFAULT_TRUSTED_HOSTS` 硬编码 GitHub（+ iOS 商店）主机；
  `config.ts:75-79` `parseTrustedUrl` 要求 https、无 userinfo、端口 443。
- 构建时 `VITE_PIDECK_UPDATE_HOSTS`（逗号分隔）扩展 WebView 信任主机：`mobile-capacitor/src/updates/buildEnv.ts:11`。
- `mobile-capacitor/UPDATES.md:42`、`e2e-native/updater-acceptance.mjs`（cloudflare 隧道 feed）都依赖这一扩展点。

因此按任务要求做**编译期固定**白名单，不接受 JS 运行时注入。

## 改动

1. 新增纯 Java `mobile-capacitor/android/app/src/main/java/com/pideck/mobile/UpdateDownloadPolicy.java`
   - `DEFAULT_ALLOWED_HOSTS`（第 31 行）：`github.com`、`release-assets.githubusercontent.com`、`objects.githubusercontent.com`。
   - `validateHop(URL, Set<String>)`（第 52 行）：协议必须 `https`（大小写无关）、`getUserInfo()==null`、
     端口仅允许缺省或 443、host 非空且与白名单**字面精确相等**（小写比较，无后缀/通配/子域匹配）。
   - `resolveRedirect(URL current, String location)`（第 72 行）：Location 缺失/空白 → 拒绝；`new URL(current, location)`
     解析失败 → 拒绝；结果非 https、带 userinfo、端口非 443/缺省、host 空 → 拒绝。主机白名单由下一轮
     `validateHop` 在**打开连接前**执行。
   - `withBuildConfiguredHosts(String)`（第 97 行）：默认三主机 + 构建期额外主机；任一畸形条目（含 `/`、`*`、
     scheme、port、单标签 `localhost`、`@`）**整表拒绝**（fail closed，不静默跳过）。
2. `AppUpdaterPlugin.java`
   - `download(...)` / `fetchToFile(...)` / `openFollowingRedirects(...)` 增加 `Set<String> allowedHosts`
     （第 167、211、257 行）；首次 URL 与每个 redirect 目标都在循环顶部 `requireAllowedHop`（第 266、304 行）
     校验后再 `openConnection()`。
   - `allowedUpdateHosts()`（第 316 行）只读 `BuildConfig.UPDATE_FEED_HOSTS`，WebView 参数不参与。
3. `mobile-capacitor/android/app/build.gradle`
   - 第 7-10 行：`PIDECK_UPDATE_HOSTS` → `VITE_PIDECK_UPDATE_HOSTS` → `-PpideckUpdateHosts` 依次取构建期值并转义为 Java 字符串字面量。
   - 第 21-24 行：`buildFeatures { buildConfig = true }`；第 34 行 `buildConfigField "String", "UPDATE_FEED_HOSTS", ...`（默认空串）。
4. 新增 `mobile-capacitor/android/app/src/test/java/com/pideck/mobile/UpdateDownloadPolicyTest.java`，14 个用例：
   三默认主机、GitHub→release-assets→objects 链、`github.com.evil.test`/`github.com.`/`mygithub.com`/`user.github.com` 等伪主机、
   `http://`、`user:pass@github.com` 与 `github.com@evil.test` 混淆、`:8443`、缺失/空白 Location、`http` 降级
   （含相对 Location 继承 http scheme）、重定向带 userinfo/8443、重定向到未信任主机在 `validateHop` 处被拒、
   构建期扩展主机合并、畸形构建配置整表拒绝、`BuildConfig.UPDATE_FEED_HOSTS` 字段存在且保留默认三主机。
5. `mobile-capacitor/e2e-native/updater-acceptance.mjs`：baseline APK 的 Gradle 构建额外传
   `PIDECK_UPDATE_HOSTS=<隧道主机>`（`androidBuildEnv(extra)` / `assembleDebug(logName, extraEnv)` /
   `buildApk({ updateHosts })`），否则该验收脚本的隧道 feed 会被新白名单拒绝（本补丁引入的回归，已修）。
6. `mobile-capacitor/UPDATES.md`：安全边界表两行同步（原生白名单来源与逐跳精确主机匹配）。

## 验证（本机，2026-12-15）

工具链：`.alma/mobile-toolchain`（zulu21 JDK、`sdk`、`gradle-home`、gradle 9.8.2）。

```
export JAVA_HOME=$T/zulu21.54.201-ca-jdk21.0.13.1-win_x64 ANDROID_HOME=$T/sdk \
       ANDROID_SDK_ROOT=$T/sdk GRADLE_USER_HOME=$T/gradle-home
$T/gradle-9.8.2/bin/gradle.bat --offline -p mobile-capacitor/android \
       :app:testDebugUnitTest :app:assembleDebug --console=plain
```

结果：

- `:app:compileDebugJavaWithJavac`、`:app:testDebugUnitTest`、`:app:assembleDebug` 均执行，`BUILD SUCCESSFUL`（3s，offline）。
- `mobile-capacitor/android/app/build/test-results/testDebugUnitTest/TEST-com.pideck.mobile.UpdateDownloadPolicyTest.xml`：
  `tests="14" skipped="0" failures="0" errors="0"`（含既有 `ExampleUnitTest` 1/1）。
- APK 产物仍在构建目录 `mobile-capacitor/android/app/build/outputs/apk/debug/app-debug.apk`（32.2 MB），**未复制到仓库根或交付目录**。
- 首次跑测试时 gradle-home 缺 `junit:junit:4.13.2`，offline 失败；联网解析一次后（`repo1.maven.org` 直连 200）offline 全部通过。这是环境缓存问题，非代码问题。
- 构建期注入验证：`gradle :app:generateDebugBuildConfig -PpideckUpdateHosts="updates.example.test,assets.example.test"` 生成
  `public static final String UPDATE_FEED_HOSTS = "updates.example.test,assets.example.test";`；随后默认重建回 `""`，
  最终一次 `testDebugUnitTest + assembleDebug` 就是在默认（仅三主机）状态下跑的。

## 未验证 / 边界

- 未跑 `mobile-capacitor/e2e-native/updater-acceptance.mjs`：需要启动模拟器 + cloudflared 隧道，且会改写 build.gradle 版本号；本次不涉及设备安装链路，故未执行（该脚本的 Gradle 传参路径已按上述第 5 条修好，但未实跑）。
- 未跑仓库其它门禁（typecheck/全量测试）：改动只在 Android 原生侧与一个 e2e 脚本，按最小验证范围执行。
- 白名单是**精确 hostname 匹配**，不做通配/后缀匹配；运营方换自制 feed 必须在构建期显式传主机，且畸形配置会让下载直接失败（预期行为）。
