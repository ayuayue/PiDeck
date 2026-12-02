package client

import (
	"strings"
	"testing"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileFileSearchKeepsInput(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "fr-FR")
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = newMobileApp(cx)
		a.fileTitle.Set("main.go")
		a.fileText.Set(strings.Repeat("needle in a file\n", 20))
		a.fileOpen.Set(true)
		return a.fileSheet()
	}, nsgotest.Size(360, 568), nsgotest.Environment(core.Environment{Idiom: core.IdiomPhone, ReduceMotion: true}))
	id := screen.Find("id:mobile-file-find").ID
	screen.Type("id:mobile-file-find", "needle")
	check := func(want string) {
		t.Helper()
		input := screen.Find("id:mobile-file-find")
		if input.ID != id || input.Text != want || !input.Focused {
			t.Fatalf("file search rebuilt or blurred its input: before=%v after=%v text=%q focused=%v", id, input.ID, input.Text, input.Focused)
		}
	}
	check("needle")
	screen.Post(func() { a.fileText.Set(strings.Repeat("new needle in a file\n", 30)) })
	screen.Settle()
	check("needle")
	screen.Type("id:mobile-file-find", " continued")
	check("needle continued")
}
