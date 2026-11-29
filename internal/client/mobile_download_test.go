package client

import (
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileDownloadChannels(t *testing.T) {
	for _, tt := range []struct{ version, channel string }{
		{"2.0.0", "nsgo-stable"}, {"2.1.0-dev.4", "nsgo-dev"},
	} {
		want := "https://github.com/ayuayue/PiDeck/releases/download/" + tt.channel + "/PiDeck-V2-android-arm64.apk"
		if got := mobileDownloadURL(tt.version); got != want {
			t.Errorf("download for %s = %q, want %q", tt.version, got, want)
		}
	}
}

func TestMobileDownloadLinksNeverIncludeConnectionCredentials(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("clipboard and URL backend assertions use the headless driver")
	}
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.server.Set("https://private.example.test/?token=private-link-token")
		a.token.Set("private-access-token")
		return a.appAccessSection(cx, true)
	}, nsgotest.Size(390, 800))
	screen.Press("id:mobile-download-copy")
	want := mobileDownloadURL(mobileAppVersion())
	if screen.Clipboard != want {
		t.Fatalf("public download clipboard = %q, want %q", screen.Clipboard, want)
	}
	screen.Press("id:mobile-download-android")
	if len(screen.OpenedURLs) != 1 || screen.OpenedURLs[0] != want {
		t.Fatalf("opened public download = %v", screen.OpenedURLs)
	}
	screen.OpenURL = func(string) bool { return false }
	screen.Press("id:mobile-download-android")
	screen.WaitFor("text:无法打开下载，请复制链接后在浏览器中打开。", time.Second)
	screen.Press("id:mobile-download-qr")
	screen.WaitFor("id:mobile-download-qr-image", 5*time.Second)
	image := screen.Find("id:mobile-download-qr-image").Image
	if len(image.Source.Data) == 0 {
		t.Fatal("download QR has no image source")
	}
	decoded, err := decodeQRLink(image.Source.Data)
	if err != nil || decoded != want {
		t.Fatalf("download QR = %q, %v; want public APK URL", decoded, err)
	}
	for _, url := range screen.OpenedURLs {
		if strings.Contains(url, "private") {
			t.Fatal("connection information leaked into public downloads")
		}
	}
}
