package client

import (
	"bytes"
	"strings"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
	qrcode "github.com/skip2/go-qrcode"
)

const androidDownloadName = "PiDeck-V2-android-arm64.apk"

// NSGo channels are separate from the repository's Electron release marked latest.
func mobileReleaseChannel(version string) string {
	if strings.Contains(version, "-dev") {
		return "nsgo-dev"
	}
	return "nsgo-stable"
}

func mobileDownloadURL(version string) string {
	return "https://github.com/ayuayue/PiDeck/releases/download/" + mobileReleaseChannel(version) + "/" + androidDownloadName
}

func (a *mobileApp) mobileDownloadSection(cx *core.Scope) core.Node {
	colors := ui.ColorsOf(cx)
	link := mobileDownloadURL(mobileAppVersion())
	notice := core.NewSignal(cx, "")
	showQR := core.NewSignal(cx, false)
	qr := core.NewSignalFunc(cx, []byte(nil), bytes.Equal)
	open := func(url string) {
		cx.OpenURL(url, func(opened bool) {
			cx.Post(func() {
				if !opened {
					notice.Set(apptext.T("无法打开下载，请复制链接后在浏览器中打开。"))
				}
			})
		})
	}
	return core.View{TestID: "mobile-download-section", Style: core.Style{Gap: 8}, Children: []core.Node{
		ui.Text(apptext.T("下载手机端"), 12, ui.Semibold, colors.Text),
		ui.Text(apptext.T("Android 64 位 APK 随 PiDeck 版本发布；iPhone / iPad 请继续使用网页版。"), 11, ui.Regular, colors.Muted),
		core.View{Style: core.Style{Direction: core.Row, Wrap: core.Wrap, Gap: 6}, Children: []core.Node{
			ui.Button{Text: apptext.T("下载 Android APK"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall,
				TestID: "mobile-download-android", OnPress: func() { open(link) }},
			ui.Button{Text: apptext.T("复制链接"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				TestID: "mobile-download-copy", OnPress: func() {
					cx.SetClipboard(link)
					notice.Set(apptext.T("已复制"))
				}},
			ui.Button{Text: apptext.T("下载二维码"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				TestID: "mobile-download-qr", OnPress: func() {
					showQR.Set(!showQR.GetUntracked())
					if showQR.GetUntracked() && len(qr.GetUntracked()) == 0 {
						go func() {
							data, err := qrcode.Encode(link, qrcode.Medium, 208)
							cx.Post(func() {
								if err != nil {
									notice.Set(apptext.T("二维码生成失败，请复制下载链接。"))
									return
								}
								qr.Set(data)
							})
						}()
					}
				}},
			ui.Button{Text: apptext.T("发布页面"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
				TestID: "mobile-download-releases", OnPress: func() {
					open("https://github.com/ayuayue/PiDeck/releases?q=" + mobileReleaseChannel(mobileAppVersion()))
				}},
		}},
		core.Show{When: showQR.Get, Then: func(cx *core.Scope) core.Node {
			return core.View{Style: core.Style{AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
				core.Show{When: func() bool { return len(qr.Get()) > 0 }, Then: func(*core.Scope) core.Node {
					return core.Image{Source: core.ImageSource{Data: qr.Get()}, Label: apptext.T("扫码下载 Android 版"),
						TestID: "mobile-download-qr-image", Style: core.Style{Width: core.Pt(208), Height: core.Pt(208)}}
				}},
				ui.Text(apptext.T("扫码下载 Android 版"), 11, ui.Regular, colors.Muted),
			}}
		}},
		core.Show{When: func() bool { return notice.Get() != "" }, Then: func(*core.Scope) core.Node {
			return core.Text{ContentFunc: notice.Get, TestID: "mobile-download-feedback", Style: core.Style{FontSize: 11, LineHeight: 16}, StyleFunc: ui.Colored(colors.Muted)}
		}},
	}}
}
