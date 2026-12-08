/-
  刻度窗口与状态栏轮数的关系（PiDeck，2026-12）

  两条被 e2e 实测钉住的事实，这里把它们的算术内核写死，避免以后
  "改成看起来更整齐的写法" 又把窗口机制弄丢。

  背景：SiteMap 那种"两处各算一遍"的 bug（78 轮 / 79 条）根因是同一真值
  存在两个计算点。现在状态栏读 railItems.length（全量），刻度条只画最近
  RAIL_RECENT_TICK_ITEMS 条再加一个顶端入口项。两者故意不同，差异可算。

  这里不建模 DOM，只建模"条数"。DOM 那一层由 e2e 守（rail-count-match）。
-/

namespace RailCount

/-- 刻度条尾部窗口的大小。与 src/renderer/src/components/session/timeline/outlineRailTicks.ts
    里的 RAIL_RECENT_TICK_ITEMS 一致。 -/
def tailWindow : Nat := 30

/-- 窗口起点：总数不足一个窗口时为 0，否则从末尾往前数一个窗口。 -/
def windowStart (total : Nat) : Nat := total - min total tailWindow

/-- 窗口内画出的刻度条数（不含顶端入口项）。 -/
def windowed (total : Nat) : Nat := total - windowStart total

/-- 顶端入口项恒为 1 条（"更早 · 前 N 条" 或 "大纲"）。 -/
def headEntry : Nat := 1

/-- 刻度条实际渲染的根数。 -/
def railTicks (total : Nat) : Nat := windowed total + headEntry

/-- 窗口不超过 tailWindow。 -/
theorem windowed_le_tail (total : Nat) : windowed total ≤ tailWindow := by
  unfold windowed windowStart tailWindow
  omega

/-- 总数不超过窗口时，全部画出（不截断）。 -/
theorem windowed_full_when_small (total : Nat) (h : total ≤ tailWindow) :
    windowed total = total := by
  unfold windowed windowStart
  omega

/-- 总数超过窗口时，恰好画出 tailWindow 条。 -/
theorem windowed_capped_when_large (total : Nat) (h : 30 ≤ total) :
    windowed total = tailWindow := by
  unfold windowed windowStart tailWindow
  omega

/-- e2e 实测形态：40 轮 → 30 + 1 = 31 根刻度。 -/
theorem observed_40 : railTicks 40 = 31 := by
  unfold railTicks windowed windowStart headEntry tailWindow
  decide

/-- 状态栏写的是全部轮数，与刻度根数一般不相等；
    只有当总数不超过窗口时才相等（短会话两边对得上）。 -/
theorem equal_only_when_small (total : Nat) (h : total ≤ tailWindow) :
    railTicks total = total + 1 := by
  unfold railTicks headEntry
  rw [windowed_full_when_small total h]

/-- 长会话下刻度根数恒为 31，与轮数无关：这就是"多出来的刻度从哪来"的答案，
    也是为什么不能断言两边相等。 -/
theorem ticks_constant_for_long (total : Nat) (h : 30 ≤ total) :
    railTicks total = tailWindow + 1 := by
  unfold railTicks headEntry
  rw [windowed_capped_when_large total h]

end RailCount
