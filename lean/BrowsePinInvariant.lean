/-!
# 浏览钉的三条不变量

对应 `src/renderer/src/hooks/timeline/browsePin.ts`，全部是纯函数，
所以可以直接搬进 Lean 4 证明（核心库，不依赖 Mathlib）。

这三条对应三次真机事故：
1. **补偿后钉行回原位** —— 补 `drift` 之后，钉行的偏移应恰好等于期望值；
2. **用户自己滚过就不再补** —— 否则把人焊回扩窗前那一条（上滑失去跟手惯性）；
3. **兜底补偿有界** —— 查不到钉行时按高度差补，但只接受「正值且不超过半屏」，
   否则会把下方内容的增高误当顶部插入（真实会话里一次误补就能推出上千像素，用户看到的是整屏跳动）。
-/

namespace BrowsePin

/-- 钉住的行顶边相对视口顶的偏移。-/
structure Pin where
  /-- 期望偏移：补偿目标。-/
  expected : Int
  deriving Repr

/-- 行相对视口多走了多少：正值 = 行被推下去。-/
def drift (current expected : Int) : Int := current - expected

/-- 把漂移加回 scrollTop。-/
def scrollTopAfter (scrollTop current expected : Int) : Int :=
  scrollTop + drift current expected

/-- **不变量 1**：补偿后钉行回到期望偏移。
    形式：在补偿后的 scrollTop 下，行的偏移 = expected + drift - drift = expected。-/
theorem compensation_restores_expected (offset scrollTop current expected : Int) :
    offset - (scrollTopAfter scrollTop current expected) = (offset - scrollTop) - drift current expected := by
  simp only [scrollTopAfter, drift]
  omega

/-- 更直接的形式：补偿量与漂移互为反号。-/
theorem compensation_cancels_drift (current expected : Int) :
    drift current expected + (-drift current expected) = 0 := by
  omega

/-- **不变量 2**：用户自己滚过就接受新位置，不再回到旧期望值。
    形式：`followAfterUserScroll` 之后，期望值 = 当前偏移，于是漂移为 0，不会再补。-/
def followAfterUserScroll (current : Int) : Pin := { expected := current }

theorem no_compensation_after_user_scroll (current : Int) :
    drift current (followAfterUserScroll current).expected = 0 := by
  simp [drift, followAfterUserScroll]

/-- **不变量 3**：兜底补偿只接受 `0 < delta ≤ viewport/2`。-/
def fallback (expanding : Bool) (previous next viewport : Int) : Option Int :=
  if !expanding then none
  else if previous ≤ 0 then none
  else if next - previous ≤ 0 then none
  else if viewport > 0 ∧ next - previous > viewport / 2 then none
  else some (next - previous)

/-- 值为正：兜底不会给出 0 或负数（负值是内容缩短，补了反而跳）。-/
theorem fallback_positive (e : Bool) (p n v : Int) (r : Int)
    (h : fallback e p n v = some r) : 0 < r := by
  simp only [fallback] at h
  split at h <;> try contradiction
  split at h <;> try contradiction
  split at h <;> try contradiction
  split at h <;> try contradiction
  simp at h
  omega

/-- 有界：给出来的补偿量不超过半屏（这是「不把下方增高误当顶部插入」的判据）。-/
theorem fallback_bounded (e : Bool) (p n v : Int) (r : Int)
    (hv : 0 < v) (h : fallback e p n v = some r) : r ≤ v / 2 := by
  simp only [fallback] at h
  split at h <;> try contradiction
  split at h <;> try contradiction
  split at h <;> try contradiction
  split at h <;> try contradiction
  simp at h
  omega

/-- 不在扩窗中时一律不补（切会话 / 恢复中 / 行被折叠都不该碰 scrollTop）。-/
theorem fallback_none_when_not_expanding (p n v : Int) : fallback false p n v = none := by
  simp [fallback]

end BrowsePin