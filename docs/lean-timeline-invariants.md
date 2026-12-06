**这两个 Lean 定理说明：合并历史与当前窗口后，条数不增不减，新旧顺序会被摆正。**

怎么跑：`lean lean/TimelineMerge.lean`，没有输出就是通过（本机 Lean 4.35.0）。

## 为什么要它

时间线由两段拼成：已经展开的历史，和当前窗口里的消息。拼接时如果旧消息被追加到末尾，
人看到的就是「新的在上、旧的在下」。修法是在拼完后按时间递增重排，时间相同的保持原先后。

这段逻辑在 `src/renderer/src/components/app/appUtils/renderMessageMerge.ts` 里。它是纯函数，
所以可以抽出来用 Lean 说清楚，改坏了能被机械发现。

## 已经证到什么程度

| 结论 | 地位 |
|---|---|
| 排序不改变条数（`sortTicks_length`） | 一般定理，对任意输入成立 |
| 插入一步不改变条数（`insertTick_length`） | 一般定理 |
| 乱序输入排完变成有序（`sortTicks_output_sorted`） | 对三条样例逐条算，`decide` |
| 现场那条：新的在前、旧的在后，排完旧在前（`sortTicks_fixes_reversed_pair`） | 样例，`decide` |
| 时间相同的两条保持原有先后（`sortTicks_is_stable`） | 样例，`decide` |

**没有做到**：对任意输入都自动有序的一般证明。那需要完整的归纳论证，本文件没有写，
所以这里不声称已证。长度守恒是一般定理，顺序只在样例上机械验证。

## 一个被 Lean 当场发现的错

插入的比较写成 `h.ts ≤ t.ts`（已排序的头在前）时，时间相同的两条会被颠倒——
`sortTicks [⟨1000,7⟩, ⟨1000,8⟩]` 得到 id 序列 `[8,7]`。写成 `t.ts ≤ h.ts` 才是稳定排序。

这条错误是 `#eval` 跑出来的，不是读代码推出来的：`sortTicks_is_stable` 现在把它钉住。
