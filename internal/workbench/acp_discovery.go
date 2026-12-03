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
	name      string
	source    string
	path      string
	launchID  string
	resumable bool
}

const nativeAgentSessionPrefix = "acp-native-"

func (n nativeAgentSession) appID() string {
	preset := n.PresetID
	if strings.ContainsFunc(preset, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' || r == '_')
	}) || len(preset) > 50 {
		preset = fmt.Sprintf("%x", sha256.Sum256([]byte(preset)))
	}
	return fmt.Sprintf("%s%s-%x", nativeAgentSessionPrefix, preset, sha256.Sum256([]byte(n.SessionID)))
}

func (s *session) nativeAgentSession() bool {
	return strings.HasPrefix(s.ID, nativeAgentSessionPrefix)
}

type nativeSessionDiscovery struct {
	project *workspace
	rows    []nativeAgentSession
	pending int
	errors  []string
	preview *nativeSessionPreview
}

func nativeFileResume(presetID string) bool {
	switch presetID {
	case "codex", "claude", "codebuddy":
		return true
	default:
		return false
	}
}

func nativeSourcePreset(source string) string {
	if source == "cursor" {
		return "cursor-agent"
	}
	return source
}

func (a *app) discoverNativeSessions(ws *workspace) {
	if ws == nil || ws.Target.remote() || ws.Chat || a.st == nil {
		return
	}
	if a.nativeDiscoveryCancel != nil {
		a.nativeDiscoveryCancel()
	}
	ctx, cancel := context.WithCancel(a.lifetime)
	a.nativeDiscoveryCancel = cancel
	a.nativeDiscovery.Set(nativeSessionDiscovery{project: ws, pending: 1})
	a.nativeDiscoveryQuery.Set("")
	a.nativeDiscoveryLimit.Set(projectSessionStep)
	dir, cwd := a.acpDir(), ws.Path
	go func() {
		presets := readACPPresetList(dir)
		var agents []acpPreset
		for _, preset := range presets {
			if !nativeFileResume(preset.ID) {
				if command, ok := nativeDiscoveryCommand(preset); ok {
					agents = append(agents, command)
				}
			}
		}
		a.cx.Post(func() {
			if ctx.Err() == nil {
				state := a.nativeDiscovery.GetUntracked()
				state.pending = len(sessionimport.Sources) + len(agents)
				a.nativeDiscovery.Set(state)
			}
		})
		files, processes := make(chan struct{}, importScanWorkers), make(chan struct{}, 4)
		for _, source := range sessionimport.Sources {
			id := nativeSourcePreset(source.Key)
			preset := acpPresetIn(presets, id)
			go a.runNativeDiscovery(ctx, files, source.Label, func() ([]nativeAgentSession, error) {
				return scanNativeFiles(*source, preset, cwd)
			})
		}
		for _, preset := range agents {
			go a.runNativeDiscovery(ctx, processes, preset.Name, func() ([]nativeAgentSession, error) {
				return listNativeACPSessions(ctx, preset, cwd)
			})
		}
	}()
}

func nativeDiscoveryCommand(preset acpPreset) (acpPreset, bool) {
	// A listing shouldn't install CLI packages. Use the installed MiniMax
	// executable for the stock npx preset when it is available.
	if preset.ID == "minimax" && preset.Builtin && !preset.Edited {
		preset.Command, preset.Args = "mcode", []string{"acp"}
	}
	switch strings.ToLower(filepath.Base(preset.Command)) {
	case "npx", "npx.cmd", "npx.exe", "npx.ps1":
		return acpPreset{}, false
	}
	_, err := toolLookPath(preset.Command, toolEnvironment())
	return preset, err == nil
}

func (a *app) runNativeDiscovery(ctx context.Context, slots chan struct{}, name string, scan func() ([]nativeAgentSession, error)) {
	select {
	case slots <- struct{}{}:
	case <-ctx.Done():
		return
	}
	defer func() { <-slots }()
	if ctx.Err() != nil {
		return
	}
	rows, err := scan()
	a.cx.Post(func() {
		if ctx.Err() != nil {
			return
		}
		state := a.nativeDiscovery.GetUntracked()
		if len(rows) > 0 {
			state.rows = mergeNativeSessionRows(state.rows, rows)
		}
		if err != nil {
			state.errors = append(slices.Clone(state.errors), name+" · "+err.Error())
		}
		state.pending--
		a.nativeDiscovery.Set(state)
	})
}

