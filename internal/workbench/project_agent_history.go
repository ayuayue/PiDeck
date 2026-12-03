//go:build !js && !android && !ios

package workbench

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"example.com/pideck/internal/sessionimport"
)

type nativeFileScan struct {
	done    chan struct{}
	byPath  map[string][]nativeAgentSession
	presets []acpPreset
	failed  map[string]bool
}

type nativeProjectScan struct {
	cancel  context.CancelFunc
	trusted bool
}

func (a *app) scanNativeFileHistory() *nativeFileScan {
	if a.nativeFiles != nil {
		return a.nativeFiles
	}
	if a.nativeFileSlots == nil {
		a.nativeFileSlots = make(chan struct{}, importScanWorkers)
		a.nativeACPSlots = make(chan struct{}, 4)
	}
	scan := &nativeFileScan{done: make(chan struct{}), byPath: map[string][]nativeAgentSession{}, failed: map[string]bool{}}
	a.nativeFiles = scan
	dir, ctx, slots := a.acpDir(), a.lifetime, a.nativeFileSlots
	go func() {
		defer close(scan.done)
		scan.presets = readACPPresetList(dir)
		type result struct {
			id   string
			rows []nativeAgentSession
			err  error
		}
		results := make(chan result, len(sessionimport.Sources))
		for _, source := range sessionimport.Sources {
			go func() {
				id := nativeSourcePreset(source.Key)
				select {
				case slots <- struct{}{}:
					defer func() { <-slots }()
				case <-ctx.Done():
					results <- result{id: id, err: ctx.Err()}
					return
				}
				rows, err := scanNativeFiles(*source, acpPresetIn(scan.presets, id))
				results <- result{id: id, rows: rows, err: err}
			}()
		}
		for range sessionimport.Sources {
			result := <-results
			if result.err != nil {
				scan.failed[result.id] = true
				a.diagf("warn", "could not read %s session history", result.id)
			}
			for _, row := range result.rows {
				key := pathKey(row.Cwd)
				scan.byPath[key] = append(scan.byPath[key], row)
			}
		}
	}()
	return scan
}

// A project uses the common file index and queries installed ACP agents in
// the background. Only a trusted project starts provider processes.
func (a *app) scanProjectAgentHistory(ws *workspace) {
	if ws.NativeLoading == nil || ws.Chat {
		return
	}
	trusted := a.projectTrusted(ws)
	if previous := ws.nativeScan; previous != nil {
		if previous.trusted == trusted {
			return
		}
		previous.cancel()
	}
	files := a.scanNativeFileHistory()
	ctx, cancel := context.WithCancel(a.lifetime)
	ws.nativeScan = &nativeProjectScan{cancel: cancel, trusted: trusted}
	ws.NativeLoading.Set(true)
	apply := func(rows []nativeAgentSession, failed map[string]bool, done bool) {
		a.cx.Post(func() {
			if ctx.Err() != nil || a.workspaceOf(ws.Path) != ws {
				return
			}
			a.publishProjectAgentHistory(ws, rows, failed, done)
			if done {
				ws.NativeLoading.Set(false)
			}
		})
	}
	path := ws.Path
	slots := a.nativeACPSlots
	go func() {
		select {
		case <-ctx.Done():
			return
		case <-files.done:
		}
		local := files.byPath[pathKey(path)]
		if !trusted {
			apply(local, files.failed, true)
			return
		}
		apply(local, nil, false)
		listed, failed := a.scanProjectACPHistory(ctx, path, files.presets, slots)
		for key := range files.failed {
			failed[key] = true
		}
		apply(mergeNativeSessionRows(local, listed), failed, true)
	}()
}

func (a *app) scanProjectACPHistory(ctx context.Context, path string, presets []acpPreset, slots chan struct{}) ([]nativeAgentSession, map[string]bool) {
	var wg sync.WaitGroup
	var mu sync.Mutex
	var listed []nativeAgentSession
	failed := map[string]bool{}
	for _, preset := range presets {
		if nativeFileResume(preset.ID) {
			continue
		}
		command, ok := nativeDiscoveryCommand(preset)
		if !ok {
			continue
		}
		wg.Go(func() {
			select {
			case <-ctx.Done():
				return
			case slots <- struct{}{}:
				defer func() { <-slots }()
			}
			rows, err := listNativeACPSessions(ctx, command, path)
			mu.Lock()
			listed = append(listed, rows...)
			if err != nil {
				failed[preset.ID] = true
			}
			mu.Unlock()
			if err != nil && ctx.Err() == nil {
				a.diagf("warn", "could not list %s sessions", preset.ID)
			}
		})
	}
	wg.Wait()
	return listed, failed
}

