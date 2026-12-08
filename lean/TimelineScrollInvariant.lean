/-!
# 时间线滚动的守恒不变量

这是 e2e（`e2e/timeline-scroll-sweep.spec.ts`）里那条判据的形式化版本：

  屏幕位移 = 上方内容增长 − scrollTop 变化

它同时覆盖两种情况：
- **补页**（上方插进历史）：内容变长 `grown`，若 scrollTop 同步增加 `grown`，那一行屏幕位置不动；
- **用户滚动**（内容不变）：那一行屏幕位置正好等于滚动的反向。

关键在「补偿」：插入多少就把 scrollTop 加多少，读者的那一行才留在原处。
代码里对应 `useTimelineScrollOwnership.ts` 的 `pinViewportAfterPrepend`
与 `f7c59de14` 引入的浏览钉过期闸门。

用 `Int` 而不是 `ℝ`：所有判据都是整像素比较，核心库即可完成证明，不依赖 Mathlib。
-/

namespace Timeline

/-- 读者正在看的那一行：内容坐标系里的偏移。-/
structure Anchor where
  /-- 该行距内容顶部的偏移。-/
  contentOffset : Int
  deriving Repr

/-- 屏幕位置 = 内容偏移 − scrollTop。-/
def screenPos (a : Anchor) (scrollTop : Int) : Int := a.contentOffset - scrollTop

/-- 顶部插入 `grown` 像素：锚点的内容偏移随之增加同样多。-/
def growAbove (a : Anchor) (grown : Int) : Anchor :=
  { a with contentOffset := a.contentOffset + grown }

/-- **守恒定理**：顶部插入 `grown` 且 scrollTop 加了同样多 ⇒ 锚点屏幕位置不变。-/
theorem screenPos_after_compensated_insert (a : Anchor) (grown scrollTop : Int) :
    screenPos (growAbove a grown) (scrollTop + grown) = screenPos a scrollTop := by
  simp only [screenPos, growAbove]
  omega

/-- 不补偿时锚点被推下去 `grown` 像素 —— 这就是用户说的「视角被拽」。-/
theorem screenPos_after_uncompensated_insert (a : Anchor) (grown scrollTop : Int) :
    screenPos (growAbove a grown) scrollTop = screenPos a scrollTop + grown := by
  simp only [screenPos, growAbove]
  omega

/-- 内容不变时，屏幕位移正好是滚动的反向。-/
theorem screenPos_pure_scroll (a : Anchor) (delta scrollTop : Int) :
    screenPos a (scrollTop + delta) = screenPos a scrollTop - delta := by
  simp only [screenPos]
  omega

/-- 复合：先滚 `delta`，再在顶部插入 `grown` 并补偿 ⇒ 屏幕位移只剩 `-delta`。-/
theorem screenPos_scroll_then_insert (a : Anchor) (delta grown scrollTop : Int) :
    screenPos (growAbove a grown) (scrollTop + delta + grown)
      = screenPos a scrollTop - delta := by
  simp only [screenPos, growAbove]
  omega

/-- e2e 判据的残差：实测屏幕位移减去理论屏幕位移。-/
def residual (observed expected : Int) : Int := observed - expected

/-- **残差为零**：补偿量等于插入量时，e2e 那条判据恰好为 0。-/
theorem residual_eq_zero (a : Anchor) (grown delta scrollTop : Int) :
    residual (screenPos (growAbove a grown) (scrollTop + delta + grown))
             (screenPos a scrollTop - delta) = 0 := by
  simp only [residual, screenPos, growAbove]
  omega

/-- 反过来：**不补偿**时残差恰为插入量 —— 这正是第 73 轮实测到的 120px/79px。
    这条给出了「跳多少」与「插入多少」的定量关系，而不只是「有跳」。-/
theorem residual_eq_grown_when_uncompensated
    (a : Anchor) (grown delta scrollTop : Int) :
    residual (screenPos (growAbove a grown) (scrollTop + delta))
             (screenPos a scrollTop - delta) = grown := by
  simp only [residual, screenPos, growAbove]
  omega

end Timeline