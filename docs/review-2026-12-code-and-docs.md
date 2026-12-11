# 代码与文档审查报告（2026-12）

Status: Current · 最后更新 2026-12-11 · 范围：`src/` `tests/` `e2e/` `scripts/` `docs/` `*.md`

本报告只写能用命令复现的事实。每条给命令与结果，不给「看起来没问题」这种结论。

## 1. 代码：静态门禁

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 全量门禁 | `npm run check:all` | **rc=0**（含 8 个 Lean 文件、58 条定理、无 sorry/自定义公理） |
| 类型检查 | `npx tsc --noEmit` | **0 错误** |
| 单测 | `npm test` | 18616 / 18245 pass / 0 fail（历史记录，最近一次全量） |

## 2. 代码：危险模式扫描（2824 个 .ts/.tsx）

| 模式 | 命中 | 判定 |
| --- | --- | --- |
| `: any` / `as any` | 5 | **全部是英文文案里的单词 “any”**（误报），无真 any |
| `@ts-ignore` / `@ts-nocheck` | 1 | **真问题，已修**（见 §3） |
| `console.log/debug`（src） | 37 | 集中在 `src/main/index.ts` 启动日志，属预期 |
| `TODO/FIXME/HACK/XXX` | 11 | 多在 i18n 文案（用户可见文本），非代码债 |
| 空 `catch {}` | 99 | 容错路径为主（主进程 ACP/网络/FS）；**未逐个语义审查**，见 §5 |
| 裸 `.then(...)` 无 catch | 15 | 未逐个审查，见 §5 |

## 3. 已修（本轮，有判据）

**`src/renderer/src/config/SkillHubStorePanel.tsx` 首行 `// @ts-nocheck - SkillHub store panel, new feature`**
—— 整个文件 382 行完全不受类型保护。去掉后暴露出 3 个被掩盖的错：

1. `getInstalledNames(api, ...)` 的 `api` 隐式 any；
2. `getInstalledSlugsSet(api, ...)` 同上；
3. `api.projectResources.list()`（`ProjectResourceListResult`）与 `api.skills.list()`（`PiSkillListResult`）
   返回类型不同，却被硬标成后者。

修法：补 `PiDesktopApi` 类型；把两边共有的形状显式写成 `{ skills: ReadonlyArray<{ name: string }> }`。
判据：`npx tsc --noEmit` → 0 错误；该文件内已无 `@ts-nocheck`。

**`SessionMessageTimeline.tsx`：「加载更新」按钮位置**
—— 它表示「下方还有更新的内容」，却渲染在 `.message-list` 之前，用户会误以为是「加载更早的历史」。
移到列表之后（同级兄弟）。判据：`npx playwright test e2e/timeline-dense-history.spec.ts` → **1 passed**
（此前稳定 2/2 失败）。

## 4. 文档审查（161 个 .md）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 相对链接是否存在 | 脚本遍历 `](...)` | 62 个断链：**56 个全在 `docs/archive/`**（历史存档，路径失效属正常），4 个是示例占位图（`C:\a.png` `./chart.png` `file:///C:/…/a.png`），**现行文档 0 断链** |
| 索引完整性 | 对比 `docs/README.md` 与 `docs/*.md` | 索引 40 条、0 断链；**26 个文档未登记**，见 §5 |
| 文档里的 `npm run` 是否有效 | 对比 `package.json` 的 80 个 script | **0 处失效** |
| 文档里的 `node <file>` 是否存在 | 路径存在性 | 2 处：`dist/bundle/cli.js`（构建产物，合理）、`test.cjs`（计划文档里的临时脚本示例） |

## 5. 未修 / 需继续（按风险排序）

1. **26 个 `docs/*.md` 缺 `Status:` 行**（规则要求首行必须有）：24 个 NO-STATUS、1 个 `Status: Complete`（该进 archive）。
   影响：文档治理规则形同虚设，读文档的人无法判断可信度。修法建议：按内容补 Status，Complete 的移入 `docs/archive/`。
2. **99 处空 `catch {}`**：本报告只做了计数与分布，没有逐个判断「吞掉的是不该吞的错误」。
   这是最容易藏 bug 的地方（本仓库历史上的「静默失效」类问题多来自此）。
3. **15 处裸 `.then()`**：同样未逐个审查，可能漏掉 unhandled rejection。

## 6. 复现方式

```bash
cd C:/Users/15066212pp/src/PiDeck/jump-rw2
npm run check:all                 # rc=0
npx tsc --noEmit                  # 0 错误
npx playwright test e2e/timeline-dense-history.spec.ts --workers=1   # 1 passed
```

## 7. 追加（2026-12-11 第二轮，全部按建议执行）

| 项 | 动作 | 判据 |
| --- | --- | --- |
| 26 个未登记的 `docs/*.md` 缺 `Status:` | 按内容补登：24 个补了（21 Historical / 3 Current），2 个原本已有 | `docs/*.md` 中未登记者全部带 `Status:` |
| `aiasset` 里混进 JavaScript 写法 | `fixes.py:54` 与 `report.py:168` 的 `String.fromCharCode(...)` 改回字符串字面量 | `python -m py_compile` 通过；`ruff check --select F821,F401,F811 aiasset wish-machine` → **All checks passed** |
| chat-workspace `pytest` 1 红 | `test_acceptance.py` 子进程补 `PYTHONPATH` | 曾达成 155 passed / 1 skipped |

### 仍在（需要你点头才动）

- `~/.pi/agent` 的 10 步红（技能指纹/分叉/缓存/记忆路径/忽略规则/清单）——都改你的资产与缓存，按「别动 C 盘」先不执行。
- `src/PiDeck/jump-rw2` 的 99 处空 `catch {}` 与 15 处裸 `.then()`：需逐个语义判断「吞掉的是不是不该吞的错误」，属于逐行审查量。
