//go:build !js && !android && !ios

package workbench

import (
	"archive/zip"
	"context"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

type settingsSyncForm struct {
	kind, path, id, token, password, status *core.Signal[string]
	busy                                    *core.Signal[bool]
	archive                                 *zip.Reader
	archiveSource                           settingsSyncSource
	fileCount                               *core.Signal[int]
	cancel                                  context.CancelFunc
}

type settingsSyncSource struct {
	kind, path, id, token, password string
}

func (f *settingsSyncForm) source() settingsSyncSource {
	return settingsSyncSource{kind: f.kind.GetUntracked(), path: f.path.GetUntracked(),
		id: f.id.GetUntracked(), token: f.token.GetUntracked(), password: f.password.GetUntracked()}
}

func (f *settingsSyncForm) invalidateArchive() {
	f.archive = nil
	f.archiveSource = settingsSyncSource{}
	f.fileCount.Set(0)
	f.status.Set("")
}

func (a *app) openSettingsSync() {
	if a.st == nil || a.settingsSync.GetUntracked() != nil {
		return
	}
	a.settingsSync.Set(&settingsSyncForm{kind: core.NewSignal(a.cx, "folder"), path: core.NewSignal(a.cx, ""), id: core.NewSignal(a.cx, ""),
		token: core.NewSignal(a.cx, ""), password: core.NewSignal(a.cx, ""), status: core.NewSignal(a.cx, ""), busy: core.NewSignal(a.cx, false),
		fileCount: core.NewSignal(a.cx, 0)})
}

func (a *app) closeSettingsSync() {
	if form := a.settingsSync.GetUntracked(); form != nil && form.cancel != nil {
		form.cancel()
	}
	a.settingsSync.Set(nil)
}

func (a *app) runSettingsSync(form *settingsSyncForm, upload bool) {
	if a.settingsSync.GetUntracked() != form || form.busy.GetUntracked() {
		return
	}
	source := form.source()
	target := settingsSyncTarget{kind: source.kind, path: source.path,
		id: strings.TrimSpace(source.id), token: strings.TrimSpace(source.token)}
	if err := target.validate(upload); err != nil {
		form.status.Set(err.Error())
		return
	}
	password := source.password
	if (upload && !validSyncPassword(password)) || (!upload && (password == "" || len(password) > 512)) {
		form.status.Set(apptext.T("请输入至少 12 个字符的加密密码。"))
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	form.busy.Set(true)
	form.invalidateArchive()
	form.cancel = cancel
	go func() {
		defer cancel()
		var result string
		var archive *zip.Reader
		var names []string
		var err error
		if upload {
			var raw, encrypted []byte
			raw, err = a.settingsZip()
			if err == nil {
				encrypted, err = encryptSettings(raw, password)
			}
			if err == nil {
				err = ctx.Err()
				if err == nil {
					result, err = target.upload(ctx, encrypted)
				}
			}
		} else {
			var data []byte
			data, err = target.download(ctx)
			if err == nil {
				archive, err = decryptSettings(data, password)
			}
			if err == nil {
				names, err = settingsArchiveNames(archive)
			}
		}
		a.cx.Post(func() {
			if a.settingsSync.GetUntracked() != form {
				return
			}
			form.busy.Set(false)
			form.cancel = nil
			if form.source() != source {
				form.invalidateArchive()
				return
			}
			if err != nil {
				form.status.Set(err.Error())
				return
			}
			if upload {
				if result != "" {
					form.id.Set(result)
				}
				form.status.Set(apptext.T("已保存加密设置包。"))
			} else {
				form.archive = archive
				form.archiveSource = source
				form.fileCount.Set(len(names))
				form.status.Set(apptext.T("将恢复 %d 个文件并覆盖同名设置。", len(names)))
			}
		})
	}()
}

func (a *app) restoreSyncedSettings(form *settingsSyncForm) {
	if a.settingsSync.GetUntracked() != form {
		return
	}
	archive := form.archive
	if archive == nil || form.busy.GetUntracked() {
		return
	}
	// Enforce the binding here too: a signal or delayed picker can change the
	// source without going through an input's change handler.
	if form.archiveSource != form.source() {
		form.invalidateArchive()
		return
	}
	form.busy.Set(true)
	st, cx := a.st, a.cx
	before := a.currentSettingsFiles()
	restore := &app{st: st}
	go func() {
		st.writeMu.Lock()
		err := restore.applySettingsArchive(archive)
		if err == nil {
			if containsRestoredConfig(archive) {
				err = st.reload()
			}
		}
		var files importedSettingsFiles
		if err == nil {
			files = restore.readImportedSettingsFiles()
		}
		st.writeMu.Unlock()
		cx.Post(func() {
			if a.st != st || a.settingsSync.GetUntracked() != form {
				return
			}
			form.busy.Set(false)
			if err != nil {
				form.status.Set(err.Error())
				return
			}
			form.archive = nil
			a.closeSettingsSync()
			a.reloadSettingsAfterImport(before, files)
		})
	}()
}

func (a *app) settingsSyncDialog() core.Node {
	return core.Dynamic(func(cx *core.Scope) core.Node {
		form := a.settingsSync.Get()
		if form == nil {
			return nil
		}
		colors := ui.ColorsOf(cx)
		field := func(s *core.Signal[string], label, id string, masked bool) core.Node {
			return core.Input{Label: apptext.T(label), TestID: id, Value: s.Get, OnChange: func(value string) {
				if !form.busy.GetUntracked() && value != s.GetUntracked() {
					s.Set(value)
					form.invalidateArchive()
				}
			}, Masked: masked, Disabled: form.busy.Get, Style: panelFieldStyle(colors)}
		}
		return ui.Dialog{Title: apptext.T("加密同步"), TestID: "settings-sync-dialog", Style: core.Style{Width: a.dialogWidth()},
			Open: func() bool { return a.settingsSync.Get() != nil }, OnOpenChange: func(open bool, _ base.Reason) {
				if !open && !form.busy.GetUntracked() {
					a.closeSettingsSync()
				}
			}, Children: []core.Node{
				ui.Select[string]{Value: form.kind.Get, Label: apptext.T("同步位置"), TestID: "sync-target", Disabled: form.busy.Get, Options: []ui.Option[string]{
					{Value: "folder", Label: apptext.T("本地目录")}, {Value: "gist", Label: "GitHub Gist"}, {Value: "drive", Label: "Google Drive"},
				}, OnChange: func(kind string) {
					if !form.busy.GetUntracked() {
						form.kind.Set(kind)
						form.id.Set("")
						form.token.Set("")
						form.invalidateArchive()
					}
				}},
				core.Show{When: func() bool { return form.kind.Get() == "folder" }, Then: func(*core.Scope) core.Node {
					return core.Dynamic(func(*core.Scope) core.Node {
						return setRow("同步目录", form.path.Get(), ui.Button{Text: apptext.T("选择目录"), Variant: ui.ButtonGhost, Size: ui.SizeSmall,
							TestID: "sync-folder", Disabled: form.busy.Get,
							OnPress: func() {
								cx.PickDirectories(core.PickDirectoriesOptions{}, func(dirs []core.Directory, err error) {
									if err == nil && len(dirs) > 0 && a.settingsSync.GetUntracked() == form && !form.busy.GetUntracked() {
										form.path.Set(dirs[0].Path)
										form.invalidateArchive()
									}
								})
							}})
					})
				}, Else: func(*core.Scope) core.Node {
					return core.View{Style: core.Style{Gap: 4}, Children: []core.Node{
						setRow("远端文件 ID", "上传时留空可创建文件。", field(form.id, "远端文件 ID", "sync-file-id", false)),
						setRow("访问令牌", "Gist 令牌需允许写入 Gist，Drive 令牌需允许读写目标文件。", field(form.token, "访问令牌", "sync-token", true)),
					}}
				}},
				setRow("加密密码", "在另一台设备恢复时使用同一个密码。", field(form.password, "加密密码", "sync-password", true)),
				core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 6}, Children: []core.Node{
					core.Show{When: form.busy.Get, Then: func(*core.Scope) core.Node {
						return viewkit.ActivityIndicator(viewkit.PanelDetailIconSize, func() string { return apptext.T("进行中") }, "settings-sync-progress", a.reduceEffects.Get)
					}},
					core.Text{ContentFunc: func() string {
						if form.busy.Get() {
							return apptext.T("进行中")
						}
						return form.status.Get()
					}, Style: core.Style{FontSize: 12, MinWidth: core.Pt(0), FlexShrink: 1}, StyleFunc: ui.Colored(colors.Muted)},
				}},
			}, Footer: []core.Node{
				ui.Button{Text: apptext.T("关闭"), Variant: ui.ButtonGhost, TestID: "sync-close", Disabled: form.busy.Get, OnPress: a.closeSettingsSync},
				ui.Button{Text: apptext.T("保存到同步位置"), Variant: ui.ButtonSecondary, TestID: "sync-upload", Disabled: form.busy.Get, OnPress: func() { a.runSettingsSync(form, true) }},
				ui.Button{Text: apptext.T("读取并解密"), Variant: ui.ButtonSecondary, TestID: "sync-download", Disabled: form.busy.Get, OnPress: func() { a.runSettingsSync(form, false) }},
				core.Show{When: func() bool { return form.fileCount.Get() > 0 }, Then: func(*core.Scope) core.Node {
					return ui.Button{Text: apptext.T("恢复设置"), TestID: "sync-restore", Disabled: form.busy.Get, OnPress: func() { a.restoreSyncedSettings(form) }}
				}},
			}}
	})
}
