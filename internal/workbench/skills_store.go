//go:build !js && !android && !ios

package workbench

// The skill store: a JSON index of shared SKILL.md files. Installing one
// downloads it into pi's skills folder, where pi picks it up.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	yaml "go.yaml.in/yaml/v3"
)

// skillIndexEntry is one skill in an index.
type skillIndexEntry struct {
	Snapshot    bool   `json:"snapshot,omitempty" yaml:"snapshot,omitempty"`
	ID          string `json:"id" yaml:"id"`
	Name        string `json:"name" yaml:"name"`
	Description string `json:"description" yaml:"description"`
	Author      string `json:"author" yaml:"author"`
	URL         string `json:"url" yaml:"url"`
	PageURL     string `json:"pageURL,omitempty" yaml:"pageURL,omitempty"`
	Installs    int64  `json:"installs,omitempty" yaml:"installs,omitempty"`
}

// fetchSkillIndex reads an index of skills, in {skills:[...]} or a bare
// list.
func fetchSkillIndex(rawURL string) ([]skillIndexEntry, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return fetchSkillIndexContext(ctx, rawURL)
}

func fetchSkillIndexContext(ctx context.Context, rawURL string) ([]skillIndexEntry, error) {
	rawURL = strings.TrimSpace(rawURL)
	if !isHTTPURL(rawURL) {
		return nil, errors.New("索引链接只支持 http(s)")
	}
	raw, err := downloadCatalogData(ctx, rawURL, 1<<20)
	if err != nil {
		return nil, err
	}
	u, _ := url.Parse(rawURL)
	if u != nil && u.Hostname() == "skills.sh" && u.Path == "/api/search" {
		return parseSkillsSearch(raw)
	}
	var index struct {
		Skills []skillIndexEntry `json:"skills" yaml:"skills"`
	}
	if yaml.Unmarshal(raw, &index) != nil || len(index.Skills) == 0 {
		var list []skillIndexEntry
		if yaml.Unmarshal(raw, &list) != nil || len(list) == 0 {
			return nil, errors.New("不是技能索引")
		}
		index.Skills = list
	}
	var out []skillIndexEntry
	seen := map[string]bool{}
	for _, e := range index.Skills {
		e.ID = strings.TrimSpace(e.ID)
		e.Name = strings.TrimSpace(e.Name)
		e.URL = strings.TrimSpace(e.URL)
		if e.ID == "" || e.Name == "" || !isHTTPURL(e.URL) || !marketID.MatchString(e.ID) || seen[e.ID] {
			continue
		}
		seen[e.ID] = true
		out = append(out, e)
		if len(out) >= 200 {
			break
		}
	}
	if len(out) == 0 {
		return nil, errors.New("索引里没有可用的技能")
	}
	return out, nil
}

// skillInstallDir is the folder a skill id installs into.
func skillInstallDir(id string) (string, error) {
	if !marketID.MatchString(id) || id == "." || id == ".." {
		return "", errors.New("技能 id 只能包含字母、数字、点、下划线和短横线")
	}
	dirs := skillsDirs()
	if len(dirs) == 0 {
		return "", errors.New("找不到 pi 配置目录")
	}
	return filepath.Join(dirs[0], id), nil
}

// installSkill downloads one SKILL.md into pi's skills folder.
func installSkill(e skillIndexEntry) (string, error) {
	if e.Snapshot {
		return installSkillSnapshot(e)
	}
	dir, err := skillInstallDir(e.ID)
	if err != nil {
		return "", err
	}
	if !isHTTPURL(e.URL) {
		return "", errors.New("技能链接只支持 http(s)")
	}
	resp, err := appHTTPClient.Get(e.URL)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("下载技能失败：HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512<<10))
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(string(raw)) == "" {
		return "", errors.New("下载到的 SKILL.md 是空的")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	path := filepath.Join(dir, "SKILL.md")
	if err := writeFileAtomic(path, raw, 0o644); err != nil {
		return "", err
	}
	return path, nil
}

// skillInstalled reports whether a skill id already has its SKILL.md.
func skillInstalled(id string) bool {
	dir, err := skillInstallDir(id)
	if err != nil {
		return false
	}
	_, err = os.Stat(filepath.Join(dir, "SKILL.md"))
	return err == nil
}
