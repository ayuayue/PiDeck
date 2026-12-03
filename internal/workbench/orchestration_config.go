//go:build !js && !android && !ios

package workbench

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"example.com/pideck/internal/orchestration"
)

// applyDelegationConfig never calls preference-writing UI helpers. An ACP
// model change replaces the option table before later values are validated.
func applyDelegationConfig(ctx context.Context, requested orchestration.Selection, pi *piClient, acp *acpClient, sid string, initial []acpConfigOption) (orchestration.Selection, error) {
	if acp != nil {
		if acp.codex != nil {
			return confirmCodexDelegationConfig(ctx, requested, initial)
		}
		return applyACPDelegationConfig(ctx, requested, initial, func(option acpConfigOption, value acpConfigValue) ([]acpConfigOption, error) {
			return acp.setConfigOption(sid, option, value)
		})
	}
	effective := requested
	if pi == nil {
		return effective, errors.New("worker backend is unavailable")
	}
	if err := ctx.Err(); err != nil {
		return effective, err
	}
	var state piModelState
	var err error
	if requested.Model != "" || requested.Thinking != "" {
		var model *modelInfo
		if requested.Model != "" {
			model = &modelInfo{ID: requested.Model, Provider: requested.Provider}
		}
		state, _, err = applyPiModelSelection(pi, model, requested.Thinking, false)
	} else {
		err = pi.call(map[string]any{"type": "get_state"}, &state, 20*time.Second)
	}
	if err != nil {
		return effective, err
	}
	if state.Model == nil || state.Model.ID == "" {
		return effective, errors.New("execution_config_unconfirmed: pi did not report its model")
	}
	effective.UseBackendDefault = false
	effective.Model = state.Model.ID
	effective.Provider = state.Model.Provider
	effective.Thinking = state.ThinkingLevel
	if requested.Model != "" && (requested.Model != effective.Model || requested.Provider != effective.Provider) {
		return effective, errors.New("execution_config_unconfirmed: pi selected a different model")
	}
	if requested.Thinking != "" && requested.Thinking != effective.Thinking {
		return effective, errors.New("execution_config_unconfirmed: pi selected a different thinking level")
	}
	return effective, ctx.Err()
}

func confirmCodexDelegationConfig(ctx context.Context, requested orchestration.Selection, options []acpConfigOption) (orchestration.Selection, error) {
	effective := orchestration.Selection{Backend: requested.Backend, Instance: requested.Instance}
	if option := acpOptionByKind(options, acpOptionModel); option != nil {
		effective.Model = option.CurrentValue.text()
	}
	if option := acpOptionByKind(options, acpOptionThinking); option != nil {
		effective.Thinking = option.CurrentValue.text()
	}
	if effective.Model == "" || (requested.Model != "" && requested.Model != effective.Model) ||
		(requested.Thinking != "" && requested.Thinking != effective.Thinking) {
		return effective, errors.New("execution_config_unconfirmed: Codex did not confirm the requested configuration")
	}
	return effective, ctx.Err()
}
func applyACPDelegationConfig(ctx context.Context, requested orchestration.Selection, options []acpConfigOption, set func(acpConfigOption, acpConfigValue) ([]acpConfigOption, error)) (orchestration.Selection, error) {
	effective := orchestration.Selection{Backend: "acp", Instance: requested.Instance, Options: map[string]string{}}
	find := func(kind acpOptionKind) (acpConfigOption, error) {
		var found acpConfigOption
		for _, o := range options {
			if o.kind() == kind {
				if found.ID != "" {
					return found, errors.New("ambiguous ACP configuration category")
				}
				found = o
			}
		}
		if found.ID == "" {
			return found, errors.New("execution_config_invalid: ACP option is unsupported")
		}
		return found, nil
	}
	apply := func(o acpConfigOption, value string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		v := acpPreferredValue(o, value)
		if !o.hasValue(v) {
			return fmt.Errorf("execution_config_invalid: unsupported value for %s", o.ID)
		}
		next, err := set(o, v)
		if err != nil {
			return err
		}
		options = next
		for _, current := range options {
			if current.ID == o.ID && current.CurrentValue.equal(v) {
				return nil
			}
		}
		return fmt.Errorf("execution_config_unconfirmed: ACP did not confirm %s", o.ID)
	}
	if requested.Model != "" {
		o, err := find(acpOptionModel)
		if err != nil {
			return effective, err
		}
		if err = apply(o, requested.Model); err != nil {
			return effective, err
		}
	}
	if requested.Thinking != "" {
		o, err := find(acpOptionThinking)
		if err != nil {
			return effective, err
		}
		if err = apply(o, requested.Thinking); err != nil {
			return effective, err
		}
	}
	ids := make([]string, 0, len(requested.Options))
	for id := range requested.Options {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		value := requested.Options[id]
		var option acpConfigOption
		for _, o := range options {
			if o.ID == id {
				option = o
				break
			}
		}
		if option.ID == "" || !delegationModelOption(option) || option.kind() == acpOptionModel || option.kind() == acpOptionThinking {
			return effective, fmt.Errorf("execution_config_invalid: %s is not a model parameter", id)
		}
		if err := apply(option, value); err != nil {
			return effective, err
		}
	}
	for _, o := range options {
		if !delegationModelOption(o) {
			continue
		}
		if o.kind() == acpOptionModel {
			effective.Model = o.CurrentValue.text()
		} else if o.kind() == acpOptionThinking {
			effective.Thinking = o.CurrentValue.text()
		} else {
			effective.Options[o.ID] = acpPreferenceText(o.CurrentValue)
		}
	}
	if effective.Model == "" {
		return effective, errors.New("execution_config_unconfirmed: ACP does not expose its current model")
	}
	if requested.Model != "" && effective.Model != requested.Model {
		return effective, errors.New("execution_config_unconfirmed: ACP model changed while applying parameters")
	}
	if requested.Thinking != "" && effective.Thinking != requested.Thinking {
		return effective, errors.New("execution_config_unconfirmed: ACP thinking level changed")
	}
	for id, value := range requested.Options {
		if effective.Options[id] != value {
			return effective, errors.New("execution_config_unconfirmed: ACP parameter changed")
		}
	}
	return effective, ctx.Err()
}
func delegationModelOption(o acpConfigOption) bool {
	return o.kind() == acpOptionModel || o.kind() == acpOptionThinking || strings.EqualFold(strings.TrimSpace(o.Category), "model_config")
}
