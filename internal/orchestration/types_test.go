//go:build !js && !android && !ios

package orchestration

import (
	"testing"
	"time"
)

func TestExecutionSelectionPriorityAndFreeze(t *testing.T) {
	scope := Scope{Owner: "parent", Grant: "turn", Project: "repo", Deadline: time.Now().Add(time.Hour)}
	defaults := Selection{Backend: "pi", Provider: "first", Model: "cheap", Thinking: "low"}
	profile := Profile{ID: "deep", Revision: 3, Project: "repo", Selection: Selection{Provider: "second", Model: "deep", Thinking: "high"}}
	request := Request{RequestID: "request", Prompt: "review", Profile: "deep", Selection: Selection{Thinking: "medium"}}
	got, err := Resolve(scope, request, []Profile{profile}, defaults)
	if err != nil {
		t.Fatal(err)
	}
	if got.Resolved.Model != "deep" || got.Resolved.Provider != "second" || got.Resolved.Thinking != "medium" || got.Profile.Revision != 3 {
		t.Fatalf("wrong resolution: %+v", got)
	}
	profile.Selection.Model = "edited"
	request.Selection.Model = "caller-edited"
	if got.Profile.Selection.Model != "deep" || got.Requested.Selection.Model != "" {
		t.Fatal("configuration was not frozen")
	}
	acp, err := Resolve(scope, Request{RequestID: "acp", Prompt: "review", Selection: Selection{Backend: "acp", Instance: "codex", Model: "native"}}, nil, defaults)
	if err != nil {
		t.Fatal(err)
	}
	if acp.Resolved.Provider != "" || acp.Resolved.Thinking != "" {
		t.Fatalf("pi configuration leaked across backend: %+v", acp.Resolved)
	}
}
func TestExecutionSelectionBackendDefaultClearsInheritedValues(t *testing.T) {
	scope := Scope{Owner: "p", Grant: "g", Project: "repo", Deadline: time.Now().Add(time.Hour)}
	defaults := Selection{Backend: "pi", Provider: "p", Model: "m", Thinking: "high"}
	config, err := Resolve(scope, Request{RequestID: "default", Prompt: "review", Selection: Selection{UseBackendDefault: true}}, nil, defaults)
	if err != nil {
		t.Fatal(err)
	}
	if !config.Resolved.UseBackendDefault || config.Resolved.Model != "" || config.Resolved.Provider != "" || config.Resolved.Thinking != "" {
		t.Fatalf("default retained inherited selection: %+v", config.Resolved)
	}
}

func TestExecutionSelectionRejectsInvalidCrossBackendOptions(t *testing.T) {
	scope := Scope{Owner: "p", Grant: "g", Project: "repo", Deadline: time.Now().Add(time.Hour)}
	for _, selection := range []Selection{{Backend: "acp"}, {Backend: "pi", Model: "without-provider"}, {Backend: "acp", Instance: "x", Provider: "pi-provider"}, {Backend: "pi", Options: map[string]string{"mode": "unsafe"}}, {Backend: "pi", Instance: "ignored-account"}, {Backend: "pi", UseBackendDefault: true, Provider: "p", Model: "m"}} {
		if _, err := Resolve(scope, Request{RequestID: "r", Prompt: "review", Selection: selection}, nil, Selection{}); err == nil {
			t.Fatalf("accepted invalid selection: %+v", selection)
		}
	}
}
