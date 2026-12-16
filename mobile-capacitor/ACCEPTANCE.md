# 手机端产品化验收（2026-12-15）

Android 1.0.8(9) Debug 已完成三轮模拟器双网重连。iOS 已完成模拟器 Keychain 和服务层功能验证。两端真机、固定 CF 公网验收和生产签名更新仍待完成。

## 1.0.15交付与真实桥取消竞态修复（2026-12-15）

- 独立Android Debug1.0.15(16)已放主工作区，SHA256 `827811777b336714c6c5076813939f8cefa2878f878e211c686a524d71e7671a`。包含有界队列及取消结算顺序修复；同调试证书/v2通过，AVD从1.0.11→1.0.14→1.0.15无卸载覆盖升级，firstInstallTime不变，冷启动与设备APK哈希均验证。原1.0.11不覆盖。
- 1.0.14真实桥首次脚本命名错误失败，修脚本后抓到产品竞态：取消16个运行中请求有2个误报网络失败。1.0.15先CAS占有结算再abort，保留既有成功/失败先结算语义；没有改断言把失败当成功。失败原件保留在主工作区 `PiDeck-Mobile-Evidence-1.0.14/relay-queue-native-recheck/`。
- 精确交付APK实际Android36 WebView/Capacitor RelayHttp/生产executor/OkHttp矩阵24/24、exit0：16socket+16排队、满载拒绝0新增连接、排队取消同UUID复用、运行取消全部正确、清空accepted16/active0、恢复新连接17、结束active0。36个真实attempt一次settle，34取消/2预期满载拒绝。仅127.0.0.1:443故意停滞TLS，无CA注入或验证绕过，**不是成功TLS或公网/模型测试**。原件 `PiDeck-Mobile-Evidence-1.0.15/relay-queue-native/`。报告13处共享引用被序列化为[circular]，逐attempt数据完好，统计独立复算；缺口明确披露。
- 修复后单轮原样npm test exit0：18,919 tests、49 suites、18,551 pass、0 fail、368 skipped、0 cancelled，650062.0594ms；2192测试文件/2936源码配置运行中观测到结束指纹一致，不是补丁前成绩、不叠加focused测试。另强制JVM31/31、TS双端与diff-check通过。全仓日志和JSON在主工作区 `PiDeck-Mobile-Evidence-1.0.15/`。
- 5580与子进程关闭、ADB空、443释放、用户5586/cloudflared未动。Windows只构建Android；iOS仅同步版本字段，旧CI不背书新版本。真机双端/实际固定公网/正式签名生产升级/真实模型链仍未验收，未获新账户或发布授权。

## 交付后原生队列容量源码补丁（历史，2026-12-15）

有界生产executor：16工作线程+16等待项、AbortPolicy满载拒绝，不在调用者执行/不重发；排队取消移除队列及inFlight，运行中仍在finally清理，覆盖提交/取消竞态的再次队列检查。主线程强制JVM31/31（新队列5、既有下载25、样例1）和Node58/58通过、0跳过；`git diff --check`通过。原件在主工作区 `PiDeck-Mobile-Evidence-1.0.11/relay-queue-hardening/`。JVM只驱动真实executor，PluginCall接线是静态契约检查，未做Android设备并发运行验收。**新队列源码临时同版本测试打包/DEX核验已通过，随后恢复原构建APK；未形成新版交付。原1.0.11交付与最终构建APK哈希未变。下列全仓成绩属于本补丁前的源码快照**。未改版本、签名、联网信任和origin pin128项策略。整体仍有双端真机、实际公网CF、正式发布和真实模型链阻碍。

## 1.0.11补丁前源码单轮全仓回归（2026-12-15）

原样`npm test`保留并发4、单文件120s超时和原跳过策略，去掉误杀整个进程的600s外层限制后，一次运行完整结束：**18,917 tests、49 suites、18,549 pass、0 fail、368 skipped、0 cancelled，exit0**，739217.7452ms。2191测试文件名/内容与规定根目录的2929源码内容在运行中指纹点到结束完全一致。本轮未改产品/测试，未重建APK。主工作区证据 `PiDeck-Mobile-Evidence-1.0.11/full-regression/` 下原始`npm-test-unbounded.log`、`single-run-result.json`、源码指纹和报告。此前超时和527文件补测原件完整保留，不把跨轮成绩拼成单轮；本次单独取得终态。368跳过不算执行通过，也不是双端真机、固定公网、正式签名升级或真实模型推理验收。

