//go:build !js && !android && !ios

package workbench

import (
	"context"
	"errors"
	"net"
	"net/http"
	"path/filepath"
	"time"

	"example.com/pideck/internal/orchestration"
)

// The command-line client uses the desktop workflow owner. A paired
// phone or browser cannot use this endpoint with its remote token.
func (h *remoteHost) handleLocalWorkflow(w http.ResponseWriter, r *http.Request) {
	loopback := func(address string) bool {
		host, _, err := net.SplitHostPort(address)
		return err == nil && net.ParseIP(host).IsLoopback()
	}
	switch {
	case !loopback(r.RemoteAddr) || !loopback(r.Host) || r.Header.Get("Origin") != "":
		w.WriteHeader(http.StatusForbidden)
		return
	case r.Method != http.MethodPost:
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var in struct {
		Action  string                        `json:"action"`
		Project string                        `json:"project"`
		ID      string                        `json:"id"`
		Request orchestration.WorkflowRequest `json:"request"`
	}
	if err := decodeRemoteBodyLimit(r, &in, (1<<20)+(4<<10)); err != nil {
		writeRemoteJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	ctx, cancel := context.WithTimeout(h.app.lifetime, 30*time.Second)
	defer cancel()
	var status orchestration.WorkflowStatus
	var err error
	switch in.Action {
	case "start":
		if !filepath.IsAbs(in.Project) {
			err = errors.New("workflow start requires an absolute project directory")
			break
		}
		var access delegationAccess
		ok := h.app.withUI(func() {
			ws := h.app.workspaceOf(filepath.Clean(in.Project))
			if localWorkflowProject(ws) && h.app.projectTrusted(ws) {
				access = delegationAccess{scope: orchestration.Scope{Owner: desktopWorkflowOwner, Grant: in.Request.RequestID,
					Project: ws.Path, Deadline: time.Now().Add(time.Hour)}, defaults: h.app.delegationDefaults()}
			}
		})
		if !ok || access.scope.Project == "" {
			err = errors.New("workflow requires a trusted local project")
			break
		}
		status, err = h.app.submitDesktopWorkflow(ctx, access, in.Request)
	case "status", "cancel":
		if in.ID == "" {
			err = errors.New("workflow ID is required")
			break
		}
		engine, _, openErr := h.app.orchestration.open()
		if openErr != nil {
			err = openErr
		} else if in.Action == "status" {
			status, err = engine.WorkflowStatus(ctx, desktopWorkflowOwner, in.ID)
		} else {
			status, err = engine.CancelWorkflow(ctx, desktopWorkflowOwner, in.ID)
		}
	default:
		err = errors.New("expected start, status or cancel")
	}
	if err != nil && status.Run.ID == "" {
		code := http.StatusBadRequest
		if errors.Is(err, orchestration.ErrNotFound) {
			code = http.StatusNotFound
		}
		writeRemoteJSON(w, code, map[string]string{"error": err.Error()})
		return
	}
	writeRemoteJSON(w, http.StatusOK, status)
}
