//go:build !js && !android && !ios

package workbench

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
	yaml "go.yaml.in/yaml/v3"
)

type piPromptTemplate struct {
	Name        string
	Description string
	Body        string
	File        string
}

func readPiPromptTemplates() []piPromptTemplate {
	if dir := piConfigDir(); dir != "" {
		return readPiPromptTemplatesAt(filepath.Join(dir, "prompts"))
	}
	return nil
}

func readPiPromptTemplatesAt(dir string) []piPromptTemplate {
	var list []piPromptTemplate
	_ = filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(dir, path)
		if entry.IsDir() {
			if path != dir && (strings.HasPrefix(entry.Name(), ".") || strings.Count(rel, string(filepath.Separator)) > 6) {
				return filepath.SkipDir
			}
			return nil
		}
		if len(list) >= 1000 {
			return fs.SkipAll
		}
		if strings.ToLower(filepath.Ext(path)) != ".md" {
			return nil
		}
		f, err := os.Open(path)
		if err != nil {
			return nil
		}
		raw, err := io.ReadAll(io.LimitReader(f, (512<<10)+1))
		_ = f.Close()
		if err != nil || len(raw) > 512<<10 {
			return nil
		}
		description, body := parsePiPromptTemplate(string(raw))
		if body != "" {
			list = append(list, piPromptTemplate{Name: strings.TrimSuffix(filepath.ToSlash(rel), filepath.Ext(rel)), Description: description, Body: body, File: path})
		}
		return nil
	})
	sort.Slice(list, func(i, j int) bool { return strings.ToLower(list[i].Name) < strings.ToLower(list[j].Name) })
	return list
}

func parsePiPromptTemplate(raw string) (description, body string) {
	raw = strings.ReplaceAll(strings.TrimPrefix(raw, "\ufeff"), "\r\n", "\n")
	body = raw
	if strings.HasPrefix(raw, "---\n") {
		if end := strings.Index(raw[4:], "\n---"); end >= 0 {
			var meta struct{ Description string }
			if yaml.Unmarshal([]byte(raw[4:4+end]), &meta) == nil {
				description = strings.TrimSpace(meta.Description)
			}
			body = raw[4+end+4:]
		}
	}
	return description, strings.TrimSpace(body)
}

// A newly named command never replaces an existing template. A hard link
// publishes the fully written temporary file atomically with no-replace
// semantics on both Unix and Windows, then the temporary name is removed.
func createPiPromptTemplate(name, description, body string) (string, error) {
	name = strings.TrimSpace(name)
	body = strings.TrimSpace(body)
	if !promptSlugPattern.MatchString(name) || strings.Contains(name, "..") || len(name) > 80 {
		return "", errors.New(apptext.T("模板名称只能包含字母、数字、点、下划线和短横线。"))
	}
	if body == "" || len(body) > 512<<10 {
		return "", errors.New(apptext.T("请填写模板正文，最多 512 KB。"))
	}
	root := piConfigDir()
	if root == "" {
		return "", errors.New(apptext.T("找不到 pi 的配置目录"))
	}
	dir := filepath.Join(root, "prompts")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	f, err := os.CreateTemp(dir, ".prompt-*")
	if err != nil {
		return "", err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	data := fmt.Sprintf("---\ndescription: %q\n---\n\n%s\n", strings.TrimSpace(description), body)
	_, err = f.WriteString(data)
	if err == nil {
		err = f.Chmod(0o644)
	}
	closeErr := f.Close()
	if err != nil {
		return "", err
	}
	if closeErr != nil {
		return "", closeErr
	}
	path := filepath.Join(dir, name+".md")
	if err := os.Link(tmp, path); err != nil {
		if os.IsExist(err) {
			return "", errors.New(apptext.T("同名模板已存在，请换一个名称。"))
		}
		return "", err
	}
	return path, nil
}

func (a *app) openNewResourcePrompt() {
	v := a.resourceBrowser()
	if v.promptBusy.GetUntracked() {
		return
	}
	v.promptName.Set("")
	v.promptDesc.Set("")
	v.promptBody.Set("")
	v.promptErr.Set("")
	v.promptNew.Set(true)
}

func (a *app) saveNewResourcePrompt() {
	v := a.resourceBrowser()
	if v.promptBusy.GetUntracked() {
		return
	}
	name, desc, body := v.promptName.GetUntracked(), v.promptDesc.GetUntracked(), v.promptBody.GetUntracked()
	v.promptBusy.Set(true)
	v.promptErr.Set("")
	go func() {
		_, err := createPiPromptTemplate(name, desc, body)
		a.cx.Post(func() {
			v.promptBusy.Set(false)
			if err != nil {
				v.promptErr.Set(err.Error())
				return
			}
			v.promptNew.Set(false)
			a.loadResources(true)
			a.toast(ui.ToastSuccess, apptext.T("已创建提示词模板"), "/"+name)
		})
	}()
}