## 原生更新逐跳白名单与Android HTTPS验收（2026-12-15）

- Android候选1.0.11(12)已生成并独立交付到工作区；1.0.8(9)在模拟器不卸载原位升级成功。SDK `apksigner`证实v2和同调试证书。SHA-256 `7b6f445b08d60a58d6c0bb56b6dd24352a1b52fb47d9bb507134e9d6527b98ff`。APK只有默认可信host、无测试证书。不是签名发行版。
- Android 36模拟器本机TLS更新链路 **72/72**：实际WebView、原生`HttpURLConnection`、TLS CA验证、下载字节、摘要/包名/版本/签名门禁、设置授权、Retry、系统安装器和确认后升级。HTTP(S)来源只监听127.0.0.1:443；测试CA仅存在已删除的临时Debug源/包。HTTP账本记录相对302目标200；非白名单host 302和HTTP降级均由原生策略拒绝，目标请求0次。完整报告、原始JSON、请求账本和15张截图见主工作区 `PiDeck-Mobile-Evidence-1.0.11/updater-redirect-local-https/`。
- 模拟器实际安装`1.0.12(13) → 1.0.13(14)`测试变体，经设置页授权且用户确认升级；成功后测试清理把模拟器恢复到经哈希验证的1.0.11。此为**本机可信TLS**，不等于Named Tunnel/Cloudflare公网。此前Cloudflare临时隧道429有独立历史报告。生产manifest线上探测失败，没有公布/应用更新。
- 工具链/relay专项 **96/96**，0跳过，报告日志 `PiDeck-Mobile-Evidence-1.0.11/updater-redirect-local-https/targeted-tests.log`；不是全仓。重置Android生成代码/资源后再次执行105任务`assembleDebug`。最终build config列表为空；APK、assets、生成/中间构建缓存无测试主机或测试CA。Gradle版本 SHA恢复为原值 `7e0e69be...debd3c2`，Debug输出、隐藏交付和根目录候选均为同一字节。临时CA私钥删除、443释放、AVD 5580退出，预存5586和cloudflared PID 3548未碰。
- 旧1.0.8原交付SHA `7155d091754dc28dde3605e5318919131cf5fd25dfc7052f9358336020cda724` 保持未改。当前候选是Android Debug APK，不是Cloudflare生产升级、实体手机或签名release。
- 真实聊天链仍未完成：在授权的只读检查范围内未发现正在运行的本地推理服务；真实 Electron DSH 链缺离线 runtime 归档。`release-core`的本地HTTP回复是固定响应，不代表模型推理。mobile→Electron→模型→assistant真实回复尚未验证。

## iOS 18.6 模拟器功能复核（2026-12-15）

