//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"encoding/base64"
	"image"
	"net/http"
	"strings"

	"example.com/pideck/internal/remotewire"
	"github.com/nsgo-dev/nsgo/ui/chat"
)

const transcriptImagesPerMessage = 4

func transcriptImage(data []byte) (remotewire.Image, bool) {
	if len(data) == 0 || len(data) > remotewire.MaxTranscriptImageBytes {
		return remotewire.Image{}, false
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width) > 24_000_000/int64(cfg.Height) {
		return remotewire.Image{}, false
	}
	mime := http.DetectContentType(data)
	switch mime {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return remotewire.Image{Data: data, MimeType: mime}, true
	default:
		return remotewire.Image{}, false
	}
}

func piBlockImages(blocks []piContent) []remotewire.Image {
	var out []remotewire.Image
	for _, block := range blocks {
		if block.Type != "image" || len(out) >= transcriptImagesPerMessage {
			continue
		}
		image := remotewire.Image{Name: "图片"}
		if len(block.Data) <= base64.StdEncoding.EncodedLen(remotewire.MaxTranscriptImageBytes) {
			if bytes, err := base64.StdEncoding.DecodeString(block.Data); err == nil {
				if decoded, ok := transcriptImage(bytes); ok {
					image.Data, image.MimeType = decoded.Data, decoded.MimeType
				}
			}
		}
		out = append(out, image)
	}
	return out
}

func nestedToolRuns(summary *piNestedCalls) []toolRun {
	if summary == nil {
		return nil
	}
	out := make([]toolRun, 0, len(summary.Calls))
	for _, call := range summary.Calls {
		status := chat.Running
		isError := false
		switch call.Status {
		case "ok":
			status = chat.Completed
		case "error":
			status, isError = chat.Failed, true
		}
		run := newToolRun(call.ID, call.Name, call.Arguments)
		run.Status, run.IsError, run.DurationMs = status, isError, call.DurationMs
		if call.Error != "" {
			run.Output = call.Error
		}
		out = append(out, run)
	}
	return out
}

func toolRunFromResult(m piMessage) toolRun {
	blocks := m.blocks()
	status := chat.Completed
	if m.IsError {
		status = chat.Failed
	}
	run := toolRun{CallID: m.ToolCallID, Name: m.ToolName, Output: strings.TrimSpace(piBlockText(blocks)),
		Images: piBlockImages(blocks), NestedRuns: nestedToolRuns(m.NestedCalls), filePaths: toolFileArgs(m.Details),
		IsError: m.IsError, DurationMs: m.DurationMs, Status: status}
	run.withDetails(m.Details)
	return run
}
