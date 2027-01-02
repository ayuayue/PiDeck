# NSH 更新源

## 客户端选择与失败切换

在「设置 → 软件更新 → 首选更新源」选择 AtomGit、CNB 或 GitHub。
默认优先 AtomGit，其次 CNB、GitHub；这是面向国内网络的建议顺序，不构成延迟测量保证。「失败时自动换源」默认开启。选定源优先，随后依次尝试其余已配置的公开源，每轮每个源只尝试一次。
发布通道独立于下载源：稳定版固定使用 `nsh-latest`，测试版固定使用 `nsh-beta`，换源不会跨通道。

检测清单或下载文件遇到网络错误、超时、HTTP 403/404/408/429/5xx 时，自动尝试下一个源。
全部源失败时展示各源错误；正常返回「已是最新版本」时不继续查询。
签名、完整性、权限和取消错误直接结束本次操作。
下载切换前重新通过 NSH 检查并验签目标源清单，只接受相同更新类型、版本及热更 build；尚未同步目标版本的镜像跳过，不下载其他版本。

下载时仍可选择其他源。主程序下载先取消当前传输，再检测新源并继续；
NSH 的代码包下载 API 没有取消接口，因此记录选择，等当前尝试成功或失败后切换并继续。
不跨源拼接部分文件，文件下载与签名校验始终交给 NSH。

「配置更新源」可填写 CNB 仓库（`组织/仓库`，也支持多级组织），或设置独立的自定义 `latest.json` 地址。
CNB 未配置时不可选择，也不参与自动切换。
自定义源沿用原有独立行为，不自动访问公开源，避免本地热更新测试混入正式更新。
NSH 安卓手机版与桌面更新共用 AtomGit、CNB、GitHub 首选源和自动换源偏好。远程连接页先以固定 HTTPS 下载入口做 HEAD 检测，成功后在电脑上显示该源 APK 的二维码，手机扫码直接下载，不把 APK 下载到电脑。

### Android stable 下载资产约定

各公开源应镜像相同的签名 APK 字节，并提供固定资产：

| 源 | 固定入口 |
| --- | --- |
| AtomGit | `https://atomgit.com/ayuayue/PiDeck/releases/download/nsh-mobile-stable/PiDeckRemote.apk` |
| GitHub | `https://github.com/ayuayue/PiDeck/releases/download/nsh-mobile-stable/PiDeckRemote.apk` |
| CNB | `https://api.cnb.cool/<配置的组织/仓库>/-/releases/download/nsh-mobile-stable/PiDeckRemote.apk` |

当前资产还未发布；检测无可用源时界面明确报错，不会退回旧版 Capacitor APK 或 Debug 包。签名发行前不可用 Debug APK 填入该 stable 资产。

新版原生 APK 使用 `.github/workflows/release-nsh-mobile.yml`（Actions 名称 **Release NSH Android**），与旧版 Mobile Release 分开：

- 默认 `publish_release=false`，只运行原生单测、Release 构建、签名和验证，上传 `pideck-nsh-android` Artifact，保留 14 天。推送到 `nsh` 分支且变更新版 Android、APK 校验脚本或该工作流时也会执行这一构建，永远不执行发布 job，可在手动入口登记前验收签名产物。
- 直接复用仓库现有 `MOBILE_SIGNING_KEYSTORE_BASE64`、`MOBILE_STORE_PASSWORD`、`MOBILE_KEY_ALIAS`、`MOBILE_KEY_PASSWORD`、`MOBILE_EXPECTED_CERT_SHA256`，不生成替代发行密钥。签名前 zipalign，签名后核对有效 v2/v3 签名、唯一证书指纹、包名 `app.pideck.remote`、版本和不可调试标记，并输出哈希及元数据。
- 版本默认来自 `nsh-app/mobile-native/android/build.gradle`，也可通过 `version_name` / `version_code` 覆盖。正式发布要求 versionCode 高于当前原生 stable APK；重跑上传完全相同的 APK 字节时允许复用当前版本。
- 只有显式开启发布时，先上传 `nsh-mobile-v<version>-b<code>` 的版本附件，再更新 `nsh-mobile-stable/PiDeckRemote.apk`，最后重新下载核对字节。两个 Release 均不设为 GitHub Latest。AtomGit、CNB 仍需单独镜像同一 APK。

默认稳定源继续由 NSH 读取基座配置，保留 `local-updater.mjs` 开发基座自带的本地更新入口。

偏好保存在 NSH 状态目录现有 `nsh-update-sim.json` 中：
`updateSource`、`cnbRepo`、`autoFallback` 与原有 `customFeedUrl`、通道、自动更新偏好共同保存。
缺少新字段的旧设置继续识别原有自定义源；应用升级或重置模拟更新保留源偏好。

## 与 Electron 版的发布隔离

