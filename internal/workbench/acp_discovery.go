//go:build !js && !android && !ios

package workbench

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/sessionimport"
)

// nativeAgentSession identifies the provider conversation independently of
// PiDeck's tabs and archive projection.
type nativeAgentSession struct {
	PresetID  string
	SessionID string    `json:"sessionId"`
	Cwd       string    `json:"cwd"`
	Title     string    `json:"title"`
	Updated   time.Time `json:"updatedAt"`
	path      string
}

const nativeAgentSessionPrefix = "acp-native-"

func (n nativeAgentSession) appID() string {
	return fmt.Sprintf("%s%s-%x", nativeAgentSessionPrefix, n.PresetID, sha256.Sum256([]byte(n.SessionID)))
}

func (s *session) nativeAgentSession() bool {
	return strings.HasPrefix(s.ID, nativeAgentSessionPrefix)
}

type nativeSessionDiscovery struct {
	project *workspace
	rows    []nativeAgentSession
	pending int
	errors  []string
}

var nativeSessionPresets = [...]string{"codex", "claude", "codebuddy", "antigravity"}

func (a *app) discoverNativeSessions(ws *workspace) {
	if ws == nil || ws.Target.remote() || ws.Chat || a.st == nil {
		return
	}
	if a.nativeDiscoveryCancel != nil {
		a.nativeDiscoveryCancel()
	}
	ctx, cancel := context.WithCancel(a.lifetime)
	a.nativeDiscoveryCancel = cancel
	a.nativeDiscovery.Set(nativeSessionDiscovery{project: ws, pending: len(nativeSessionPresets)})
	a.nativeDiscoveryQuery.Set("")
	a.nativeDiscoveryLimit.Set(projectSessionStep)
	dir, cwd := a.acpDir(), ws.Path
	go func() {
		presets := readACPPresetList(dir)
		for _, id := range nativeSessionPresets {
			preset := acpPresetIn(presets, id)
			go func() {
				rows, err := scanNativeAgentSessions(ctx, *preset, cwd)
				a.cx.Post(func() {
					if ctx.Err() != nil {
						return
					}
					state := a.nativeDiscovery.GetUntracked()
					state.rows = append(slices.Clone(state.rows), rows...)
					slices.SortFunc(state.rows, func(a, b nativeAgentSession) int {
						if byTime := b.Updated.Compare(a.Updated); byTime != 0 {
							return byTime
						}
						if byPreset := strings.Compare(a.PresetID, b.PresetID); byPreset != 0 {
							return byPreset
						}
						return strings.Compare(a.SessionID, b.SessionID)
					})
					if err != nil {
						state.errors = append(slices.Clone(state.errors), preset.Name+" · "+err.Error())
					}
					state.pending--
					a.nativeDiscovery.Set(state)
				})
			}()
		}
	}()
}

func (a *app) closeNativeSessionDiscovery() {
	if a.nativeDiscoveryCancel != nil {
		a.nativeDiscoveryCancel()
		a.nativeDiscoveryCancel = nil
	}
	a.nativeDiscovery.Set(nativeSessionDiscovery{})
}

func scanNativeAgentSessions(ctx context.Context, preset acpPreset, cwd string) ([]nativeAgentSession, error) {
	if preset.ID == "antigravity" {
		return listNativeACPSessions(ctx, preset, cwd)
	}
	source := sessionimport.SourceByKey(preset.ID)
	if source == nil {
		return nil, nil
	}
	reader := *source
	// Match the CLI profile used by the configured ACP preset. The existing
	// import override remains useful for custom installations and fixtures.
	if os.Getenv("PIDECK_V2_IMPORT_"+strings.ToUpper(preset.ID)+"_DIR") == "" {
		var variable, subdir string
		switch preset.ID {
		case "codex":
			variable, subdir = "CODEX_HOME", "sessions"
		case "claude":
			variable, subdir = "CLAUDE_CONFIG_DIR", "projects"
		}
		if variable != "" {
			home, overridden := preset.Env[variable]
			if !overridden {
				home = os.Getenv(variable)
			}
			if filepath.IsAbs(home) {
				reader.Roots = func() []string { return []string{filepath.Join(home, subdir)} }
			}
		}
	}
	if preset.ID == "claude" {
		scan := reader.Scan
		reader.Scan = func(root string) ([]sessionimport.Candidate, error) {
			rows, err := scan(root)
			// Remove subagent logs before Scan deduplicates parent IDs.
			return slices.DeleteFunc(rows, func(row sessionimport.Candidate) bool {
				return !strings.EqualFold(filepath.Base(row.Path), row.ID+".jsonl")
			}), err
		}
	}
	found, err := sessionimport.Scan(reader, nil)
	rows := make([]nativeAgentSession, 0)
	for _, row := range found {
		if !filepath.IsAbs(row.Cwd) || pathKey(row.Cwd) != pathKey(cwd) {
			continue
		}
		updated := row.Updated
		if row.MTime.After(updated) {
			updated = row.MTime
		}
		rows = append(rows, nativeAgentSession{PresetID: preset.ID, SessionID: row.ID,
			Cwd: row.Cwd, Title: row.Title, Updated: updated, path: row.Path})
	}
	return rows, err
}

