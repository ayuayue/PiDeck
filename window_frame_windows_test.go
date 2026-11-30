//go:build windows

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
	"unsafe"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/desktop"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMain(m *testing.M) { nsgotest.Main(m) }

// A borderless-looking view can still leave Windows' colored non-client frame
// around it. Check the native rectangles and resize hits, including a restore.
func TestWindowFrameNoNativeBorder(t *testing.T) {
	if nsgotest.Target() == "" {
		t.Skip("needs a native Windows window")
	}
	home := t.TempDir()
	t.Setenv("PATH", t.TempDir())
	t.Setenv("PIDECK_V2_HOME", home)
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("PIDECK_V2_MOBILE", "0")
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	if err := os.WriteFile(filepath.Join(home, "config.json"), []byte(`{"scanPi":false,"telemetryEnabled":false,"autoModelCatalog":false,"theme":"light"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	var root *core.Scope
	var mounted *core.Signal[bool]
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		root = cx
		mounted = core.NewSignal(cx, true)
		return core.Show{When: mounted.Get, Then: Root}
	}, nsgotest.Size(1200, 800))
	t.Cleanup(func() {
		screen.Post(func() { mounted.Set(false) })
		screen.Settle()
		shutdownHosts()
	})
	windowTitle := fmt.Sprintf("PiDeck window frame test %d", os.Getpid())
	screen.Post(func() { desktop.SetTitle(root, windowTitle) })
	screen.WaitFor("id:window-controls", 5*time.Second)
	user32 := syscall.NewLazyDLL("user32.dll")
	title, err := syscall.UTF16PtrFromString(windowTitle)
	if err != nil {
		t.Fatal(err)
	}
	hwnd, _, _ := user32.NewProc("FindWindowW").Call(0, uintptr(unsafe.Pointer(title)))
	if hwnd == 0 {
		t.Fatal("cannot find the native test window")
	}
	type rect struct{ left, top, right, bottom int32 }
	getWindowRect := user32.NewProc("GetWindowRect")
	getClientRect := user32.NewProc("GetClientRect")
	clientToScreen := user32.NewProc("ClientToScreen")
	sendMessage := user32.NewProc("SendMessageW")
	dpi, _, _ := user32.NewProc("GetDpiForWindow").Call(hwnd)
	if dpi == 0 {
		t.Fatal("cannot read the native window DPI")
	}
	hit := func(selector string, local *core.Point) uintptr {
		t.Helper()
		bounds := screen.FindMounted(selector).Bounds()
		at := core.Point{X: bounds.Size.Width / 2, Y: bounds.Size.Height / 2}
		if local != nil {
			at = *local
		}
		point := struct{ x, y int32 }{
			int32(float64(bounds.Origin.X+at.X)*float64(dpi)/96 + 0.5),
			int32(float64(bounds.Origin.Y+at.Y)*float64(dpi)/96 + 0.5),
		}
		if ok, _, _ := clientToScreen.Call(hwnd, uintptr(unsafe.Pointer(&point))); ok == 0 {
			t.Fatal("cannot locate the native hit-test point")
		}
		packed := uintptr(uint32(uint16(point.x)) | uint32(uint16(point.y))<<16)
		code, _, _ := sendMessage.Call(hwnd, 0x0084, 0, packed) // WM_NCHITTEST
		return code
	}
	clientFrame := func() rect {
		t.Helper()
		var client rect
		origin := struct{ x, y int32 }{}
		if ok, _, _ := getClientRect.Call(hwnd, uintptr(unsafe.Pointer(&client))); ok == 0 {
			t.Fatal("cannot read the native client rectangle")
		}
		if ok, _, _ := clientToScreen.Call(hwnd, uintptr(unsafe.Pointer(&origin))); ok == 0 {
			t.Fatal("cannot locate the native client rectangle")
		}
		return rect{origin.x, origin.y, origin.x + client.right, origin.y + client.bottom}
	}
	for _, state := range []string{"windowed", "restored"} {
		if state == "restored" {
			screen.Press("id:window-maximize")
			screen.WaitFor("id:window-restore", 5*time.Second)
			isZoomed, _, _ := user32.NewProc("IsZoomed").Call(hwnd)
			if isZoomed == 0 {
				t.Fatal("the window did not maximize")
			}
			monitor, _, _ := user32.NewProc("MonitorFromWindow").Call(hwnd, 2)
			info := struct {
				size    uint32
				monitor rect
				work    rect
				flags   uint32
			}{}
			info.size = uint32(unsafe.Sizeof(info))
			if ok, _, _ := user32.NewProc("GetMonitorInfoW").Call(monitor, uintptr(unsafe.Pointer(&info))); ok == 0 {
				t.Fatal("cannot read the monitor work area")
			}
			if got := clientFrame(); got != info.work {
				t.Fatalf("maximized client frame = %+v, want monitor work area %+v", got, info.work)
			}
			screen.Press("id:window-restore")
			screen.WaitFor("id:window-maximize", 5*time.Second)
		}
		var outer rect
		if ok, _, _ := getWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&outer))); ok == 0 {
			t.Fatal("cannot read the native window rectangle")
		}
		if got := clientFrame(); got != outer {
			t.Fatalf("%s client frame = %+v, want the whole window %+v without native borders", state, got, outer)
		}
		bounds := screen.FindMounted("id:shell").Bounds()
		w, h := bounds.Size.Width, bounds.Size.Height
		for _, edge := range []struct {
			name string
			at   core.Point
			want uintptr
		}{
			{"left", core.Point{X: 1, Y: h / 2}, 10},
			{"right", core.Point{X: w - 1, Y: h / 2}, 11},
			{"top", core.Point{X: w / 2, Y: 1}, 12},
			{"top left", core.Point{X: 1, Y: 1}, 13},
			{"top right", core.Point{X: w - 1, Y: 1}, 14},
			{"bottom", core.Point{X: w / 2, Y: h - 1}, 15},
			{"bottom left", core.Point{X: 1, Y: h - 1}, 16},
			{"bottom right", core.Point{X: w - 1, Y: h - 1}, 17},
		} {
			if got := hit("id:shell", &edge.at); got != edge.want {
				t.Errorf("%s %s resize hit = %d, want %d", state, edge.name, got, edge.want)
			}
		}
		if got := hit("id:sidebar-header", nil); got != 2 {
			t.Errorf("%s header hit = %d, want HTCAPTION (2)", state, got)
		}
		screen.Screenshot("window-frame/" + state)
	}
}
