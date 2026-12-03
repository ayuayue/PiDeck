//go:build !js && !android && !ios

package workbench

import (
	"strings"
)

type nativeSessionPreview struct {
	ref     nativeAgentSession
	text    string
	err     string
	loading bool
}

func (a *app) previewNativeAgentSession(ws *workspace, ref nativeAgentSession) {
	state := a.nativeDiscovery.GetUntracked()
	if state.project != ws {
		return
	}
	preview := &nativeSessionPreview{ref: ref, loading: ref.path != ""}
	state.preview = preview
	a.nativeDiscovery.Set(state)
	if !preview.loading {
		return
	}
	go func() {
		history, err := readNativeTranscript(ref.source, ref.path)
		result := nativeSessionPreview{ref: ref}
		if err != nil {
			result.err = err.Error()
		} else {
			result.text = nativePreviewText(history)
		}
		a.cx.Post(func() {
			state := a.nativeDiscovery.GetUntracked()
			if state.preview == preview {
				state.preview = &result
				a.nativeDiscovery.Set(state)
			}
		})
	}()
}

func nativePreviewText(history []turn) string {
	var text strings.Builder
	for _, t := range history[max(0, len(history)-30):] {
		for _, message := range []string{t.Prompt, t.Final} {
			if message != "" {
				if text.Len() != 0 {
					text.WriteString("\n\n")
				}
				text.WriteString(shorten(message, 4000))
			}
		}
	}
	return text.String()
}
