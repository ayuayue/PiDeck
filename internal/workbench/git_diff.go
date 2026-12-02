//go:build !js && !android && !ios

package workbench

// The Git drawer's patches: one changed file's, a commit's, and one a turn
// changed. They are read off the UI thread and shown in the diff pane.

import (
	"path/filepath"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
)

// gitShowFileDiff shows a working-tree file's patch in the diff pane.
func (a *app) gitShowFileDiff(f gitFile, staged bool) {
	if a.gitPath() == "" {
		return
	}
	sub := "工作区改动"
	switch {
	case f.Conflicted:
		sub = "有冲突的改动"
	case staged:
		sub = "已暂存的改动"
	}
	args := []string{"diff", "--no-color", "--", f.Path}
	switch {
	case f.Conflicted:
		// A plain diff of an unmerged path is a combined diff, which the
		// viewer cannot read; compare with the merge base for an ordinary
		// patch that still shows both sides and their markers.
		args = []string{"diff", "--no-color", "--base", "--", f.Path}
	case f.Untracked:
		// An untracked file has nothing to diff against but emptiness.
		args = []string{"diff", "--no-index", "--no-color", "--", "/dev/null", f.Path}
	case staged:
		args = []string{"diff", "--cached", "--no-color", "--", f.Path}
	}
	a.showPatch(patchRequest{
		runner: a.git.runner(), args: args, diffExit: true,
		title: f.Path, sub: sub, empty: "（这里没有可显示的差异）", failure: "无法读取改动：\n",
	})
}

// gitShowCommit shows a commit's patch in the diff pane.
func (a *app) gitShowCommit(c gitCommit) {
	if a.gitPath() == "" {
		return
	}
	sub := c.Author
	if !c.Date.IsZero() {
		sub += " · " + c.Date.Format("2006-01-02 15:04")
	}
	a.showPatch(patchRequest{
		runner: a.git.runner(), timeout: 60 * time.Second,
		args:  []string{"--no-pager", "show", "--no-color", "--format=fuller", "--patch", c.Hash},
		title: c.Short + " · " + c.Subject, sub: sub, hash: c.Hash,
		empty: "（这次提交没有可显示的差异）", failure: "无法读取提交：\n",
	})
}

// openChangedFile shows only the patch retained in the transcript. Neither
// committing Git nor editing the file later can rewrite a historical turn.
func (a *app) openChangedFile(s *session, change fileChange) {
	if s == nil || change.Path == "" {
		return
	}
	a.git.diffSeq++ // invalidate an in-flight working-tree diff
	a.gitDiffHash = ""
	a.gitDiffTitle.Set(change.Path)
	sub := apptext.T("本轮改动")
	if change.Patch == "" {
		sub = apptext.T("本轮未记录原始差异；可直接打开当前文件编辑。")
	} else if change.Missing > 0 {
		sub = apptext.T("本轮部分差异未记录；以下仅显示已保存的修改。")
	}
	a.gitDiffSub.Set(sub)
	a.gitDiffPatch.Set(change.Patch)
	a.gitDiffLoading.Set(false)
	a.openPane(paneDiff)
}

// editChangedFile deliberately bypasses previews, keeping the diff action
// and the current editable file separate. The editor enforces root/revision checks.
func (a *app) editChangedFile(s *session, raw string) {
	if s == nil || a.editor == nil || raw == "" {
		return
	}
	if s.Target.remote() {
		a.toast(ui.ToastInfo, "远程文件暂不支持编辑", "现在只编辑本机项目里的文件。")
		return
	}
	rel, ok := toolFileRelative(s.WS, raw)
	if !ok {
		a.toast(ui.ToastError, "无法读取文件", filepath.Base(raw))
		return
	}
	path := filepath.Join(s.WS, filepath.FromSlash(rel))
	a.activePane.Set("")
	a.editor.openFile(s.WS, path)
	a.rememberFile(path)
}

// patchRequest is one patch to read and show.
type patchRequest struct {
	// runner, args and addedArgs read the patch: addedArgs, when set, read
	// the file as an addition if args find nothing because it is new.
	runner    gitRunner
	args      []string
	addedArgs []string
	// diffExit withdraws exit code 1, which means the texts differ.
	diffExit bool
	timeout  time.Duration
	// title, sub and hash are what the pane says about it.
	title, sub, hash string
	// empty and failure say what the pane shows when there is no
	// difference and when the command fails.
	empty, failure string
}

