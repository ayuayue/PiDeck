//go:build !js && !android && !ios

package workbench

// The app's state and the actions the screen calls. Signals hold what the
// views read; pi's events are folded in here, on the UI thread.

import (
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"example.com/pideck/internal/remotewire"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
)

type turnPhase uint8

const (
	phaseIdle turnPhase = iota
	phaseLaunching
	phaseReadingState
	phaseConnectingACP
	phaseOpeningSession
	phaseReadingHistory
	phaseApplyingSettings
	phaseCompactingACP
	phaseThinkingACP
	phaseReplyingACP
)

// session is one pi conversation. Its signals outlive its engine: closing a
// tab keeps the transcript and the draft, reopening it reattaches to the
// session file.
type session struct {
	codexLaunch codexLaunchSettings
	deleting    bool   // the owning store is moving this session to its trash
	deleteReady func() // a confirmed deletion waiting for startup to settle
	stopDraft   func()
	ID          string
	WS          string
	File        string
	// Created is when the session began, as its header or a fresh session
	// says: the card a resting pointer opens reads it. It changes only when
	// the file is read again, so it is not a signal.
	Created  time.Time
	Target   target
	External bool // a session in pi's own store, opened in place
	// Parent is the session this one grew out of, as its header says: a
	// persisted subagent and a fork both name their spawning session.
	Parent              string
	orchestrationID     string // host-managed worker; UI cannot send or reconfigure
	orchestrationPrompt bool   // graph-local permission for the one host prompt

	title       *core.Signal[string]
	status      *core.Signal[sessionStatus]
	phase       *core.Signal[turnPhase]
	turns       *core.Signal[[]turn]
	draft       *core.Signal[string]
	draftChange *core.Signal[*viewkit.DraftChange]
	images      *core.Signal[[]remotewire.Image]
	// composing enables Send while the native input method has visible
	// uncommitted text. Only the committed full field becomes the draft.
	composing *core.Signal[string]
	// commitDraft defers a send until the mounted editor reports its native
	// commit and blur. It returns false when the draft is already settled.
	commitDraft func(func()) bool
	// pasteFiles are long pastes kept out of the field: each one is written
	// to the app's data directory, shown as a chip, and folded into the
	// prompt when the message is sent.
	pasteFiles *core.Signal[[]pastedText]
	// pendingPaste is the text a long paste is about to put in the field.
	// Its edit is undone so the text lives in the chip alone.
	pendingPaste   string
	model          *core.Signal[modelInfo]
	models         *core.Signal[[]modelInfo]
	modelsBusy     *core.Signal[bool]
	thinking       *core.Signal[string]
	levels         *core.Signal[[]string]
	modelSelection modelSelectionState
	// usage is what the session has spent, and perf how fast its last
	// reply came and how much of every prompt the cache served.
	usage   *core.Signal[usageInfo]
	perf    *core.Signal[replyPerf]
	stats   *core.Signal[sessionStats]
	updated *core.Signal[time.Time]
	loaded  *core.Signal[bool]
	// dropTail orders background file-drop batches before publishing them.
	dropTail    <-chan struct{}
	dropPending *core.Signal[int]

	// histFile is how many messages the transcript was painted from the
	// session file, so pi is not asked for a copy already on screen.
	histFile int
	notice   *core.Signal[string]
	// steering mirrors pi's queue: messages that take effect before its
	// next call. sending holds the follow-ups this app keeps for the end of
	// the turn.
	steering  *core.Signal[[]queuedMessage]
	sending   *core.Signal[[]queuedMessage]
	queueBusy *core.Signal[bool]
	// Queue RPCs run in order; clearing defers its transient projection.
	queueTail    <-chan struct{}
	queueOps     int
	queueEditing bool
	queueLatest  []string
	queueSeen    bool
	// ask is the request the card shows; asks wait behind it, oldest
	// first, and askPending counts them all for the rail's badge. askUI
	// holds what the card has typed and answered.
	ask        *core.Signal[*extensionAsk]
	asks       []*extensionAsk
	askPending *core.Signal[int]
	askUI      *core.Signal[askUIState]
	// askTexts is what the card's fields hold. Typing writes only this, so
	// a keystroke redraws the field and not the card around it.
	askTexts *core.Signal[map[string]string]
	window   *core.Signal[int]
	// transcript is the virtual turn list inside the conversation's scroll view.
	transcript core.Ref
	readTurn   string
	readOffset core.Points
	findTurn   string // the matching turn currently shown by conversation find
	findBack   bool   // enter that turn at its last highlighted occurrence
	// todos is the agent's task list.
	todos *core.Signal[[]todoItem]
	// todoDismissed is the list the strip was closed on: it stays away
	// until the list changes again. extWidgets holds what extensions
	// publish with setWidget, by key.
	todoDismissed string
	extWidgets    map[string][]string
	// runningSig is whether a turn is in flight. It changes twice a turn,
	// so the composer's controls are not rebuilt by every streamed delta.
	runningSig *core.Signal[bool]
	// agentMode is what the next prompt asks for: normal work, a plan, an
	// auto-continued goal, or an image. sendMode is how a message reaches a
	// running turn: steer before its next call, or a follow-up after it ends.
	agentMode *core.Signal[string]
	sendMode  *core.Signal[string]
	// goalRounds counts a goal's turns, and goalPaused holds it after the
	// user stops, until they ask it to go on.
	goalRounds int
	goalPaused *core.Signal[bool]
	// goalText is the objective the user wrote, for the goal strip.
	goalText string
	// goalExpanded keeps the user's reading choice across goal updates.
	goalExpanded bool
	// goalPauseReason describes the transition that paused automatic rounds.
	goalPauseReason string
	// Step-by-step plan execution.
	planSteps   []string
	planIndex   int
	planActive  bool
	planWaiting bool
	// readySig is whether pi answered for this session.
	readySig *core.Signal[bool]
	// retrying is set while a retry writes the fork this session shows: the
	// transcript holds a placeholder turn and nothing may be sent yet.
	retrying *core.Signal[bool]

	modelOpen   *core.Signal[bool]
	modelQuery  *core.Signal[string]
	backendOpen *core.Signal[bool]
	modeOpen    *core.Signal[bool]
	imageOpen2  *core.Signal[bool]
	toolsOpen   *core.Signal[bool]
	sendOpen    *core.Signal[bool]
	usageOpen   *core.Signal[bool]
	projectOpen *core.Signal[bool]

	streamText     *core.Signal[string]
	streamThinking *core.Signal[string]
	liveTools      *core.Signal[[]toolRun]

	conversation *chatScroll
	// tops is where each rendered turn sits in the transcript, by turn ID,
	// so the ruler can scroll to the one it stands for. Only the interface
	// thread touches it.
	tops map[string]float64

	engine            *piClient
	piGeneration      atomic.Uint64
	piStarting        <-chan *piClient
	agentClosed       bool // explicit close survives tab selection; a prompt may start it again
	agentStopping     bool // observable through status while processes release their files
	agentStopped      <-chan struct{}
	historyGeneration uint64
	historyLoading    bool
	prewarmSeq        uint64 // invalidates delayed starts and unused-process expiry
	prewarmStop       func() bool
	prewarmPending    bool // actual input waiting for history or process retirement
	prewarming        bool // this process has not accepted a prompt or explicit start
	// warmPi is a prewarmed process this session adopted but has not used
	// yet: its first message takes it over instead of booting pi.
	warmPi *warmPi

	reloadingResources *piClient

	// personaID binds the session to a built-in or custom agent.
	personaID string
	// nativeTranscript is the discovered file for the first read-only preview.
	nativeTranscript       string
	nativeTranscriptSource string

	// ACP sessions run an external agent CLI instead of pi.
	backend        string
	acpPreset      string
	acp            *acpClient
	acpStarting    <-chan *acpClient
	acpArchiveTail <-chan struct{}
	acpSID         string
	acpGeneration  uint64
	acpTurnID      string
	acpProgress    time.Time
	acpStopReason  acpStopReason
	acpText        strings.Builder
	acpThink       strings.Builder
	acpFlushDue    bool
	acpReply       func(string)
	acpCommands    *core.Signal[[]acpCommand]
	acpMode        *core.Signal[string]
	acpModes       *core.Signal[[]acpMode]
	acpOptions     *core.Signal[[]acpConfigOption]
	acpOptionBusy  *core.Signal[bool]
	acpModeOpen    *core.Signal[bool]
	acpThinkOpen   *core.Signal[bool]
	// acpPerm remembers allow-always and reject-always by tool title.
	acpPerm   map[string]string
	acpPermMu sync.Mutex
	starting  bool
	// restarting makes the exit handler start pi again instead of
	// reporting the process as gone.
	restarting    bool
	waiters       []func()
	pendingPrompt *pendingTurnPrompt

	mu         sync.Mutex
	liveText   strings.Builder // deltas not yet published
	liveThink  strings.Builder
	shownText  strings.Builder // everything published so far
	shownThink strings.Builder
	flushDue   bool

	live      bool
	extStatus map[string]string

	// openTools, openProc and openFold remember which rows, process groups
	// and turn folds the user opened or closed, by key; uiSeq changes so
	// the rows redraw.
	openTools map[string]bool
	openProc  map[string]bool
	openFold  map[string]bool
	// openPanels holds panels the app opened for this session alone, such
	// as a plan it just published; the user's own choice replaces them and
	// is kept per project (panel_folds.go).
	openPanels map[string]bool
	// procScroll is how each open process group's body reads: the scroll
	// view itself and whether it follows its newest row.
	procScroll map[string]*processFollow
	uiSeq      *core.Signal[int]
	// reply is the current model request; only ordered UI event handlers
	// mutate it. perf publishes a throttled copy for reactive views.
	reply replyMeasurement
}
