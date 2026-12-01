package client

import (
	"fmt"
	"strings"
	"testing"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

// Exercise the actual layouts at phone widths, including twice the normal text
// size. Check the pressable's whole frame and its clipping ancestors so a
// wrapped target cannot disappear under the old toolbar's 30-point limit.
func mobileTouchWidths(t *testing.T, check func(*testing.T, core.Points, float32)) {
	t.Helper()
	for _, width := range []core.Points{320, 360, 420} {
		for _, scale := range []float32{1, 2} {
			t.Run(fmt.Sprintf("%v/font%v", width, scale), func(t *testing.T) {
				t.Setenv("PIDECK_V2_HOME", t.TempDir())
				t.Setenv("PIDECK_V2_LANG", "zh-CN")
				check(t, width, scale)
			})
		}
	}
}

func mobileTouchScreen(t *testing.T, width core.Points, scale float32, root func(*core.Scope) core.Node) *nsgotest.App {
	t.Helper()
	return nsgotest.Start(t, root, nsgotest.Size(width, 900),
		nsgotest.Environment(core.Environment{Idiom: core.IdiomPhone, FontScale: scale, ReduceMotion: true}))
}

func assertMobileTouchTargets(t *testing.T, screen *nsgotest.App, width core.Points, ids ...string) {
	t.Helper()
	var targets []*nsgotest.View
	var names []string
	for _, id := range ids {
		selector := "id:" + id
		if strings.HasPrefix(id, "label:") {
			selector = id
		}
		views := screen.QueryMounted(selector)
		if len(views) == 0 {
			t.Errorf("missing touch target %s", id)
		}
		for _, v := range views {
			b := v.WindowFrame()
			minimum := core.Points(44)
			if id == "mobile-send" {
				minimum = 48
			}
			if b.Size.Width < minimum-0.5 || b.Size.Height < minimum-0.5 {
				t.Errorf("%s target = %v, want at least %v × %v", id, b, minimum, minimum)
			}
			if b.Origin.X < -0.5 || b.Origin.Y < -0.5 || b.Origin.X+b.Size.Width > width+0.5 || b.Origin.Y+b.Size.Height > 900.5 {
				t.Errorf("%s escapes %v-point phone: %v", id, width, b)
			}
			for parent := v.Parent; parent != nil; parent = parent.Parent {
				if !parent.Style.Clip {
					continue
				}
				p := parent.WindowFrame()
				if b.Origin.X < p.Origin.X-0.5 || b.Origin.Y < p.Origin.Y-0.5 ||
					b.Origin.X+b.Size.Width > p.Origin.X+p.Size.Width+0.5 || b.Origin.Y+b.Size.Height > p.Origin.Y+p.Size.Height+0.5 {
					t.Errorf("%s target %v is clipped by ancestor %v", id, b, p)
				}
			}
			for i, other := range targets {
				o := other.WindowFrame()
				if min(b.Origin.X+b.Size.Width, o.Origin.X+o.Size.Width)-max(b.Origin.X, o.Origin.X) > 0.5 &&
					min(b.Origin.Y+b.Size.Height, o.Origin.Y+o.Size.Height)-max(b.Origin.Y, o.Origin.Y) > 0.5 {
					t.Errorf("touch targets overlap: %s %v and %s %v", id, b, names[i], o)
				}
			}
			targets = append(targets, v)
			names = append(names, id)
		}
	}
}

func TestMobileTouchComposerLayout(t *testing.T) {
	for _, initial := range []bool{false, true} {
		t.Run(fmt.Sprintf("initial=%v", initial), func(t *testing.T) {
			mobileTouchWidths(t, func(t *testing.T, width core.Points, scale float32) {
				var a *mobileApp
				screen := mobileTouchScreen(t, width, scale, func(cx *core.Scope) core.Node {
					a = newMobileApp(cx)
					a.options.Set(remotewire.Options{Model: "long-model", Thinking: "xhigh", Models: []remotewire.Model{{ID: "long-model", Name: strings.Repeat("长模型名称", 8)}}})
					if initial {
						a.initDraft.Set("第一条消息")
						return core.View{Style: core.Style{Padding: core.Symmetric(0, 20)}, Children: []core.Node{a.initComposer(cx)}}
					}
					a.active.Set("touch-session")
					a.draft.Set("运行中的消息")
					a.running.Set(true)
					a.mode.Set(modePlan)
					return a.composer(cx)
				})
				ids := []string{"mobile-model", "mobile-thinking", "mobile-image", "mobile-plus", "mobile-send"}
				if !initial {
					ids = append(ids, "mobile-stop", "mobile-mode")
				}
				assertMobileTouchTargets(t, screen, width, ids...)
				// Toolbar controls must also stay below the message field.
				field := screen.Find("id:mobile-draft").WindowFrame()
				for _, id := range []string{"mobile-model", "mobile-thinking", "mobile-image", "mobile-plus", "mobile-send"} {
					if b := screen.Find("id:" + id).WindowFrame(); b.Origin.Y < field.Origin.Y+field.Size.Height-0.5 {
						t.Errorf("%s overlaps the message field: %v, field %v", id, b, field)
					}
				}
				screen.Post(func() {
					if initial {
						a.initSending.Set(true)
					} else {
						a.sending.Set(true)
					}
				})
				screen.Settle()
				busy := screen.Find("id:mobile-sending").WindowFrame()
				if busy.Size.Width < 48 || busy.Size.Height < 48 {
					t.Errorf("sending indicator loses the send target's room: %v", busy)
				}
			})
		})
	}
}

func TestMobileTouchHeaderAndMenus(t *testing.T) {
	for _, surface := range []string{"header", "options", "plus", "actions", "session-row"} {
		t.Run(surface, func(t *testing.T) {
			mobileTouchWidths(t, func(t *testing.T, width core.Points, scale float32) {
				var ids []string
				screen := mobileTouchScreen(t, width, scale, func(cx *core.Scope) core.Node {
					a := newMobileApp(cx)
					a.active.Set("touch-session")
					a.activeTitle.Set(strings.Repeat("很长的会话标题", 8))
					s := remotewire.Session{ID: "touch-session", Title: strings.Repeat("会话标题", 8)}
					a.state.Set(remotewire.Snapshot{Projects: []remotewire.Project{{Sessions: []remotewire.Session{s}}}})
					switch surface {
					case "header":
						ids = []string{"mobile-drawer", "mobile-files", "mobile-find", "mobile-active-actions"}
						a.busyMark.Set(true)
						return a.transcriptView(cx)
					case "options":
						ids = []string{"mobile-level", "mobile-backend-row", "mobile-model-row"}
						a.options.Set(remotewire.Options{Thinking: "low", Levels: []string{"low", "xhigh"}, Backends: []remotewire.Backend{{ID: "pi", Name: "pi"}}, Models: []remotewire.Model{{ID: "model", Name: "模型"}}})
						a.optionsOpen.Set(true)
						return a.optionsSheet()
					case "plus":
						ids = []string{"mobile-mode-plan", "mobile-mode-goal", "mobile-imagegen", "mobile-mention", "mobile-enhance", "mobile-predict"}
						a.draft.Set("草稿")
						a.options.Set(remotewire.Options{Tools: []string{"prompt", "predict"}})
						a.composerPlusOpen.Set(true)
						return a.composerPlusSheet()
					case "actions":
						ids = []string{"mobile-act-home", "mobile-act-rename", "mobile-act-pin", "mobile-act-delete"}
						a.actionID.Set(s.ID)
						return a.actionSheet()
					default:
						ids = []string{"mobile-session-actions"}
						return a.mobileSessionRow(cx, s)
					}
				})
				assertMobileTouchTargets(t, screen, width, ids...)
			})
		})
	}
}

func TestMobileTouchAskLayout(t *testing.T) {
	for _, kind := range []string{"simple-confirm", "simple-input", "simple-select", "confirm", "select", "multi_select", "input", "editor"} {
		t.Run(kind, func(t *testing.T) {
			mobileTouchWidths(t, func(t *testing.T, width core.Points, scale float32) {
				var ids []string
				screen := mobileTouchScreen(t, width, scale, func(cx *core.Scope) core.Node {
					a := newMobileApp(cx)
					ask := &remotewire.Ask{Method: strings.TrimPrefix(kind, "simple-"), Title: "请选择下一步"}
					switch kind {
					case "simple-confirm":
						ids = []string{"mobile-ask-deny", "mobile-ask-allow"}
					case "simple-input":
						ids = []string{"mobile-ask-input", "mobile-ask-cancel", "mobile-ask-send"}
					case "simple-select":
						ask.Options = []string{"甲", strings.Repeat("很长的选项", 6)}
						ids = []string{"mobile-ask-option-0", "mobile-ask-option-1", "mobile-ask-cancel"}
					default:
						q := remotewire.AskQuestion{ID: "q1", Type: kind, Question: "请选择或填写回答", Options: []remotewire.AskOption{{Label: "甲", Value: "a"}, {Label: strings.Repeat("很长的选项", 6), Value: "b"}}}
						ask.Method = remotewire.AskMethodBatch
						ask.Questions = []remotewire.AskQuestion{q}
						ids = []string{"mobile-ask-close", "mobile-ask-skip-0", "mobile-ask-cancel", "mobile-ask-submit"}
						switch kind {
						case "confirm":
							ids = append(ids, "label:是", "label:否")
						case "select", "multi_select":
							ids = append(ids, "mobile-ask-option")
						default:
							ids = append(ids, "mobile-ask-input")
						}
					}
					a.ask.Set(ask)
					return a.askCard(cx)
				})
				assertMobileTouchTargets(t, screen, width, ids...)
				if kind == "simple-select" {
					button := screen.Find("id:mobile-ask-option-1").WindowFrame()
					label := screen.Find("text:" + strings.Repeat("很长的选项", 6)).WindowFrame()
					if label.Origin.Y < button.Origin.Y-0.5 || label.Origin.Y+label.Size.Height > button.Origin.Y+button.Size.Height+0.5 {
						t.Errorf("long option label escapes its touch target: label %v, button %v", label, button)
					}
				}
			})
		})
	}
}

func TestMobileTouchEdgesDispatchOnlyIntendedAction(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	counts := map[string]int{}
	var a *mobileApp
	screen := mobileTouchScreen(t, 320, 2, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.active.Set("touch-session")
		a.drawerOpen.Set(true)
		button := func(id string) func() { return func() { counts[id]++ } }
		return core.View{TestID: "touch-root", Children: []core.Node{
			a.pageHeader(cx, "很长的会话标题", "",
				a.pressIcon(lucide.Ellipsis, "菜单", 34, 16, nil, button("menu"), "touch-menu")),
			a.composerCard(cx, composerSource{
				draft: func() string { return "消息" }, setDraft: func(string) {}, pending: func() []remotewire.Image { return nil },
				pick: button("image"), send: button("send"), sending: func() bool { return false }, running: func() bool { return true },
				stop: button("stop"), openOptions: func(thinking bool) {
					if thinking {
						counts["thinking"]++
					} else {
						counts["model"]++
					}
				},
			}),
			a.askQuestionRow(cx, 0, remotewire.AskQuestion{ID: "q1", Type: "confirm", Question: "继续吗？"}, false),
			a.mobileSessionRow(cx, remotewire.Session{ID: "row-session", Title: "会话菜单"}),
		}}
	})
	for _, action := range []struct{ id, counter string }{
		{"mobile-model", "model"}, {"mobile-thinking", "thinking"}, {"mobile-image", "image"},
		{"mobile-stop", "stop"}, {"mobile-send", "send"}, {"touch-menu", "menu"},
	} {
		for _, right := range []bool{false, true} {
			before := map[string]int{}
			for key, value := range counts {
				before[key] = value
			}
			b := screen.Find("id:" + action.id).Bounds()
			point := core.Point{X: 1, Y: b.Size.Height / 2}
			if right {
				point.X = b.Size.Width - 1
			}
			screen.PressAt("id:"+action.id, point)
			for _, key := range []string{"model", "thinking", "image", "stop", "send", "menu"} {
				want := before[key]
				if key == action.counter {
					want++
				}
				if counts[key] != want {
					t.Fatalf("edge press on %s changed %s to %d, want %d", action.id, key, counts[key], want)
				}
			}
		}
	}
	skip := "id:mobile-ask-skip-0"
	b := screen.Find(skip).Bounds()
	screen.PressAt(skip, core.Point{X: 1, Y: b.Size.Height / 2})
	if answer, ok := a.askAnswer("q1"); !ok || !answer.Skipped {
		t.Fatalf("skip edge did not skip the question: %+v, exists=%v", answer, ok)
	}
	b = screen.Find(skip).Bounds()
	screen.PressAt(skip, core.Point{X: b.Size.Width - 1, Y: b.Size.Height / 2})
	if answer, ok := a.askAnswer("q1"); ok && answer.Skipped {
		t.Fatal("opposite skip edge did not cancel skipping")
	}
	// The enlarged trailing action must keep the parent session row from
	// opening that session or closing the drawer.
	for _, right := range []bool{false, true} {
		screen.Post(func() { a.actionID.Set("") })
		screen.Settle()
		b := screen.Find("id:mobile-session-actions").Bounds()
		point := core.Point{X: 1, Y: b.Size.Height / 2}
		if right {
			point.X = b.Size.Width - 1
		}
		screen.PressAt("id:mobile-session-actions", point)
		if a.actionID.GetUntracked() != "row-session" || a.active.GetUntracked() != "touch-session" || !a.drawerOpen.GetUntracked() {
			t.Fatalf("session action triggered its parent: action=%q, active=%q, drawer=%v", a.actionID.GetUntracked(), a.active.GetUntracked(), a.drawerOpen.GetUntracked())
		}
	}
}