func listNativeACPSessions(parent context.Context, preset acpPreset, cwd string) ([]nativeAgentSession, error) {
	ctx, cancel := context.WithTimeout(parent, 25*time.Second)
	defer cancel()
	// Discovery has no reason to launch inside the project. The absolute
	// directory is passed as a list filter.
	// The deferred stop terminates the full process tree, including wrappers
	// that leave inherited pipes open when only the root process is killed.
	c, err := startACP(loginDir(), preset.Command, preset.Args, preset.envList(), nil, nil, nil)
	if err != nil {
		return nil, err
	}
	defer c.stop()
	if _, err := c.initializeContext(ctx); err != nil {
		return nil, err
	}
	if !c.listSupported || !(c.loadSupported || c.resumeSupported) {
		return nil, fmt.Errorf("%s", apptext.T("此 Agent 不支持发现并恢复会话"))
	}
	return c.listSessions(ctx, preset.ID, cwd)
}

func (c *acpClient) listSessions(ctx context.Context, presetID, cwd string) ([]nativeAgentSession, error) {
	params := map[string]string{"cwd": cwd}
	seen := map[string]bool{}
	cursors := map[string]bool{}
	var rows []nativeAgentSession
	for {
		var page struct {
			Sessions   []nativeAgentSession `json:"sessions"`
			NextCursor string               `json:"nextCursor"`
		}
		if err := c.callContext(ctx, "session/list", params, &page, 15*time.Second); err != nil {
			return rows, err
		}
		for _, row := range page.Sessions {
			if row.SessionID == "" || seen[row.SessionID] || !filepath.IsAbs(row.Cwd) || pathKey(row.Cwd) != pathKey(cwd) {
				continue
			}
			row.PresetID = presetID
			seen[row.SessionID] = true
			rows = append(rows, row)
		}
		if page.NextCursor == "" || cursors[page.NextCursor] {
			return rows, nil
		}
		cursors[page.NextCursor] = true
		params["cursor"] = page.NextCursor
	}
}

func (a *app) openNativeAgentSession(ws *workspace, ref nativeAgentSession) {
	if ws == nil || ws.Target.remote() || a.workspaceOf(ws.Path) != ws ||
		ref.SessionID == "" || !filepath.IsAbs(ref.Cwd) || pathKey(ref.Cwd) != pathKey(ws.Path) {
		return
	}
	a.closeNativeSessionDiscovery()
	if s := a.byID[ref.appID()]; s != nil {
		a.selectSession(s)
		return
	}
	for _, s := range ws.Sessions.GetUntracked() {
		if !s.deleting && s.backend == "acp" && s.acpPreset == ref.PresetID && s.acpSID == ref.SessionID {
			a.selectSession(s)
			return
		}
	}
	title := firstNonEmpty(strings.TrimSpace(ref.Title), ref.SessionID)
	s := a.blankSession(ref.appID(), ws, title)
	s.backend, s.acpPreset, s.acpSID = "acp", ref.PresetID, ref.SessionID
	s.nativeTranscript = ref.path
	if !ref.Updated.IsZero() {
		s.updated.Set(ref.Updated)
	}
	ws.Sessions.Update(func(sessions []*session) []*session { return append([]*session{s}, sessions...) })
	a.saveACPArchive(s)
	a.selectSession(s)
	a.sessionCreated(s, "acp")
}
