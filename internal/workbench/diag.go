//go:build !js && !android && !ios

package workbench

// Diagnostics: recent records and runtime snapshots for settings and reports.
// The journal serializes history writes and maintenance off the UI thread.

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"example.com/pideck/internal/appinfo"
	"example.com/pideck/internal/apptext"
)

// diagEvent is one log line.
type diagEvent struct {
	Version  int       `json:"version"`
	ID       string    `json:"id"`
	Time     time.Time `json:"time"`
	Level    string    `json:"level"`
	Category string    `json:"category"`
	Session  string    `json:"session,omitempty"`
	Text     string    `json:"text"`
}

// diagRing is how many events the app keeps in memory.
const diagRing = 300

// diagFileLimit is when the log file rotates.
const diagFileLimit = 1 << 20

// procInfo is one running process the app owns.
type procInfo struct {
	Kind   string
	ID     string
	Name   string
	Detail string
	State  string
	PID    int
	acp    *acpClient
	// Run distinguishes programs restarted inside the same terminal tab.
	Run int
	// CanStop says why the row has no stop button: a process the app did
	// not start, or one already gone.
	CanStop bool
	Started time.Time
	Stderr  string
}

// diagMemory is what the diagnostics page's figures come from.
type diagMemory struct {
	HeapAlloc  uint64
	HeapSys    uint64
	HeapIdle   uint64
	Goroutines int
	Uptime     time.Duration
}

// diagProcs and diagLogEvents carry the page's lists: a signal's value must
// be comparable, so the lists travel by pointer.
type diagProcs []procInfo
type diagLogEvents []diagEvent

// diagRefresh fills what the diagnostics page shows. It runs off the page's
// own redraw, so a figure changing never rebuilds the scroll view under the
// person reading it.
func (a *app) diagRefresh() {
	if a.diagMem == nil {
		return
	}
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	uptime := time.Duration(0)
	if !a.startedAt.IsZero() {
		uptime = a.cx.Now().Sub(a.startedAt)
	}
	a.diagMem.Set(diagMemory{HeapAlloc: mem.HeapAlloc, HeapSys: mem.Sys, HeapIdle: mem.HeapIdle,
		Goroutines: runtime.NumGoroutine(), Uptime: uptime})
	procs := diagProcs(a.processList())
	a.diagProcs.Set(&procs)
	events := diagLogEvents(a.diagSnapshot())
	a.diagLog.Set(&events)
}

// stopProcess ends one process the diagnostics page lists: a pi session's
// engine, which leaves the transcript and its tab and starts again with the
// next message, or a terminal tab, which closes.
func (a *app) stopProcess(p procInfo) {
	switch p.Kind {
	case "pi":
		if s := a.byID[p.ID]; s != nil {
			a.closeAgent(s)
		}
	case "shell":
		if a.term != nil {
			a.term.remove(p.ID)
		}
	case "warm":
		a.retireWarmPi(p.ID)
	case "warm-acp":
		if p.acp != nil {
			a.retireWarmACP(p.ID, p.acp)
		}
	}
	a.diagRefresh()
}

// initDiag starts the journal worker and records the launch without secrets.
func (a *app) initDiag() {
	if a.st == nil {
		return
	}
	a.diagPath = filepath.Join(a.st.dir, "logs", "events.jsonl")
	a.diagJournal = newDiagJournal(a.diagPath)
	a.startedAt = time.Now()
	if a.cx != nil {
		a.cx.Cleanup(a.closeDiag)
	}
	a.logEvent("info", "startup", "", "应用启动 %s · %s/%s · Go %s · PID %d", appinfo.Version, runtime.GOOS, runtime.GOARCH, runtime.Version(), os.Getpid())
	if len(os.Args) > 0 {
		a.logEvent("info", "startup", "", "启动参数：%s", diagCommand(os.Args[0], os.Args[1:]))
	}
}

// diagf adapts existing diagnostic callers to the structured journal.
func (a *app) diagf(level, format string, args ...any) {
	text := fmt.Sprintf(format, args...)
	a.logEvent(level, diagCategory(text), "", "%s", text)
}

func (a *app) logEvent(level, category, sessionID, format string, args ...any) {
	ev := diagEvent{Version: 1, Time: time.Now(), Level: level, Category: category,
		Session: diagSessionKey(sessionID), Text: redactDiagText(fmt.Sprintf(format, args...))}
	a.diagMu.Lock()
	defer a.diagMu.Unlock()
	a.diagSeq++
	ev.ID = fmt.Sprintf("%d-%d", a.startedAt.UnixNano(), a.diagSeq)
	a.diagEvents = append(a.diagEvents, ev)
	if len(a.diagEvents) > diagRing {
		a.diagEvents = a.diagEvents[len(a.diagEvents)-diagRing:]
	}
	if a.diagJournal != nil {
		a.diagJournal.append(ev)
	}
}

func (a *app) closeDiag() {
	if a.diagJournal != nil {
		a.logEvent("info", "app", "", "应用退出")
		a.diagJournal.close()
	}
}