[运行 49460223401](https://github.com/ayuayue/PiDeck/actions/runs/49460223401) 在独立分支 `c37d614e5` 成功。四份阶段报告 16、13、19、7 条全部通过。撤销阶段重复上报了恢复阶段的 13 条，按阶段与名称去重为 **42/42**。三个进程 PID 12645 → 14412 → 16276，每次均确认退出。真实 WKWebView 和 Keychain 跨进程恢复，只交换一次，恢复后状态和聊天均返回 200。撤销后 401 一次，第三次冷启动找不到凭据和地址。

测试使用独立页面和本地 HTTPS 服务。隔离分支的桌面端仍生成八位邀请，未覆盖当前桌面端的六位人工核对、固定域长轮询、相机、完整聊天 UI 或真实对话后端。两次早期构建后检查失败记录保留在 `ios-functional/`。功能分支有两次提交跳过文件体量检查，未改门禁策略。

## 换域启动失败修复（2026-12-15）

- 已修复端口占用/隧道失败提前裁剪旧配对；失败后原设备文件字节不变，回退旧域token实际200、无新批准；成功换域旧token实际401，新邀请有效。
- 另封闭bind后隧道未就绪的鉴权窗口：激活期交换与鉴权拒绝，authorize在store队列内再次检查。延迟open真实HTTP回归通过。
- 主线程独立专项 **26/26，0 fail，0 skipped，exit0**，`npm run typecheck`和`git diff --check`通过；修复后完整手机界面回环验收 **16/16**，本机DOM恢复121ms。没有重跑全仓、重打APK或发布。证据 `relay-domain-rollback/REPORT.md`、`ui-after-fix/report.json`及4张截图。
- 此前半成品测试30秒超时不算通过，已补齐authorize门禁并修复延迟gate失败清理。

## 固定域配置的本机 UI 集成补验（2026-12-15）

- `fixed-relay-ui/REPORT.md`、`report.json` 和4张截图：完整打包手机React界面 + 当前真实MobileHost/配对/固定外部模式 + 回环HTTPS反代，**16/16 PASS，exit 0**。覆盖六码、两次分段回复、桌面服务重建、125ms本地标题恢复、草稿/历史保留、只配对一次、无重复发送、撤销401。原触屏回归 **14/14**。
- 这是Chromium触屏/模拟原生桥，不是APK或iOS真机，不是真实CF公网。DNS仅测试浏览器映射；没有更改系统hosts或用户配置。浏览器请求有取消/断网及本地网络权限错误，全部计数见专项报告，不能称零网络错误。
- `pair-chat.mjs --external-relay` 增补的是 **host-side only** 回环合约入口：15/15，专用测试5/5；未扩展为固定域AVD原生验收。参数缺失/占用立即失败，不启用公网、AVD或密钥。
- 当前ADB设备0，Apple/Android USB匹配0，Android云真机未登录；移动签名Secrets名称数0、前100项release无mobile-版本。本次没有发布/合并/修改Secrets。仍需可安装iPhone和Android真机、实际固定HTTPS域名转发、正式签名材料和发布授权。

## iOS 实际 Xcode 编译与旧中继检索（2026-12-15）

- 获用户授权后仅推送独立分支 `mobile/ios-ci-20261215-0920`，提交 `4aba8fdf34ef3a18f227c99d96c6f7e5e012941b`。macos-15 / Xcode16.4 无签名 Simulator 构建实际 **BUILD SUCCEEDED**，GitHub run **49437347811 success**，App Swift 为 x86_64。不是仅版本对齐或静态审查，不是真机安装验收。源码依赖闭包49文件、完整日志及校验值见工作区 `PiDeck-Mobile-Evidence-1.0.8/ios-ci/`。随后 [Run 49447091410](https://github.com/ayuayue/PiDeck/actions/runs/49447091410)（`93b9e57c005e7d0d3d195b182fbbb0d330e536c0`）成功：iPhoneOS 18.5 SDK 的 arm64 App 无签名编译通过；同一轮将 x86_64 模拟器 App 安装到 iPhone SE 第三代（iOS 18.5）模拟器并启动。两次采样均为 PID 14547，`ios-ci/simulator-launch.png`（750×1334）显示配对引导、Scan QR 和 App updates。尚未在 iPhone 真机安装、扫码、读写 Keychain 或完成配对聊天。
- 独立分支提交未改变原工作树产品文件、HEAD、分支或暂存区；本验收文档由主线程增量更新。未合并main、创建PR、发行、修改Secrets或上传App/IPA。独立分支曾按hook提示跳过WebTimeline文件大小门禁（净增16行）；编译绿灯不抹去此技术债。
- 已找到旧 NSGo/Pinica 固定Worker入口 `wss://relay.caoayu.top/v1/tunnel` 及本机旧配置/2026-11-19历史提交。普通HTTPS GET实际426、根404；旧Worker只做WebSocket字节中继，与新版HTTP Named Tunnel不兼容。未操作旧路由/凭据；建议另建Public Hostname指向新版18444，步骤见工作区 `固定CF中继操作说明.md` 与 `旧版中继检索结果.md`。用户表示暂不在电脑旁，固定新域配置及真实链路验收仍待后续，不能把找到旧地址当作新版已连通。

## 当前源码原生更新补验（2026-12-15 09:00 UTC+8）

- 当前 1.0.8(9) 源码派生的临时测试包 **1.0.9(10) → 1.0.10(11)**，真实 Android 36 WebView、原生 AppUpdater 和系统安装器验收 **43/43 PASS，exit 0**。这不是 1.0.8 正式在线升级，也没有发布临时版本。
- 覆盖：首次未知来源安装权限拒绝且无 APK 字节下载；真实设置页授权、返回面板刷新、Retry 下载；明文 HTTP、坏参数、截断、损坏、异签名、旧版、版本码不符拒绝；合法 HTTPS 下载和字节进度、安装取消不改版本、用户确认后升级与重启显示。
- 工作区可见 `PiDeck-Mobile-Evidence-1.0.8/updater-current/REPORT.md`、`report.json`、13 张截图和服务器字节记录。结构化最终结果生成于 `2026-12-15T01:00:24.125Z`。本次直接探测 GitHub fetch failed，不能把恢复生产 URL 常量的检查当作线上清单可达；此前代理探测为 404，生产发布仍未完成。
- 验收脚本不再写死旧版本，版本与 delivery 自动匹配，新增 `updater-acceptance-lib.mjs` 和 `tests/mobileUpdaterAcceptanceConfig.test.mjs`；工具回归 **8/8 PASS**。这 8 项晚于此前 18,890 项全仓结果，未重跑全仓，不把新总数拼接为一次全仓通过。
- 工程版本、dist/Android public assets 和既有 Debug 构建 APK 已按快照恢复；交付、隐藏 delivery 和原构建产物均为 SHA-256 `7155d091754dc28dde3605e5318919131cf5fd25dfc7052f9358336020cda724`。专用 AVD 5590 与隧道已回收，临时 APK 与坏包已删除。产品功能代码本轮未改。
- 下载重定向目前逐跳强制 HTTPS/无内嵌凭据/跳数有界，但原生 APK 下载没有再次应用前端主机白名单；不能声称原生下载每跳都在白名单内。安装前仍强制大小、SHA-256、包名、递增版本码、同签名。边界见 `updater-current/SECURITY-BOUNDARY.md`。

## 发行构建补验（2026-12-15 07:49 UTC+8）

- 在未配置正式签名的条件下执行 `assembleRelease --offline`，exit 0，`BUILD SUCCESSFUL in 1m 14s`。R8 压缩、Release Java 编译、lintVital 和 APK 打包通过。R8 mapping 保留 `AppUpdaterPlugin` / `RelayHttpPlugin` 类名及 `getInfo`、`downloadAndInstall`、`openStore`、`request`、`cancel` 桥入口。
- 这只是 **Release 无签名构建**，不是发行或真机验证：apksigner 明确 `DOES NOT VERIFY`、缺签名。未安装/上传；原 Debug 交付包未变。报告和可交付日志位于工作区 `PiDeck-Mobile-Evidence-1.0.8/RELEASE-READINESS.md` 与 `android-release-compile.log`。
- 同次只读复核：GitHub `MOBILE_` secrets 名称数为 0；两条生产更新清单均 HTTP 404；远程 iOS CI 路径 contents API 404，工作流未上传；本机 adb 无设备、无 xcodebuild。固定中继的当前进程预置未设置，常规 AppData 候选路径未发现配置，此范围不覆盖自定义 userData。

## 1.0.7 断线恢复专项（历史对照，2026-12-15）

- 1.0.4 的真实 Android WebView 在网络未就绪时回前台，会进入恢复失败页。原生记录 `.alma/chat-avd-wnNuoe/report.json`；新增触屏用例修复前 4.5 秒仅发起 1 次恢复请求。现在保留会话和未发送草稿，只对临时错误退避重试只读状态和订阅，回后台或销毁时撤销定时器，不重发聊天。401 仍走授权失效处理。
- `node mobile-capacitor/e2e-native/pair-chat.mjs --quick-tunnel`：`.alma/chat-avd-QwtGuD/report.json`，进程 exit 0，**29/29**。（历史）独立 Android 36 只读模拟器，同签名从 1.0.4 覆盖到 1.0.7；原生相机权限弹窗、虚拟后摄图像 → ML Kit 扫码、核对六位码、系统键盘、首发、Home 后关闭 Wi-Fi 和移动网络、仍离线时回到聊天、恢复移动数据后再次收发、强停冷启动后再发、撤销后重回配对页。一次配对、三次不同请求、三轮均先看到部分回复再放行终帧，无重复投递。HTTP：exchange 200 ×1、chat poll 200 ×3、mobile/poll 200 ×11；撤销后 401，服务端无 5xx。期间记录 40 次 ERR_ABORTED，包含断网和取消订阅，不代表网络全程无故障。
- 使用真实临时 Cloudflare Quick Tunnel 和生产 WebServiceManager、MobilePairing、WebView、原生存储。桌面批准和 DSH 回复由隔离测试数据驱动，不调用用户的实际会话或付费服务，不是固定域名或实体手机验证。较早的诊断轮使用过模拟扫码结果，不计入通过；最终脚本和成功轮均只接受相机解码。
- 1.0.7 受影响 Node 测试 **73/73**，Chromium 触屏 **13/13**（含新增草稿恢复，模拟原生桥），手机 TypeScript、Vite、Android assembleDebug 和 iOS 资源拷贝成功。下方全仓和原生更新器结果是此次断网修复前的记录，未作为新版全仓或生产更新验收。

## 1.0.8 原生重连与三轮双网实测（2026-12-15）

- 新版增加 Android 原生 OkHttp 有界 JSON HTTPS 桥，仅限应用配对 origin、设备 Bearer（SHA-256 指纹首次与 HTTPS origin 绑定于应用私有存储）、`/api/`、有限响应；无 cookie/重定向/自动鉴权或 POST 重试。SSE 长轮询端点必须传 `transport=poll`，聊天仍按 POST 单次发出。stream、SSE、附件继续用 WebView 流式通道。按 Connectivity active Network 给新连接池隔离连接，消除无线切换后复用半开 HTTP/2 连接。
- 最终原生凭据-origin 固定后的 `node mobile-capacitor/e2e-native/pair-chat.mjs --quick-tunnel --dual --cycles=3 --verify-origin-pin`：`.alma/chat-avd-fYFsvz/report.json`，进程退出码 0，**54/54**（含原生拒绝跨域重放同一 Bearer 的验证）。`network-cycles-final/report.json` 和六张截图已交付。前一轮未绑定 origin 的 `.alma/chat-avd-iNRo9D` 仅作为开发中间记录。已观察：系统相机权限 + ML Kit 相机解码、六码批准；首条消息 partial/final；Android Home 后关两路网络、离线回应用聊天未丢失；恢复 Wi-Fi + 蜂窝；每轮等待桌面会话标题通过真实状态 API 刷新并在 WebView 显示，然后发送、收完整回复，重复 3 轮；强停再冷启动、第五条消息、远程撤销。`POST /api/pair/exchange 200` ×1，`POST /api/chat poll 200` ×5，`GET /api/state 200` ×24，撤销后 state/runtime 各收到 401，设备凭据的 origin 错配验证被原生层拒绝；无需再次扫码。记录到 `ERR_ABORTED` ×2，未逐请求证明原因，不能断言都是主动取消或全程无网络错误；本轮报告记录的 HTTP 响应中无 5xx。
- 最终包每轮从重新启用 Wi-Fi/蜂窝起至系统检测有默认 Android network：1,537–2,530ms；至 WebView `navigator.onLine`：1,550–2,563ms；服务端 GET state 观察：2,197–2,922ms；`recoveryMs` 状态响应完成三轮分别为2,952/2,423/2,437ms；新状态渲染进会话 UI：3,666/2,791/3,084ms。此前 1.0.7 对照在相同双网恢复下 50,955ms、32,413ms，另一轮 >65s 超时。数据来自不同运行轮次，只作为环境内观察，不承诺公网实网速度。
- 本机隔离 WebServiceManager、只读 Android 36 AVD、ML Kit 虚拟后摄、真实 WebView/原生桥、临时 Cloudflare Quick Tunnel；桌面会话是合成只读目录和受控回复，没有发送到用户会话。不是固定自有 CF 域、实体手机或真实业务后端验收。APK v2 验签，版本 `1.0.8 (9)`，SHA-256 `7155d091754dc28dde3605e5318919131cf5fd25dfc7052f9358336020cda724`。
- 另测 `node --test tests/mobileRelayFetch.test.mjs tests/mobileTransportRecovery.test.mjs …` 的原生桥/取消/授权/重连组 **99/99**；Android 与桌面 TS 检查通过；新增滚动恢复 fixture 的触屏用例后 Playwright **14/14**。

## 一致的体验评分口径（主观自评，不是自动测试通过率）

每项 20 分：信息层级、原生交互、可读与触达、状态恢复、跨平台完整性。

| 阶段 | 总分 | 证据与发现 |
|---|---:|---|
| 改造前 | 52/100 | 延续前轮交接的主观基线，完整评分依据未保留；8 条原有触屏用例通过，但不代表产品完整。 |
| 第一轮 | 74/100 | 配对改为整页、分组地址和底部主操作，独立六位核对码，归档底部面板；7/8 用例通过，长归档末行暴露估高问题，不能验收。 |
| 第二轮 | 80/100 | 修复 1201 条虚拟归档的估高与长标题；聊天字体、44 点导航、安全区、键盘可视高度、深色模式和抽屉更新入口；8/8 原流程通过。 |
| 第三轮 | 83/100 | 增补原生更新桥模拟、iOS/Android 分支、限流、过期扫码、网关恢复、320px 深色与横屏；发现导航 0.5px 裁切后修复，12/12 触屏流程通过。iOS 真机未验收，仍扣分。 |
| 最终复核 | 84/100 | 最终构建资源 12/12；手机全部专项回归 139/139；Android 1.0.3→1.0.4 覆盖安装、扫码起停、更新器状态和冷启动通过。配对后的真实在线消息未接真实用户 CF 域名，iOS 真机/Xcode 未验收、全仓 npm test 未通过，保持显著扣分。 |

这些评分只覆盖已检查的界面与交互，不是原生 UIKit 实现证明，也不是商店发布资格。后续最终图像读取受当前环境限制，后两轮主要使用 DOM/几何、交互和功能证据，不冒充逐像素视觉验收。

## 已验证

- 最后一次 `npm run typecheck` 与 `./mobile-capacitor/node_modules/.bin/tsc -p mobile-capacitor/tsconfig.json --noEmit` 均通过，Capacitor Vite 生产构建、Android assembleDebug、iOS 资源同步均通过。
- Android 最终 APK 覆盖了最后一轮扫码恢复与更新器安全修正，已安装且冷启动成功；APKSig v2 验签通过。
- 1.0.4 `mobile-capacitor/e2e/management.spec.ts`：12/12 通过。Chromium 触屏环境、最终打包 Web 资源；原生 bridge 是模拟，不等于 iOS 真机。
- 手机专项单测（中继/更新/客户端/传输恢复）52/52 通过；加入两条仓库来源约束测试后合并口径 59/59 通过。
- Go 客户端 `go test ./...` 通过。Android API 36 模拟器上，真实 Capacitor WebView 读到 1.0.4(5)、AppUpdater 插件可用，更新清单 endpoint 返回 404 时准确显示尚无发布。
- 桌面服务与移动协议集成用例（Go client↔真实 `WebServiceManager` HTTP/SSE handler、配对、消息 dispatch、mid-turn SSE、TLS/CORS、retry/revoke、回到前台及断流恢复）复跑 **28/28 通过**；Go `mobile/internal/client` 与 `transport` packages 均通过。它们使用隔离测试 handler，不是 Android WebView 连到已运行桌面实例的设备级实测。
- 固定中继 6/6 通过：模拟反代、换域后旧令牌失效、重新配对、长轮询和撤销；也覆盖外部 CF 隧道模式。仅本机模拟，不代表用户公网配置通过。
- `git diff --check` 通过。

## 仓库全量单测（最终版本 1.0.8）

- 最终全仓 `npm test` 通过（exit 0）：**18,890 tests、49 suites、18,522 pass、0 fail、368 skipped、0 cancelled**，耗时 `834448.137 ms`（约 13 分 54 秒）。日志 `.alma/npm-test-final-108.log`。
- 期间有一轮误设 600 秒外层时限、在 4,979 项处被截断（`.alma/npm-test-ultimate.log`）；去掉外层时限后完整重跑成功。上面是最终完整 TAP 汇总。
- 最终发布/更新/配对中继/桌面 HTTP+SSE 集成回归 **71/71 PASS**；移动 Go `go test ./...` 通过（client、model、transport 和 mobile app packages）；桌面/手机 TypeScript 检查、mobile Vite 生产构建通过。
- 手机 Web/布局/本地化专项 **146/146**；Android 原生更新器测试包下载安装 **28/28**（旧版受测代码）；最终 1.0.8 APK 原生扫码、聊天、网络中断与跨域拒绝 **54/54**；更新专项新测试源 **43/43**。滚动守卫 195 个容器、0 个未判定。
- 修复旧测试契约、Windows 点目录导致的 asar fixture 失配、Vite test watch 扫描、发布签名解析与移动滚动登记；没有删测试或放宽断言。
- **368 skipped 是项目自身标记为跳过的用例**。全仓通过不等于 iOS 真机/签名通过，也不等于生产 CF/feed 已上线。


## Android 原生在线更新验收（历史 1.0.4 基线；新版 43 项见文首）

- 可复用脚本：`mobile-capacitor/e2e-native/updater-acceptance.mjs`。最终报告：`.alma/updater-e2e-2026-12-14T18-47-10/evidence/REPORT.md`，Android 36 模拟器 `emulator-5586`、真实原生桥和系统安装器，不是 bridge mock。
- HTTPS 全链路 **28/28 PASS**：坏 SHA、截断下载、错误签名、HTTP、同版/错版本号均拒绝且不触碰已装应用；有效 1.0.6(7) 真实下载、UI 进度、系统确认弹窗、点击确认后的升级通过。最后还原至交付版 1.0.4(5)，交付 APK 哈希未变。完整截图/请求字节数/日志见报告目录。
- **生产自动更新尚未在线验收**：报告记录默认 GitHub feed 经代理 302 到 v0.14.5，移动清单资产返回 HTTP 404，直连 fetch failed。28 项的 UI feed 使用临时 Quick Tunnel 测试清单，不是生产发布源；尚无已发布 mobile 清单。
- 脚本临时构建较高版 APK，随后原字节恢复 `build.gradle`；不更改 1.0.4 交付件，不接触实体手机或用户现有 CF 隧道。

## mobile-stable 发布通道与旧客户端兼容（仅代码，未运行）

- 新增 `.github/workflows/mobile-release.yml`：只能从 `main` 手动 `workflow_dispatch`，没有 push/tag/release 自动触发；`permissions: contents: write` 只在 workflow 级。发布不可变 `mobile-v<version>`（只含 APK）和 `mobile-stable`（只含 `pideck-mobile-update.json`），两者都 `--latest=false`。
- 缺任一必需 secret（`MOBILE_SIGNING_KEYSTORE_BASE64`、`MOBILE_STORE_PASSWORD`、`MOBILE_KEY_ALIAS`、`MOBILE_KEY_PASSWORD`、`MOBILE_EXPECTED_CERT_SHA256`）即失败，不回退 debug/自签名。`versionName`/`versionCode` 必须与 `build.gradle` 完全一致，`versionCode` 必须严格大于 stable 当前清单；已存在的 tag/Release 直接拒绝，stable 清单最后 upsert。
- 静态校验：`node --test tests/mobileReleaseWorkflow.test.mjs`、`node --test tests/mobileLegacyUpdateCompat.test.mjs` 通过；workflow YAML 可解析，12 个内嵌 Node 脚本通过语法检查，所有 shell run 块通过 `bash -n`。**未在 GitHub Actions 实际运行**，未创建 tag/Release，未上传 APK 或清单。
- 旧客户端兼容桥（仅接线，未运行）：新构建默认清单改为 `https://github.com/ayuayue/PiDeck/releases/download/mobile-stable/pideck-mobile-update.json`；Mobile Release 在 stable 清单发布后通过 GitHub API `releases/latest` 校验桌面正式 tag 并镜像同字节清单，桌面 Release 在 Windows stable job 资产上传后抓取 `mobile-stable`（404 跳过、其他非 200 失败）并镜像到当前 Release。两处都只更新已有 Release 资产，不创建/替换 Release。
- 生产状态：`mobile-stable` 尚未发布，新旧地址均已通过本机代理请求，HTTP 404；已安装的 1.0.4(5) 仍读旧别名，首次移动稳定发布同步后可发现新版本，不代表可跨签名升级。签名 secrets 尚未齐备，运行发布 workflow 必须人工准备并从 `main` 手动 dispatch，不能自动发布；本次未执行。
- 现有 1.0.4(5) 交付 APK 仍是 debug 签名，不能作为正式更新包。提高 versionCode 不能绕过不同签名限制；切换正式渠道需先妥善处理本地数据，再安装正式包和重新配对。
- 发布前仍需配置 secrets、owner 审阅、从 main 手动 dispatch。

## 交付 APK

- 最终交付 `PiDeck-Mobile-1.0.8-debug.apk`，36,211,802 bytes，SHA-256 `7155d091754dc28dde3605e5318919131cf5fd25dfc7052f9358336020cda724`。Android `1.0.8 (9)` v2 验签通过；主脚本内新稳定清单地址 1 处、旧 latest 清单 0 处。iOS 工程版本 1.0.8(9)，Debug 模拟器和 iphoneos arm64 构建见文首，未签名发行。
- 1.0.7 对照轮 `.alma/chat-avd-sWciAW/report.json` 29/29，重连 49,915ms；随后 WebView 预检慢诊断 `.alma/chat-avd-b7x1Y3/report.json` 预检需 50,955ms 和 32,413ms，某轮 >65s 超时。根因通过 Android 原生有界 HTTPS 和按系统 Network 换连接池修复。最终 1.0.8 三轮报告 `.alma/chat-avd-fYFsvz/report.json` 54/54，渲染恢复分别为 3,666ms、2,791ms、3,084ms；有 2 次 ERR_ABORTED，未逐请求归因，详见 `network-cycles-final/`。

### 原基线

- 文件：`.alma/mobile-delivery/PiDeck-Mobile-1.0.4-debug.apk`
- 版本：`1.0.4`，versionCode `5`，包名 `com.pideck.mobile`，Android minSdk `26`（Android 8）。
- 大小：34,525,220 bytes；SHA-256：`3d8e981e02655087be33e0d6c015429dab3b7d127ff44f370acca319f640a03f`。
- Debug 签名，仅适用于自测 / 侧载，不是 Play Store 可发布签名。

## 发布前仍需外部条件

- 只读环境检查确认当前是 Windows：没有 macOS/Xcode、iOS SDK、Apple 签名证书或连接的 iPhone，工程没有 XCTest target，新增的 `App.xcscheme` 只是构建 scheme。远程编译和启动已通过；仍缺 iPhone 签名与真机、相机、Keychain、实际配对及网络切换验收。
- 固定 CF 配置检查结果是 `configured: false`（域名缺失、凭据缺失）；当前发现的 cloudflared 只代表 Quick Tunnel，不是用户的命名隧道。**临时公网线路已测，用户固定 CF 域名未测**。需要配置自己的 Named Tunnel 或明确启用外部隧道，再测手机配对、消息、后台恢复。
- Android 原生界面没有连到当前桌面实例做真实用户配对/发消息验收：只读检查发现 `0.0.0.0:8765` 上有独立已运行的 PiDeck 桌面服务，无法证明使用隔离测试数据。为避免写入用户设备列表/会话，未连接、未配对、未发消息。本轮改用独立的手机专用端口和只读 AVD，未运行完整 Electron 窗口及真实对话后端。
- 发布真实移动版本清单与同签名 APK，才能接收后续在线更新。本次新增 workflow 与兼容桥但未执行；仍需 secrets、owner 审阅和从 main 手动 dispatch。已安装 1.0.4 仍读旧 `/releases/latest/...`，需靠首次 mobile stable 发布同步到最新桌面 Release；新构建默认读 `mobile-stable`。
- 本次新更新器在 1.0.4 中；1.0.3 没有更新器，可手动安装同签名更新包。
- iOS 只能走 App Store/TestFlight 更新，不能从聊天中下载安装 IPA。

## iOS 编译 CI（本地候选工作流与已运行的隔离分支）

- 新增 `.github/workflows/mobile-ios-ci.yml`：仅在 `main`/`dev` 的 PR、push 触碰 `mobile-capacitor/**` 时运行，也可手动触发；运行在仍受支持的 `macos-15` runner（`macos-14` 已于 2026-11-02 退役），使用镜像默认稳定 Xcode；`permissions: contents: read`，不需要 secrets，不签名、不归档、不发布。
- 工作流用 Node 24（Capacitor CLI 9 要求 >=24）安装仓库与 `mobile-capacitor` 依赖，构建 Web 资源，执行 `npx cap sync ios`（含 `pod install`），然后以 `CODE_SIGNING_ALLOWED=NO` 为 `generic/platform=iOS Simulator` 构建 `App` scheme。
- App target 通过 CocoaPods 链接 Capacitor 插件，因此构建使用 `App.xcworkspace`；同时补交共享 scheme `mobile-capacitor/ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme`，让全新检出也能用 `xcodebuild -scheme App`。它不是 XCTest target，也没有新增测试。
- 本地候选配置与隔离分支触发条件不同。隔离分支上已运行 Xcode 编译与启动检查，最终成功 Run 49447091410；实际工作流见 `ios-ci/mobile-ios-ci.current.yml`，未合并 main。
- 上述编译任务仅覆盖无签名构建与首屏。后续独立功能运行已覆盖模拟器 Keychain，见文首。

仅授权的 iOS 独立分支已推送；未合并或发布。未改动用户真实手机数据。
