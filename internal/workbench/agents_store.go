//go:build !js && !android && !ios

package workbench

// Custom agents, as the manager dialog reads and writes them. The app
// still accepts agents/*.json written by hand; custom.json is the one
// file the dialog owns, so editing never rewrites a user's other files.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	yaml "go.yaml.in/yaml/v3"
)

// agentFile is one file of agents.
type agentFile struct {
	Agents []agentPersona `json:"agents" yaml:"agents"`
}

// customAgentsFile is the file the manager edits.
func (a *app) customAgentsFile() string {
	dir := a.agentsDir()
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, "custom.json")
}

// customAgents reads the manager's own list.
func (a *app) customAgents() []agentPersona {
	return readCustomAgents(a.customAgentsFile())
}

func readCustomAgents(path string) []agentPersona {
	if path == "" {
		return nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var file agentFile
	if json.Unmarshal(raw, &file) != nil || len(file.Agents) == 0 {
		if yaml.Unmarshal(raw, &file) != nil {
			return nil
		}
	}
	out := make([]agentPersona, 0, len(file.Agents))
	for _, p := range file.Agents {
		p.ID = strings.TrimSpace(p.ID)
		p.Name = strings.TrimSpace(p.Name)
		p.Description = strings.TrimSpace(p.Description)
		p.Prompt = strings.TrimSpace(p.Prompt)
		if p.ID == "" || p.Name == "" || p.Prompt == "" || !pluginSettingKey.MatchString(p.ID) {
			continue
		}
		p.Icon = nil
		p.Plugin = ""
		out = append(out, p)
	}
	return out
}

// saveCustomAgents writes the manager's list atomically.
func (a *app) saveCustomAgents(list []agentPersona) error {
	return saveCustomAgentsIn(a.agentsDir(), list)
}

func saveCustomAgentsIn(dir string, list []agentPersona) error {
	if dir == "" {
		return fmt.Errorf("找不到数据目录")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(agentFile{Agents: list}, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(dir, "custom.json"), data, 0o644)
}

// isCustomAgent reports whether the manager owns this agent's file.
func (a *app) isCustomAgent(id string) bool {
	for _, p := range a.customAgents() {
		if p.ID == id {
			return true
		}
	}
	return false
}

// agentDraft is one submission of the manager's form. oldID is the agent
// being edited, empty for a new one.
type agentDraft struct {
	oldID, id, name, description, prompt string
}

func (d agentDraft) trimmed() agentDraft {
	d.id = strings.TrimSpace(d.id)
	d.name = strings.TrimSpace(d.name)
	d.description = strings.TrimSpace(d.description)
	d.prompt = strings.TrimSpace(d.prompt)
	return d
}

// validate checks what needs no files, so it can run before any worker.
func (d agentDraft) validate() error {
	switch {
	case d.id == "" || d.name == "" || d.prompt == "":
		return fmt.Errorf("id、名称和提示词都要填")
	case !pluginSettingKey.MatchString(d.id):
		return fmt.Errorf("id 只能包含字母、数字、点、下划线和短横线")
	}
	return nil
}

// writeAgentDraft re-reads dir so the id check and the write use one view.
// plugins is the caller's snapshot of the plugin agents.
func writeAgentDraft(dir string, plugins []agentPersona, d agentDraft) error {
	if err := d.validate(); err != nil {
		return err
	}
	if d.oldID != d.id {
		for _, p := range append(readAgentList(dir), plugins...) {
			if p.ID == d.id {
				return fmt.Errorf("已经有这个 id 的智能体")
			}
		}
	}
	var list []agentPersona
	if dir != "" {
		list = readCustomAgents(filepath.Join(dir, "custom.json"))
	}
	out := make([]agentPersona, 0, len(list)+1)
	replaced := false
	for _, p := range list {
		if p.ID == d.oldID && d.oldID != "" {
			p.ID, p.Name, p.Description, p.Prompt = d.id, d.name, d.description, d.prompt
			replaced = true
		}
		out = append(out, p)
	}
	if !replaced {
		out = append(out, agentPersona{ID: d.id, Name: d.name, Description: d.description, Prompt: d.prompt})
	}
	return saveCustomAgentsIn(dir, out)
}

// upsertAgent adds or updates an agent synchronously from the form's fields.
func (a *app) upsertAgent(oldID, id, name, description, prompt string) error {
	d := agentDraft{oldID: oldID, id: id, name: name, description: description, prompt: prompt}.trimmed()
	if err := writeAgentDraft(a.agentsDir(), a.withPluginAgents(nil), d); err != nil {
		return err
	}
	a.bumpAgentRev()
	return nil
}

// bumpAgentRev redraws the manager when there is a scope.
func (a *app) bumpAgentRev() {
	if a.agentManageRev != nil {
		a.agentManageRev.Update(func(n int) int { return n + 1 })
	}
}

// removeCustomAgent deletes one the manager owns.
func (a *app) removeCustomAgent(id string) error {
	if err := removeCustomAgentIn(a.agentsDir(), id); err != nil {
		return err
	}
	a.bumpAgentRev()
	return nil
}

func removeCustomAgentIn(dir, id string) error {
	var list []agentPersona
	if dir != "" {
		list = readCustomAgents(filepath.Join(dir, "custom.json"))
	}
	out := make([]agentPersona, 0, len(list))
	for _, p := range list {
		if p.ID != id {
			out = append(out, p)
		}
	}
	return saveCustomAgentsIn(dir, out)
}
