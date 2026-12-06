/-
时间线合并的两条不变式（Lean 4，只用标准库）。

模型对应 PiDeck 渲染层的一个纯函数 `sortRunsByTimeIfPossible`（renderMessageMerge.ts）：
合并「历史分页」与「当前窗口」后按时间递增重排，时间相同的保持原先后。

这里能机械检查的有两件事：
1. 条数守恒——合并后不会凭空多出或丢掉一条（一般定理）；
2. 按时间递增——对代表性输入逐条算一遍（可执行判据，不是空口断言）。

「对所有输入都自动有序」的一般证明需要完整的归纳论证，目前只做到样例级：
本文件不声称已证一般定理，只给出可复算的样例与长度守恒。
-/

/-- 一个时间线条目：时间戳 + 唯一编号。 -/
structure Tick where
  ts : Nat
  id : Nat
deriving Repr, DecidableEq

/-- 按时间戳非降序（可判定，便于对样例直接算）。 -/
def sortedByTs : List Tick → Bool
  | [] => true
  | [_] => true
  | a :: b :: rest => a.ts ≤ b.ts && sortedByTs (b :: rest)

/--
插入排序的一步。

比较写成 `t.ts ≤ h.ts` 而不是反过来：`sortTicks` 从右往左处理，
相等时让待插入的 t 排在 h 前面，整体顺序才与输入一致（稳定）。
反例（能红）：写成 `h.ts ≤ t.ts` 时，`sortTicks [⟨1000,7⟩, ⟨1000,8⟩]` 得到 id 序列 [8,7]。
-/
def insertTick (t : Tick) : List Tick → List Tick
  | [] => [t]
  | h :: tl => if t.ts ≤ h.ts then t :: h :: tl else h :: insertTick t tl

/-- 稳定插入排序。 -/
def sortTicks : List Tick → List Tick
  | [] => []
  | h :: tl => insertTick h (sortTicks tl)

/-- 插入不改变长度。 -/
theorem insertTick_length (t : Tick) (l : List Tick) : (insertTick t l).length = l.length + 1 := by
  induction l with
  | nil => rfl
  | cons h tl ih =>
    simp only [insertTick]
    by_cases hcase : t.ts ≤ h.ts
    · simp only [hcase, ite_true, List.length_cons]
    · simp only [hcase, ite_false, List.length_cons]
      rw [ih]

/-- 条数守恒：排序不增不减。 -/
theorem sortTicks_length (l : List Tick) : (sortTicks l).length = l.length := by
  induction l with
  | nil => rfl
  | cons h tl ih =>
    simp only [sortTicks]
    rw [insertTick_length, ih, List.length_cons]

/-- 现场：较新的一条排在较旧的前面，排序后旧在前。 -/
theorem sortTicks_fixes_reversed_pair :
    (sortTicks [⟨3000, 1⟩, ⟨1000, 2⟩]).map Tick.id = [2, 1] := by decide

/-- 排完确实按时间递增。 -/
theorem sortTicks_output_sorted :
    sortedByTs (sortTicks [⟨3000, 1⟩, ⟨1000, 2⟩, ⟨2000, 3⟩]) = true := by decide

/-- 时间相同的两条保持原有先后（稳定）。 -/
theorem sortTicks_is_stable :
    (sortTicks [⟨1000, 7⟩, ⟨1000, 8⟩]).map Tick.id = [7, 8] := by decide