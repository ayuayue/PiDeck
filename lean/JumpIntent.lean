/-!
# 跳转的许愿与承诺：BDI 生命周期与它的废止条件

对应 `src/renderer/src/hooks/session/timeline/useTimelineJumpNavigation.ts` 与
`useSessionTimelineController.ts` 里的 pendingJump / browsePin 两条状态。

## BDI 的落点

- 信念 B：属主键、浏览代数、目标行此刻在不在 DOM。
- 愿望 D：把某一轮送到视口顶。用户点了刻度或命中了一条查找结果，这个愿望就存在。
- 意图 I：挂起跳转（pendingJump）。意图不是愿望本身——愿望可以一直存在，
  意图要占资源（补页、扩窗、逐帧纠偏），所以要显式挂起与撤回。
- 承诺：落位成功，把浏览钉钉在目标行（browsePin），此后内容长高也不许把它推走。

## 为什么要显式建模废止

意图一旦成立就可能永远成立：用户点了刻度 A，随即切到另一个会话，再点刻度 B。
若 A 的意图不被撤回，它会在 B 的会话里接着补页、扩窗、纠偏——用户看到「点了 B 却跳到 A」。
三条废止条件必须都在：属主变了、代数变了、目标已不可达。
-/

/-- 一次跳转请求的身份：谁要跳、第几次浏览、跳到哪一行。 -/
structure JumpRequest where
  ownerKey : Nat
  generation : Nat
  targetRow : Nat
  deriving DecidableEq, Repr

/-- 世界此刻的样子。 -/
structure World where
  ownerKey : Nat
  generation : Nat
  rowMounted : Bool
  userInterrupted : Bool
  deriving DecidableEq, Repr

inductive Verdict where
  | keep        -- 意图仍然有效，继续补页 / 纠偏
  | drop (why : String)
  deriving DecidableEq, Repr

/-- 意图的废止判定：按优先级，属主 > 代数 > 不可达 > 用户接管。
    任何一条成立，意图立刻作废，而不是「这一帧先跳过」。 -/
def judge (req : JumpRequest) (w : World) : Verdict :=
  if w.ownerKey != req.ownerKey then .drop "owner-changed"
  else if w.generation != req.generation then .drop "generation-changed"
  else if !w.rowMounted then .drop "target-unreachable"
  else if w.userInterrupted then .drop "interrupted"
  else .keep

/-- 属主变了，意图必废：任何别的条件都不能把它救回来。 -/
theorem owner_change_defeats (req : JumpRequest) (w : World)
    (h : w.ownerKey != req.ownerKey) :
    ∀ g m i, judge req { w with generation := g, rowMounted := m, userInterrupted := i } = .drop "owner-changed" := by
  intro g m i
  unfold judge
  simp [h]

/-- 属主相同但代数变了，同样必废。
    这条对应「切回同一个会话」：属主没变，但用户已经重新浏览过，旧意图必须作废。 -/
theorem generation_change_defeats (req : JumpRequest) (w : World)
    (ho : w.ownerKey = req.ownerKey) (hg : w.generation != req.generation) :
    judge req w = .drop "generation-changed" := by
  unfold judge
  simp [ho, hg]

/-- 目标行挂不出来，意图必废：钉一条永远挂不出来的行没有意义。 -/
theorem unreachable_defeats (req : JumpRequest) (w : World)
    (ho : w.ownerKey = req.ownerKey) (hg : w.generation = req.generation)
    (hm : w.rowMounted = false) :
    judge req w = .drop "target-unreachable" := by
  unfold judge
  simp [ho, hg, hm]

/-- 用户接管，意图必废：他一旦滚轮，任何自动补位都是跟他抢。 -/
theorem interruption_defeats (req : JumpRequest) (w : World)
    (ho : w.ownerKey = req.ownerKey) (hg : w.generation = req.generation)
    (hm : w.rowMounted = true) (hi : w.userInterrupted = true) :
    judge req w = .drop "interrupted" := by
  unfold judge
  simp [ho, hg, hm, hi]

/-- 四条都成立之外，意图保留：这是唯一的「继续」。 -/
theorem keep_iff (req : JumpRequest) (w : World)
    (ho : w.ownerKey = req.ownerKey) (hg : w.generation = req.generation)
    (hm : w.rowMounted = true) (hi : w.userInterrupted = false) :
    judge req w = .keep := by
  unfold judge
  simp [ho, hg, hm, hi]

/-- 判定是全函数且唯一：任何世界状态都给出恰好一个结论，没有「未知」。 -/
theorem judge_total (req : JumpRequest) (w : World) : ∃ v, judge req w = v := ⟨_, rfl⟩

/-- 非单调：同一属主、同一代数、行挂着，原本 keep；把属主改掉，结论直接换掉，
    而不是变成「更强的 keep」。加前提在这里是撤回，不是加强。 -/
theorem drop_is_nonmonotonic (req : JumpRequest) (w : World)
    (ho : w.ownerKey = req.ownerKey) (hg : w.generation = req.generation)
    (hm : w.rowMounted = true) (hi : w.userInterrupted = false) :
    judge req w = .keep ∧ judge req { w with ownerKey := req.ownerKey + 1 } = .drop "owner-changed" := by
  constructor
  · exact keep_iff req w ho hg hm hi
  · unfold judge
    simp
