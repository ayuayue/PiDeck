/-
  向上翻时的序号单调性（PiDeck，2026-12）

  对应 `src/shared/timelineOrderGate.ts` 的 `detectBackwardsJump`。

  背景：这条判据我写反过一次——把「向上翻序号应当变小」写成变大，
  于是正常路径反而报违规（1200 轮 e2e 里表现为「往回退了：上一屏第 1198 问，
  这一屏第 1199 问」）。构造数据单测能守住那个实现，这里守住那个**数学事实**：

    向上翻，屏幕里看到的轮次序号应当严格递减。

  所以「这一屏首项 ≥ 上一屏首项」与「画面往新处跳了」是同一件事的两面。
  这条等价关系就是判据该不该报的全部依据，与 DOM、与 React 都无关。
-/

namespace TimelineOrder

/-- 两屏的观测：上一屏最靠上的轮次序号，这一屏最靠上的轮次序号。 -/
structure Pair where
  previousFirst : Nat
  currentFirst : Nat
  deriving DecidableEq, Repr

/-- 向上翻时序号严格递减 —— 正常的充要条件。 -/
def decreasing (p : Pair) : Prop := p.currentFirst < p.previousFirst

/-- 判据：这一屏首项没有变小（含相等）。 -/
def looksBackwards (p : Pair) : Prop := p.previousFirst ≤ p.currentFirst

/-- **核心等价**：判据报违规 ⟺ 序号没有严格递减。
    也就是说，判据只可能在「真的没递减」时报，绝不会误报。 -/
theorem backwards_iff_not_decreasing (p : Pair) :
    looksBackwards p ↔ ¬ decreasing p := by
  unfold looksBackwards decreasing
  omega

/-- 反过来：序号严格递减时判据必然沉默。这是「不误报」的正面形式。 -/
theorem no_false_positive (p : Pair) (h : decreasing p) : ¬ looksBackwards p := by
  unfold looksBackwards decreasing at *
  omega

/-- 序号没变（同一屏重复采样）也归入「报违规」。
    实现里确实如此：相等时返回违规。这条钉住那个约定，避免以后有人
    为了「少报一条」把相等悄悄放过。 -/
theorem equal_counts_as_backwards (p : Pair) (h : p.currentFirst = p.previousFirst) :
    looksBackwards p := by
  unfold looksBackwards
  omega

/-- e2e 实测形态：1198 → 1192 是正常的向上翻。 -/
theorem observed_ok : ¬ looksBackwards ⟨1198, 1192⟩ := by
  unfold looksBackwards
  decide

/-- 写反时的形态：1192 → 1199 才是违规。这条正是当初误报的反面。 -/
theorem observed_bad : looksBackwards ⟨1192, 1199⟩ := by
  unfold looksBackwards
  decide

/-- 长串向上翻：只要每一步都严格递减，整串就单调。
    这条说明「逐屏判据」足够，不需要回头重算整个序列。 -/
theorem stepwise_implies_monotone (f : Nat → Nat)
    (h : ∀ n, f (n + 1) < f n) : ∀ a b, a < b → f b < f a := by
  intro a b hab
  induction b with
  | zero => omega
  | succ k ih =>
    rcases Nat.lt_succ_iff_lt_or_eq.mp hab with hlt | heq
    · have := ih hlt
      have := h k
      omega
    · subst heq
      exact h a

end TimelineOrder
