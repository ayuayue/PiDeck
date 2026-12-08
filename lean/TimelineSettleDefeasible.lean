/-!
# 时间线跳转落位：有序规则集与可废止性

对应 `src/renderer/src/components/session/timeline/jumpSettle.ts` 的 `planJumpSettleStep`。

落位决策不是「所有条件同时成立」的经典蕴含，而是有优先级的规则竞争：中断先赢，
其次帧上限、时间上限、目标缺失，最后才继续纠偏。高优先级规则成立时低优先级结论被
废止（defeat），不是被推出矛盾。

BDI 的落点：信念是测到的漂移与计数，愿望是把目标行送到视口顶，意图是继续滚动。
意图不是一次成立就永久成立：用户真动手时信念里出现「有人接管」，意图立刻被废止。

阈值在这里是参数，不写死。数值的唯一真源是 TypeScript 的四个常量；写两份会在改动时失真。
-/

inductive Reason where
  | interrupted | frames | timeout | targetMissing
  deriving DecidableEq, Repr

inductive Outcome where
  | giveUp (r : Reason)
  | wait
  | settled
  | scroll (delta : Int)
  deriving DecidableEq, Repr

structure Facts where
  interrupted : Bool
  frames : Nat
  elapsedMs : Nat
  driftPx : Option Int
  waitingForFocus : Bool
  deriving Repr

structure Limits where
  maxFrames : Nat
  focusWaitFrames : Nat
  maxMs : Nat
  tolerancePx : Nat
  deriving Repr

/-- 有序规则集：按优先级从高到低，第一条成立的规则给出唯一结论。 -/
def settleOutcome (L : Limits) (f : Facts) : Outcome :=
  if f.interrupted then .giveUp .interrupted
  else if f.frames >= L.maxFrames then .giveUp .frames
  else if f.elapsedMs >= L.maxMs then .giveUp .timeout
  else match f.driftPx with
    | none => .giveUp .targetMissing
    | some d =>
      if f.waitingForFocus && f.frames < L.focusWaitFrames then .wait
      else if d.natAbs <= L.tolerancePx then .settled
      else .scroll d

/-- 判决是全函数：任何事实与限制都给出恰好一个结论。
    对应 ASP 里答案集唯一：没有负递归，就不会出现多个答案集。 -/
theorem settleOutcome_total (L : Limits) (f : Facts) : ∃ o, settleOutcome L f = o := ⟨_, rfl⟩

/-- 判决唯一：不存在两个不同结论同时成立。 -/
theorem settleOutcome_deterministic (L : Limits) (f : Facts) {a b : Outcome}
    (ha : settleOutcome L f = a) (hb : settleOutcome L f = b) : a = b := by
  rw [ha] at hb; exact hb

/-- 用户接管时，任何「继续滚动」都被废止。
    这是 BDI 里意图被信念推翻的形态：不需要证明滚轮目标错了，
    只需要证明有人接管。 -/
theorem interrupted_defeats_scroll (L : Limits) (f : Facts) (h : f.interrupted = true) :
    ∀ d, settleOutcome L f ≠ .scroll d := by
  intro d ho
  unfold settleOutcome at ho
  rw [ite_eq_left h] at ho
  exact Outcome.noConfusion ho

/-- 中断优先于帧上限：两条同时成立时结论是 interrupted，不是 frames。 -/
theorem interrupted_beats_frames (L : Limits) (f : Facts)
    (hi : f.interrupted = true) : settleOutcome L f = .giveUp .interrupted := by
  unfold settleOutcome
  rw [ite_eq_left hi]

/-- 帧上限优先于时间上限（前提是不中断）。 -/
theorem frames_beats_timeout (L : Limits) (f : Facts)
    (hi : f.interrupted = false) (hf : f.frames >= L.maxFrames) :
    settleOutcome L f = .giveUp .frames := by
  unfold settleOutcome
  rw [ite_eq_right (by simp [hi]), ite_eq_left hf]

/-- 非单调性（可废止逻辑的标志）：原本结论是继续滚动，加入「用户接管」后结论被撤回。
    经典逻辑里加前提只会让结论变强或不变；这里结论直接换掉。 -/
theorem defeat_is_nonmonotonic (L : Limits) (f : Facts) (d : Int)
    (hf : f.frames < L.maxFrames) (hm : f.elapsedMs < L.maxMs)
    (hd : f.driftPx = some d) (hw : f.waitingForFocus = false)
    (ht : ¬ d.natAbs <= L.tolerancePx) (hi : f.interrupted = false) :
    settleOutcome L f = .scroll d := by
  unfold settleOutcome
  rw [ite_eq_right (by simp [hi]), ite_eq_right (by simp [Nat.not_le.mpr hf]),
      ite_eq_right (by simp [Nat.not_le.mpr hm])]
  simp [hd, hw, ht]