func mergeNativeSessionRows(previous, added []nativeAgentSession) []nativeAgentSession {
	rows := slices.Clone(previous)
	index := make(map[[2]string]int, len(rows))
	for i, row := range rows {
		index[[2]string{row.PresetID, row.SessionID}] = i
	}
	for _, row := range added {
		key := [2]string{row.PresetID, row.SessionID}
		i, exists := index[key]
		if !exists {
			index[key] = len(rows)
			rows = append(rows, row)
			continue
		}
		old := rows[i]
		if row.source != "" {
			old.source, old.path = row.source, row.path
		}
		if row.launchID != "" {
			old.launchID = row.launchID
		}
		if row.resumable || old.Title == "" {
			old.Title = firstNonEmpty(row.Title, old.Title)
		}
		if row.resumable {
			old.name = row.name
		}
		if row.Updated.After(old.Updated) {
			old.Updated = row.Updated
		}
		old.resumable = old.resumable || row.resumable
		rows[i] = old
	}
	slices.SortFunc(rows, func(a, b nativeAgentSession) int {
		if byTime := b.Updated.Compare(a.Updated); byTime != 0 {
			return byTime
		}
		if byPreset := strings.Compare(a.PresetID, b.PresetID); byPreset != 0 {
			return byPreset
		}
		return strings.Compare(a.SessionID, b.SessionID)
	})
	return rows
}

func (a *app) closeNativeSessionDiscovery() {
	if a.nativeDiscoveryCancel != nil {
		a.nativeDiscoveryCancel()
		a.nativeDiscoveryCancel = nil
	}
	a.nativeDiscovery.Set(nativeSessionDiscovery{})
}

func scanNativeFiles(reader sessionimport.Source, preset *acpPreset, cwd string) ([]nativeAgentSession, error) {
	// Match the CLI profile used by the configured ACP preset. The existing
	// import override remains useful for custom installations and fixtures.
	if os.Getenv("PIDECK_V2_IMPORT_"+strings.ToUpper(reader.Key)+"_DIR") == "" {
		var variable, subdir string
		switch reader.Key {
		case "codex":
			variable, subdir = "CODEX_HOME", "sessions"
		case "claude":
			variable, subdir = "CLAUDE_CONFIG_DIR", "projects"
		}
		if variable != "" {
			home := os.Getenv(variable)
			if preset != nil {
				if value, overridden := preset.Env[variable]; overridden {
					home = value
				}
			}
			if filepath.IsAbs(home) {
				reader.Roots = func() []string { return []string{filepath.Join(home, subdir)} }
			}
		}
	}
	if reader.Key == "claude" {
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
	launchID := ""
	if reader.Key == "codex" && os.Getenv("PIDECK_V2_IMPORT_CODEX_DIR") == "" &&
		(preset == nil || preset.Env["CODEX_HOME"] == "" || samePath(preset.Env["CODEX_HOME"], os.Getenv("CODEX_HOME"))) {
		if _, err := toolLookPath(nativeCodexPreset().Command, toolEnvironment()); err == nil {
			launchID = codexNativeID
		}
	}
	rows := make([]nativeAgentSession, 0)
	for _, row := range found {
		if !filepath.IsAbs(row.Cwd) || pathKey(row.Cwd) != pathKey(cwd) {
			continue
		}
		updated := row.Updated
		if row.MTime.After(updated) {
			updated = row.MTime
		}
		id := nativeSourcePreset(reader.Key)
		rows = append(rows, nativeAgentSession{PresetID: id, SessionID: row.ID,
			Cwd: row.Cwd, Title: row.Title, Updated: updated, name: reader.Label,
			source: reader.Key, path: row.Path, launchID: launchID, resumable: launchID != "" || preset != nil && nativeFileResume(id)})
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
	if !c.listSupported {
		return nil, nil
	}
	rows, err := c.listSessions(ctx, preset.ID, cwd)
	for i := range rows {
		rows[i].name = preset.Name
		rows[i].resumable = c.loadSupported || c.resumeSupported
	}
	return rows, err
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
	if !ref.resumable {
		a.previewNativeAgentSession(ws, ref)
		return
	}
	a.closeNativeSessionDiscovery()
	launchID := firstNonEmpty(ref.launchID, ref.PresetID)
	if s := a.byID[ref.appID()]; s != nil {
		a.selectSession(s)
		return
	}
	for _, s := range ws.Sessions.GetUntracked() {
		if !s.deleting && s.backend == "acp" && (s.acpPreset == ref.PresetID || s.acpPreset == launchID) && s.acpSID == ref.SessionID {
			a.selectSession(s)
			return
		}
	}
	title := firstNonEmpty(strings.TrimSpace(ref.Title), ref.SessionID)
	s := a.blankSession(ref.appID(), ws, title)
	s.backend, s.acpPreset, s.acpSID = "acp", launchID, ref.SessionID
	s.nativeTranscript = ref.path
	s.nativeTranscriptSource = ref.source
	if !ref.Updated.IsZero() {
		s.updated.Set(ref.Updated)
	}
	ws.Sessions.Update(func(sessions []*session) []*session { return append([]*session{s}, sessions...) })
	a.saveACPArchive(s)
	a.selectSession(s)
	a.sessionCreated(s, "acp")
}
