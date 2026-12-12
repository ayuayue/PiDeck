# 行为自测指南（不需要等 CI，也不需要跑打包）

本轮修的是「行为」：跳转、补历史、轮次目录。所有判据都是可复跑的命令。
**注意**：Playwright 的 Electron 用例会弹出窗口并抢焦点；我在自动化里被要求不要抢你鼠标和屏幕，
所以下面的 GUI 用例由你自己挑时间跑，我只保证命令与预期写清楚。

## 1. 先跑不弹窗的判据（安全，几秒）

```bash
cd C:/Users/15066212pp/src/PiDeck/jump-rw2
node --test tests/outlineDedupe.test.mjs tests/outlineTurnCountParity.test.mjs \
               tests/outlineDirectorySingleSource.test.mjs tests/sessionTimeline.test.mjs
```

预期：`pass 26` / `fail 0`。

其中 `outlineDedupe` 有一条直接复现你截图里「第 90 项标题与内容错位」的机制：
history 与窗口重叠时，不去重会让同一轮被算两次（naive=4），去重后与无重叠输入等价（fixed=3）。

## 2. 会弹窗的用例（跑之前先关掉手头的事）

每条命令只跑一个文件，便于定位；加 `--workers=1` 避免多窗口互相抢焦点。

| 你要验的行为 | 命令 | 预期 |
| --- | --- | --- |
| 缺口条能自动加载，且带按钮 | `npx playwright test e2e/mid-gap-paging.spec.ts --workers=1` | 2 passed |
| 跳到很远的未加载轮次后上下文连续 | `npx playwright test e2e/jump-far-unloaded.spec.ts --workers=1` | 1 passed |
| 切换会话/恢复位置不乱跳 | `npx playwright test e2e/session-scroll-anchor.spec.ts --workers=1` | 6 passed |
| 向上逐页补历史不拽视角 | `npx playwright test e2e/timeline-scroll-sweep.spec.ts -g "从最上面一路翻到最下面" --workers=1` | **当前会红**：偶发把正在读的行挪 41px（判据 ≤20px） |
| 刻度数与轮次数一致 | `npx playwright test e2e/rail-count-match.spec.ts e2e/rail-last-second-* --workers=1` | passed |

## 3. 手工看（最接近你的真实使用）

装 `release/PiDeck-0.14.4-setup.exe`，然后：

1. 打开一个长会话，滚到中间，看缺口条是否**自己**开始加载；再点一次它是否也加载（按钮保底）。
2. 直接跳到第 1 轮：跳完往上还能不能继续滚出更早的内容（上下文连续）。
3. 一边往上滚一边等加载：正在读的那一行**不应该**被挪走；如果挪了，记下大概像素与当时是否刚跳转过。
4. 看右侧刻度：第 N 个刻度的标题应与第 N 轮提问一致（不错位、不重复）。

## 4. 已知未解决（不假装修好）

- `timeline-scroll-sweep` 的 41px 漂移：需要真实窗口几何才能继续定位，我没有抢屏跑 GUI，
  所以保持「未完成」。上一条路线（几何订阅按尺寸变化帧补）已把失败从 3 项降到 1–2 项。
- 「轮次错位」在真实会话上的复现样本：你截图那个 `bug组0`（sessionId `4ca6cef4-…`）的会话文件
  已不在 `~/.pi/agent/sessions` 索引里，取不到原文，所以我只用合成重叠样本做判据（见第 1 节）。
  如果你能导出那个会话，我可以用它做只读复现（不弹窗）。
