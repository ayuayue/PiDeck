package viewkit

import (
	"encoding/json"
	"strings"
)

const pastedTextStart = "<!-- pideck-pasted-text "
const pastedTextHeaderEnd = " -->\n"
const pastedTextEnd = "\n<!-- /pideck-pasted-text -->"

// PastedText is a file embedded in a recorded prompt. Its content remains
// available to the model and history after the temporary paste file expires.
type PastedText struct {
	Name string
	Text string
}

type pastedTextHeader struct {
	Name  string `json:"name"`
	Bytes int    `json:"bytes"`
}

// PastedTextPrompt records a paste's identity alongside its unchanged text.
// The byte count distinguishes the boundary from similar text inside a paste.
func PastedTextPrompt(name, text string) string {
	header, _ := json.Marshal(pastedTextHeader{Name: name, Bytes: len(text)})
	return pastedTextStart + string(header) + pastedTextHeaderEnd + text + pastedTextEnd
}

// SplitPastedTextPrompt projects recorded attachments out of the visible body.
// Unmarked messages and incomplete markers remain ordinary visible text.
func SplitPastedTextPrompt(prompt string) (string, []PastedText) {
	var files []PastedText
	var body strings.Builder
	last, search := 0, 0
	for search < len(prompt) {
		at := strings.Index(prompt[search:], pastedTextStart)
		if at < 0 {
			break
		}
		at += search
		headerAt := at + len(pastedTextStart)
		search = headerAt
		if at > 0 && prompt[at-1] != '\n' {
			continue
		}
		headerText := prompt[headerAt:]
		headerText = headerText[:min(len(headerText), 1024+len(pastedTextHeaderEnd))]
		end := strings.Index(headerText, pastedTextHeaderEnd)
		if end < 0 {
			continue
		}
		var header pastedTextHeader
		if json.Unmarshal([]byte(prompt[headerAt:headerAt+end]), &header) != nil || header.Name == "" || header.Bytes < 0 {
			continue
		}
		textAt := headerAt + end + len(pastedTextHeaderEnd)
		if header.Bytes > len(prompt)-textAt {
			continue
		}
		textEnd := textAt + header.Bytes
		if !strings.HasPrefix(prompt[textEnd:], pastedTextEnd) {
			continue
		}
		body.WriteString(prompt[last:at])
		files = append(files, PastedText{Name: header.Name, Text: prompt[textAt:textEnd]})
		last = textEnd + len(pastedTextEnd)
		search = last
	}
	if len(files) == 0 {
		return prompt, nil
	}
	body.WriteString(prompt[last:])
	return strings.TrimSpace(body.String()), files
}