// diagSnapshot copies the newest events, oldest first.
func (a *app) diagSnapshot() []diagEvent {
	a.diagMu.Lock()
	defer a.diagMu.Unlock()
	out := make([]diagEvent, len(a.diagEvents))
	copy(out, a.diagEvents)
	return out
}

// clearDiag forgets the in-memory events; the file stays.
func (a *app) clearDiag() {
	a.diagMu.Lock()
	a.diagEvents = nil
	a.diagMu.Unlock()
}

// diagDir is the folder the log file lives in.
func (a *app) diagDir() string {
	if a.diagPath == "" {
		return ""
	}
	return filepath.Dir(a.diagPath)
}

// processList is the pi sessions and terminals the app is running.
func (a *app) processList() []procInfo {
	var out []procInfo
	if w := a.warmPiInfo(); w != nil {
		out = append(out, procInfo{Kind: "warm", ID: w.ID, Name: apptext.T("pi 预热进程"),
			Detail: shortPath(w.Dir, 48), State: "预热", PID: w.C.pid(), CanStop: true,
			Started: w.Started, Stderr: w.C.stderrText()})
	}
	if w := a.warmACPInfo(); w != nil {
		out = append(out, procInfo{Kind: "warm-acp", ID: w.Preset.ID,
			Name: apptext.T("ACP 预热进程") + " · " + w.Preset.Name, acp: w.C,
			Detail: shortPath(w.Cwd, 48), State: "预热", PID: w.C.pid(), CanStop: true,
			Started: w.Started, Stderr: w.C.stderrText()})
	}
	for _, s := range a.all {
		if s.warmPi != nil {
			out = append(out, procInfo{Kind: "warm", ID: s.ID, Name: apptext.T("pi 预热进程"),
				Detail: shortPath(s.WS, 48), State: "预热", PID: s.warmPi.C.pid(), CanStop: true,
				Started: s.updated.GetUntracked(), Stderr: s.warmPi.C.stderrText()})
			continue
		}
		if s.engine == nil {
			continue
		}
		state := "就绪"
		switch s.status.GetUntracked() {
		case statusStarting:
			state = "启动中"
		case statusRunning:
			state = "运行中"
		case statusWaiting:
			state = "等待"
		case statusFailed:
			state = "失败"
		}
		out = append(out, procInfo{Kind: "pi", ID: s.ID, Name: s.title.GetUntracked(),
			Detail: shortPath(s.WS, 48), State: state, PID: s.engine.pid(), CanStop: true,
			Started: s.updated.GetUntracked(), Stderr: s.engine.stderrText()})
	}
	if a.term != nil {
		for _, tab := range a.term.tabs.GetUntracked() {
			state := "运行中"
			if tab.state != nil {
				switch tab.state.GetUntracked() {
				case termStarting:
					state = "启动中"
				case termExited:
					state = "已退出"
				case termFailed:
					state = "失败"
				}
			}
			out = append(out, procInfo{Kind: "shell", ID: tab.ID, Name: tab.Title.GetUntracked(),
				Detail: shortPath(tab.Cwd, 48), State: state, Run: tab.run, CanStop: tab.state == nil || tab.state.GetUntracked() != termExited})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Kind < out[j].Kind })
	return out
}

// diagnosticText is the report copied for a bug report.
func (a *app) diagnosticText() string {
	var b strings.Builder
	fmt.Fprintf(&b, "PiDeck %s\n", appinfo.Version)
	fmt.Fprintf(&b, "%s/%s · Go %s\n", runtime.GOOS, runtime.GOARCH, runtime.Version())
	if a.st != nil {
		fmt.Fprintf(&b, "数据目录：%s\n", a.st.dir)
	}
	if a.env != nil {
		info := a.env.GetUntracked()
		fmt.Fprintf(&b, "pi：%s %s\n", info.PiPath, info.PiVersion)
		if info.PiError != "" {
			fmt.Fprintf(&b, "pi 错误：%s\n", info.PiError)
		}
	}
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	fmt.Fprintf(&b, "goroutine：%d · 堆：%.1f MB · 已提交：%.1f MB · 空闲：%.1f MB · 启动于 %s\n",
		runtime.NumGoroutine(), float64(mem.HeapAlloc)/(1<<20), float64(mem.Sys)/(1<<20),
		float64(mem.HeapIdle)/(1<<20), a.startedAt.Format(time.RFC3339))
	b.WriteString("\n进程：\n")
	procs := a.processList()
	if len(procs) == 0 {
		b.WriteString("  （没有运行中的进程）\n")
	}
	for _, p := range procs {
		fmt.Fprintf(&b, "  %s · %s · %s · %s", p.Kind, p.Name, p.State, p.Detail)
		if p.PID > 0 {
			fmt.Fprintf(&b, " · pid %d", p.PID)
		}
		b.WriteString("\n")
	}
	b.WriteString("\n最近日志：\n")
	for _, ev := range a.diagSnapshot() {
		fmt.Fprintf(&b, "  %s [%s/%s] %s\n", ev.Time.Format("15:04:05"), ev.Level, ev.Category, ev.Text)
	}
	return b.String()
}
