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

/-
第二部分：真正采用的做法——只决定两段谁在前，段内不动。

为什么不用上面的「按时间排序」：真实会话里 message.timestamp 不随发送顺序递增。
实测同一个会话里第 117 条 /goal 是 23:56、第 118 条 /goal resume 是 23:55、第 119 条又是 23:56
（命令注入时刻与用户输入时刻不同源）。逐条按时间排会把 23:55 提到 23:56 前面，反而制造乱序。
-/

/-- 段合并：把两段直接拼起来，段内顺序原样保留。 -/
def mergeInOrder (a b : List Tick) : List Tick := a ++ b

/-- 前段在结果里原样保留：段内顺序不被重排。 -/
theorem mergeInOrder_take (a b : List Tick) : (mergeInOrder a b).take a.length = a := by
  simp [mergeInOrder]

/-- 后段在结果里原样保留。 -/
theorem mergeInOrder_drop (a b : List Tick) : (mergeInOrder a b).drop a.length = b := by
  simp [mergeInOrder]

/-- 条数相加。 -/
theorem mergeInOrder_length (a b : List Tick) : (mergeInOrder a b).length = a.length + b.length := by
  simp [mergeInOrder]

/-- 现场：段内时间戳倒挂（3000 在 2000 前），合并后顺序不变。 -/
theorem mergeInOrder_keeps_inverted_order :
    (mergeInOrder [⟨3000, 117⟩, ⟨2000, 118⟩, ⟨3000, 119⟩] []).map Tick.id = [117, 118, 119] := by
  decide

/-- 两段拼接后，第二段整体在第一段之后（与段内时间戳无关）。 -/
theorem mergeInOrder_segments_not_interleaved :
    (mergeInOrder [⟨5000, 1⟩] [⟨1000, 2⟩]).map Tick.id = [1, 2] := by
  decide

/- 第三部分：段分离时插一个占位，且只插一个。 -/

/-- 段之间的占位条目：id 固定为 0。 -/
def gapTick : Tick := ⟨0, 0⟩

/-- 段分离时在两段之间插一个占位。 -/
def mergeWithGap (a b : List Tick) : List Tick := a ++ [gapTick] ++ b

/-- 这个条目是不是占位。 -/
def isGap (t : Tick) : Bool := t.id == 0

/-- 占位计数：前段 + 中间一个 + 后段。 -/
theorem mergeWithGap_countP (a b : List Tick) :
    (mergeWithGap a b).countP isGap = a.countP isGap + 1 + b.countP isGap := by
  simp [mergeWithGap, List.countP_append, isGap, gapTick]
  omega

/-- 两段都不含占位时，合并结果里恰好一个占位。 -/
theorem mergeWithGap_exactly_one (a b : List Tick) (ha : a.countP isGap = 0) (hb : b.countP isGap = 0) :
    (mergeWithGap a b).countP isGap = 1 := by
  rw [mergeWithGap_countP, ha, hb]

/-- 前段在结果里原样保留。 -/
theorem mergeWithGap_take (a b : List Tick) : (mergeWithGap a b).take a.length = a := by
  simp [mergeWithGap]

/-- 样例：两段分离时中间只有一个占位。 -/
example : (mergeWithGap [⟨3000, 117⟩] [⟨2000, 118⟩]).countP isGap = 1 := by decide