// showPatch opens the diff pane and reads the patch there.
func (a *app) showPatch(req patchRequest) {
	timeout := req.timeout
	if timeout <= 0 {
		timeout = 40 * time.Second
	}
	read := func(args []string) (string, error) {
		if req.diffExit {
			return req.runner.execDiff(timeout, args...)
		}
		return req.runner.exec(timeout, args...)
	}
	a.git.diffSeq++
	project, visit := a.git.seq, a.git.diffSeq
	a.gitDiffHash = req.hash
	a.gitDiffTitle.Set(req.title)
	a.gitDiffSub.Set(req.sub)
	a.gitDiffPatch.Set("")
	a.gitDiffLoading.Set(true)
	a.openPane(paneDiff)
	go func() {
		out, err := read(req.args)
		if err == nil && strings.TrimSpace(out) == "" && len(req.addedArgs) > 0 {
			if added, addedErr := read(req.addedArgs); addedErr == nil {
				out = added
			}
		}
		a.cx.Post(func() {
			if project != a.git.seq || visit != a.git.diffSeq || !a.gitDiffOpen.GetUntracked() {
				return
			}
			a.gitDiffLoading.Set(false)
			switch {
			case err != nil:
				a.gitDiffPatch.Set(req.failure + err.Error())
			case strings.TrimSpace(out) == "":
				a.gitDiffPatch.Set(req.empty)
			default:
				const limit = 1_500_000
				if len(out) > limit {
					out = out[:limit] + "\n… 补丁过长，已截断"
				}
				a.gitDiffPatch.Set(out)
			}
		})
	}()
}

// openGitConflicts opens the conflict dialog with no diff expanded, so a
// path left over from the last visit cannot show another merge's patch.
func (a *app) openGitConflicts() {
	a.gitConflictDiffSeq++
	a.gitConflictDiffPath.Set("")
	a.gitConflictDiffBody.Set("")
	a.gitConflictDiffBusy.Set(false)
	a.gitConflictsOpen.Set(true)
}

// readConflictPatch reads one conflicted path's patch. Git's plain diff
// for an unmerged path is a combined diff the viewer cannot read, and no
// single stage covers every conflict: --base answers modify/modify and
// delete/modify, while --ours answers add/add, which has no base.
func readConflictPatch(g gitRunner, path string) (string, error) {
	const timeout = 40 * time.Second
	out, err := g.execDiff(timeout, "diff", "--no-color", "--base", "--", path)
	if err == nil && !hasPatchBody(out) {
		for _, side := range []string{"ours", "theirs"} {
			alt, altErr := g.execDiff(timeout, "diff", "--no-color", "--"+side, "--", path)
			if altErr == nil && hasPatchBody(alt) {
				return alt, nil
			}
		}
	}
	return out, err
}

// hasPatchBody reports whether a diff found a file to change, rather than
// only naming an unmerged path.
func hasPatchBody(out string) bool {
	return strings.Contains(out, "diff --git ")
}

// gitToggleConflictDiff shows or folds one conflicted path's patch inside
// the dialog.
func (a *app) gitToggleConflictDiff(f gitFile) {
	if a.gitPath() == "" || !f.Conflicted {
		return
	}
	if a.gitConflictDiffPath.GetUntracked() == f.Path {
		a.gitConflictDiffSeq++
		a.gitConflictDiffPath.Set("")
		a.gitConflictDiffBody.Set("")
		a.gitConflictDiffBusy.Set(false)
		return
	}
	a.gitConflictDiffSeq++
	seq := a.gitConflictDiffSeq
	project := a.git.seq
	a.gitConflictDiffPath.Set(f.Path)
	a.gitConflictDiffBody.Set("")
	a.gitConflictDiffBusy.Set(true)
	go func() {
		out, err := readConflictPatch(a.git.runner(), f.Path)
		a.cx.Post(func() {
			if project != a.git.seq || seq != a.gitConflictDiffSeq {
				return
			}
			a.gitConflictDiffBusy.Set(false)
			switch {
			case err != nil:
				a.gitConflictDiffBody.Set("无法读取改动：\n" + err.Error())
			case strings.TrimSpace(out) == "":
				a.gitConflictDiffBody.Set("（这里没有可显示的差异）")
			default:
				const limit = 400_000
				if len(out) > limit {
					out = out[:limit] + "\n… 补丁过长，已截断"
				}
				a.gitConflictDiffBody.Set(out)
			}
		})
	}()
}

// gitPath is the repository the drawer is on.
func (a *app) gitPath() string {
	a.git.mu.Lock()
	defer a.git.mu.Unlock()
	return a.git.path
}