func (a *app) invalidateProjectAgentHistory(ws *workspace) {
	if ws.nativeScan != nil {
		ws.nativeScan.cancel()
		ws.nativeScan = nil
		ws.NativeLoading.Set(false)
	}
}

func (a *app) publishProjectAgentHistory(ws *workspace, rows []nativeAgentSession, failed map[string]bool, done bool) {
	previous := ws.Sessions.GetUntracked()
	list := slices.Clone(previous)
	bindings := make(map[[2]string]*session, len(list))
	for _, s := range list {
		if s.backend == "acp" && s.acpSID != "" {
			bindings[[2]string{s.acpPreset, s.acpSID}] = s
		}
	}
	visible := make(map[string]bool, len(rows))
	for _, row := range rows {
		launchID := firstNonEmpty(row.launchID, row.PresetID)
		s := a.byID[row.appID()]
		if s == nil {
			s = bindings[[2]string{row.PresetID, row.SessionID}]
		}
		if s == nil {
			s = bindings[[2]string{launchID, row.SessionID}]
		}
		if s != nil && (s.Target != ws.Target || !samePath(s.WS, ws.Path) || s.deleting) {
			continue
		}
		if s == nil {
			title := firstNonEmpty(a.cfg.Titles[row.appID()], strings.TrimSpace(row.Title), row.SessionID)
			s = a.blankSession(row.appID(), ws, title)
			s.backend, s.acpPreset, s.acpSID = "acp", launchID, row.SessionID
			s.updated.Set(row.Updated)
			s.External = true
			list = append(list, s)
		}
		visible[s.ID] = true
		if s.nativeAgentSession() {
			// A file result may arrive before its ACP capabilities. Keep the
			// same tab and upgrade it in place when the live listing arrives.
			if s.nativeRef != nil && s.nativeRef.resumable && (!done || failed[row.PresetID] || s.hasAgent()) {
				row.resumable = true
			}
			changed := s.nativeRef == nil || s.nativeRef.resumable != row.resumable || s.nativeRef.name != row.name
			s.nativeRef = &row
			s.External = true
			if changed {
				a.bumpSessionUI(s)
			}
		}
		if title := strings.TrimSpace(row.Title); title != "" && a.cfg.Titles[s.ID] == "" && s.nativeRef != nil {
			s.title.Set(title)
		}
		if row.Updated.After(s.updated.GetUntracked()) {
			s.updated.Set(row.Updated)
		}
	}
	if done {
		removed := map[*session]bool{}
		tabs := a.tabs.GetUntracked()
		list = slices.DeleteFunc(list, func(s *session) bool {
			if s.nativeRef == nil || visible[s.ID] || failed[s.nativeRef.PresetID] ||
				s.nativeOpened || len(s.turns.GetUntracked()) != 0 || s.hasAgent() || slices.Contains(tabs, s.ID) {
				return false
			}
			removed[s] = true
			delete(a.byID, s.ID)
			if s.stopDraft != nil {
				s.stopDraft()
			}
			return true
		})
		if len(removed) != 0 {
			a.all = slices.DeleteFunc(a.all, func(s *session) bool { return removed[s] })
		}
	}
	if !sameSessions(previous, list) {
		ws.Sessions.Set(list)
	}
	a.restoreScannedTabs()
}

func (s *session) nativeHistoryOnly() bool {
	return s.nativeRef != nil && !s.nativeRef.resumable
}

// Native readers may address a conversation inside a database or directory.
func (s *session) nativeHistoryPath() string {
	if s.nativeRef == nil || s.nativeRef.path == "" {
		return ""
	}
	path := s.nativeRef.path
	if s.nativeRef.source == "opencode" {
		path, _, _ = strings.Cut(path, "#")
	}
	return filepath.Clean(path)
}