- 两版均使用 PiDeck 名称。Electron 版维持 `v0.x.y` 与原 GitHub Latest 更新入口；NSH 版从 `1.0.0` 起使用 `v1.*`，正式版与测试版分别更新 `nsh-latest`、`nsh-beta` 的签名清单。NSH 版本 Release 和滚动通道都配置了 `make_latest: "false"`，且不向旧版更新入口上传 Electron 更新元数据。
- 更新入口隔离不代表 NSH 版本不会出现在 Release 列表中。发版前须用不带版本过滤的旧客户端验证实际更新检测行为。
- 推送 `v1.*` 标签会触发发布。只验收构建时，手动运行 `Release NSH`，保留 `publish_release=false`，仅上传 Actions Artifacts，不推送版本标签。
- 发布工作流、CI 或桌面打包/签名校验脚本推送到 `nsh` 分支时，自动执行五平台 Artifact 构建，不创建或更新 Release。该入口不依赖默认分支登记，可用于发布链路的分支验收。
- 桌面发布先将 ref 固定为 commit SHA，再复用 CI NSH 对同一 SHA 运行 check、Rust 和 UI 门禁；通过后才打包。正式外壳发布必须选择全部平台并启用 Mac 签名/公证，防止覆盖通道时丢失其他平台。
- 正式发布必须配置 `NSH_MANIFEST_SECRET`，并与 `nsh.json` 的 manifest 公钥一致；缺失或不匹配直接失败。代码包的 `NSH_RELEASE_SECRET` / `NSH_RELEASE_CERT` 必须成对配置，hot-only 必需。Apple/Android 签名材料不能替代 NSH 更新密钥。普通 Artifact 构建不要求更新密钥。
- GitHub 的手动入口要求默认分支已包含对应工作流文件。仓库默认分支尚未登记 NSH 工作流时，须通过代码评审将工作流及依赖登记到默认分支后，再选择 NSH 分支运行。不要为测试推送发布 tag。

## 发版前验收

1. 用不带版本过滤的旧 Electron 客户端验证它仍然只检测到 Electron 更新或返回无更新；同时确认 GitHub `/releases/latest` 仍指向 `v0.x.y`，对已启用的镜像也做相同检查。
2. 用 NSH 客户端分别验证稳定版和测试版检测、验签、下载，再确认安装或热更生效。核对工作流确实生成 `latest.json` 和 `latest.json.sig`；仅有安装包不代表更新通道可用。正式发布缺少更新签名密钥时工作流应失败。
3. 在 Windows、macOS、Linux 上分别测试旧版和新版互换顺序安装、独立启动和卸载，确认应用标识、安装目录、快捷方式及系统包名不会相互覆盖。状态目录分离不等于安装器兼容；未通过前不要承诺两版可并存。

## 分发端准备

客户端内置地址约定如下：

| 源 | 固定通道清单 |
| --- | --- |
| GitHub | `https://github.com/ayuayue/PiDeck/releases/download/<通道标签>/latest.json` |
| AtomGit | `https://atomgit.com/ayuayue/PiDeck/releases/download/<通道标签>/latest.json` |
| CNB | `https://api.cnb.cool/<配置的组织/仓库>/-/releases/download/<通道标签>/latest.json` |

CNB 发布者需要注册账号并创建公开分发仓库；客户端无需保存发布令牌。
正式启用某个源前，需要实际确认匿名下载、HTTP 跳转和 Range 下载可用。
CNB 固定下载入口会跳转至临时地址，清单中不能存入临时签名链接。

Git 仓库镜像只同步代码，不能替代 Release 附件分发。每个源均需：

1. 在版本 Release 下上传安装归档、`.nshpkg` 和对应的增量补丁。
2. 用 `nsh-app/scripts/updater.mjs` 的 `--base-url` 指定该源版本 Release 的下载前缀，生成清单及签名。
3. 将 `latest.json`、`latest.json.sig` 和发布说明上传到固定通道 Release。
4. 先完成包体上传并核查，再更新通道清单；重跑应覆盖为同一目标版本。

更改清单内的 URL 必须重新签名；镜像继续使用安装包信任的 manifest 公钥与 package 根证书。
只有复制清单、但清单里的包体 URL 仍指向 GitHub 时，不能解决包体下载受限的问题。

现有 `.github/workflows/release-nsh.yml` 负责 GitHub NSH 发布。
旧 Electron 的 AtomGit 同步链路会跳过自动预发布，不能据此认定 NSH 的版本与滚动通道已同步。
客户端源选择本身不会创建账号、发布 Release 或上传文件；上线前需要另行完成并验证各源的发布同步。

官方参考：[CNB Release](https://docs.cnb.cool/zh/build/internal-steps/git/release.html)、
[CNB 附件插件](https://cnb.cool/cnb/plugins/market/-/git/raw/main/plugins/cnbcool/attachments/README.md)、
[CNB OpenAPI](https://api.cnb.cool)。

## 验证

在 `nsh-app/` 执行：

```powershell
nsh check --offline
node --test scripts/update-sources.test.mjs scripts/i18n.test.mjs
node --test scripts/release-nsh.test.mjs scripts/apk-release.test.mjs
cargo test --offline --manifest-path ext/pideck-core/Cargo.toml updater::tests
node scripts/win-isolated-nsh.mjs test --offline Updater.test.tsx
```

单元测试覆盖源顺序、通道、限流与超时、穷尽退出、自定义源隔离、完整性错误停止及目标一致性。
原生更新夹具覆盖检测与下载换源、镜像落后、CNB 配置、下载中手动切换，以及原有热更/主程序安装流程。
所有夹具使用模拟数据，不访问真实发布源。
