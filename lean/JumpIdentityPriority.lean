/-!
# 跳转身份解析的优先级不变量

对应 `src/renderer/src/components/session/timeline/jumpTarget.ts` 的
`resolveJumpMessageIndex`（`kind = "unknown"` 分支）：

```ts
return index.entry.get(target.id) ?? index.message.get(target.id) ?? -1;
```

为什么必须 entryId 优先：entryId 是会话文件里的稳定身份，
messageId 是投影 id，重投影（压缩、合并、重新分组）会变。
如果两者冲突时取了 messageId，跳转就会在重投影后落到别的轮。

这里把「优先级」与三条可观测性质一起证明，并用 `decide` 给出具体样例。
-/

namespace Jump

/-- 两层查找表：entry 层永远先于 message 层。-/
structure Index where
  entry : List (Nat × Nat)
  message : List (Nat × Nat)
  deriving Repr

def lookup (table : List (Nat × Nat)) (key : Nat) : Option Nat :=
  table.lookup key

/-- 与 TS 的 `??` 链一致：entry 命中就用它，否则 message，再否则 none。-/
def resolve (idx : Index) (key : Nat) : Option Nat :=
  match lookup idx.entry key with
  | some v => some v
  | none => lookup idx.message key

/-- **优先级**：entry 层有记录时，结果就是 entry 层的值，与 message 层写什么无关。-/
theorem resolve_prefers_entry (idx : Index) (key v : Nat)
    (h : lookup idx.entry key = some v) :
    resolve idx key = some v := by
  simp [resolve, h]

/-- entry 层没有时，退到 message 层。-/
theorem resolve_falls_back_to_message (idx : Index) (key v : Nat)
    (h : lookup idx.entry key = none) (hm : lookup idx.message key = some v) :
    resolve idx key = some v := by
  simp [resolve, h, hm]

/-- 两层都没有 ⇒ 与 TS 的 `-1` 对应（这里用 none）。-/
theorem resolve_none_when_absent (idx : Index) (key : Nat)
    (h : lookup idx.entry key = none) (hm : lookup idx.message key = none) :
    resolve idx key = none := by
  simp [resolve, h, hm]

/-- **重投影稳定性**：只要 entry 层不变，message 层怎么改都不影响解析结果。
    这正是「压缩/合并后 messageId 会变、跳转必须仍然落对」的形式化。-/
theorem resolve_stable_under_message_reprojection (idx : Index) (key : Nat) (rep : List (Nat × Nat))
    (h : lookup idx.entry key ≠ none) :
    resolve idx key = resolve { idx with message := rep } key := by
  simp only [resolve]
  split <;> simp_all

/-- 具体样例：entry 与 message 冲突时取 entry。-/
example :
    resolve { entry := [(7, 1)], message := [(7, 99)] } 7 = some 1 := by
  decide

/-- 具体样例：只有 message 时取 message。-/
example :
    resolve { entry := [], message := [(7, 99)] } 7 = some 99 := by
  decide

/-- 具体样例：都没有时退化为 none。-/
example : resolve { entry := [(1, 1)], message := [(2, 2)] } 3 = none := by
  decide

end Jump