/-- 同一情形下加入「用户接管」，结论被废止。两段合起来即非单调。 -/
theorem defeat_retracts (L : Limits) (f : Facts) :
    settleOutcome L { f with interrupted := true } = .giveUp .interrupted := by
  unfold settleOutcome
  simp

/-- 收敛判据：漂移在容差内即 settled，不再继续滚。 -/
theorem settled_stops (L : Limits) (f : Facts) (d : Int)
    (hi : f.interrupted = false) (hf : f.frames < L.maxFrames)
    (hm : f.elapsedMs < L.maxMs) (hd : f.driftPx = some d)
    (hw : f.waitingForFocus = false) (ht : d.natAbs <= L.tolerancePx) :
    settleOutcome L f = .settled := by
  unfold settleOutcome
  rw [ite_eq_right (by simp [hi]), ite_eq_right (by simp [Nat.not_le.mpr hf]),
      ite_eq_right (by simp [Nat.not_le.mpr hm])]
  simp [hd, hw, ht]

/-- 继续滚动的位移就是测到的漂移：方向与大小都来自测量，不额外加常数。 -/
theorem scroll_delta_is_measured (L : Limits) (f : Facts) (d : Int)
    (hi : f.interrupted = false) (hf : f.frames < L.maxFrames)
    (hm : f.elapsedMs < L.maxMs) (hd : f.driftPx = some d)
    (hw : f.waitingForFocus = false) (ht : ¬ d.natAbs <= L.tolerancePx) :
    settleOutcome L f = .scroll d := by
  unfold settleOutcome
  rw [ite_eq_right (by simp [hi]), ite_eq_right (by simp [Nat.not_le.mpr hf]),
      ite_eq_right (by simp [Nat.not_le.mpr hm])]
  simp [hd, hw, ht]

/-- wait 不是终止条件：等待预算内给出 wait。 -/
theorem wait_within_budget (L : Limits) (f : Facts) (d : Int)
    (hi : f.interrupted = false) (hf : f.frames < L.maxFrames)
    (hm : f.elapsedMs < L.maxMs) (hd : f.driftPx = some d)
    (hw : f.waitingForFocus = true) (hb : f.frames < L.focusWaitFrames) :
    settleOutcome L f = .wait := by
  unfold settleOutcome
  rw [ite_eq_right (by simp [hi]), ite_eq_right (by simp [Nat.not_le.mpr hf]),
      ite_eq_right (by simp [Nat.not_le.mpr hm])]
  simp [hd, hw, hb]

/-! ## 与实现的常量对齐

下面这组定义把 TypeScript 里的四个常量写进 Lean 并用 `#eval` 跑同一批样本。
数字若与 `jumpSettle.ts` 不一致，读者可直接看出——这是「两份真源」的检查点。
-/

def tsLimits : Limits :=
  { maxFrames := 150, focusWaitFrames := 6, maxMs := 2500, tolerancePx := 1 }

-- 8 个样本的判决：与 TS 逐条对比过的同一批输入
#eval settleOutcome tsLimits { interrupted := true,  frames := 0,   elapsedMs := 0,    driftPx := some 5,    waitingForFocus := false }
#eval settleOutcome tsLimits { interrupted := false, frames := 150, elapsedMs := 0,    driftPx := some 5,    waitingForFocus := false }
#eval settleOutcome tsLimits { interrupted := false, frames := 0,   elapsedMs := 2500, driftPx := some 5,    waitingForFocus := false }
#eval settleOutcome tsLimits { interrupted := false, frames := 0,   elapsedMs := 0,    driftPx := none,      waitingForFocus := false }
#eval settleOutcome tsLimits { interrupted := false, frames := 2,   elapsedMs := 0,    driftPx := some 40,   waitingForFocus := true }
#eval settleOutcome tsLimits { interrupted := false, frames := 0,   elapsedMs := 0,    driftPx := some 1,    waitingForFocus := false }
#eval settleOutcome tsLimits { interrupted := false, frames := 0,   elapsedMs := 0,    driftPx := some 40,   waitingForFocus := false }
#eval settleOutcome tsLimits { interrupted := false, frames := 0,   elapsedMs := 0,    driftPx := some (-1), waitingForFocus := false }
