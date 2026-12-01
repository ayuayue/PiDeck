//go:build !js && !android && !ios

package workbench

import (
	"context"
	"errors"
	"os"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// mediaImageLimit is the largest picture the image and vision dialogs send.
const mediaImageLimit = 20 << 20

// providerChoices reads models.json for a mounted media dialog. Opening the
// dialog reads it again; nothing on the UI thread touches the file.
func providerChoices(cx *core.Scope, enabled func() bool) *core.Resource[[]providerConfig] {
	return core.NewResource(cx, func() (struct{}, bool) { return struct{}{}, enabled() }, readProviderChoices)
}

func readProviderChoices(ctx context.Context, _ struct{}, _ core.ResourceInfo) ([]providerConfig, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	list := readProviderConfigs()
	return list, ctx.Err()
}

// providerFor is the provider a request uses: the chosen one, else the first
// when nothing is chosen or, with anyUnknown, when the choice is gone.
func providerFor(list []providerConfig, id string, anyUnknown bool) *providerConfig {
	for _, cfg := range list {
		if cfg.ID == id {
			return &cfg
		}
	}
	if len(list) > 0 && (id == "" || anyUnknown) {
		return &list[0]
	}
	return nil
}

// errNoMediaProvider is shown when models.json has no usable provider.
var errNoMediaProvider = errors.New("先选一个供应商；在设置 → 模型与认证里配置。")

// mediaProvider runs on a worker: it reads models.json for one request.
func mediaProvider(id string, anyUnknown bool) (*providerConfig, error) {
	cfg := providerFor(readProviderConfigs(), id, anyUnknown)
	if cfg == nil {
		return nil, errNoMediaProvider
	}
	return cfg, nil
}

// readMediaImage runs on a worker. The caller words the errors for its dialog.
func readMediaImage(path string) (raw []byte, tooLarge bool, err error) {
	raw, err = os.ReadFile(path)
	if err != nil {
		return nil, false, err
	}
	if len(raw) > mediaImageLimit {
		return nil, true, nil
	}
	return raw, false, nil
}

// mediaProviderRow lists the providers once read. Its own node keeps the
// dialog's inputs in place when the list arrives.
func mediaProviderRow(providers *core.Resource[[]providerConfig], selected *core.Signal[string], anyUnknown bool,
	empty string, colors ui.Colors) core.Node {
	return core.Dynamic(func(*core.Scope) core.Node {
		if providers.Loading() {
			return ui.Text(apptext.T("正在读取…"), 11, ui.Regular, colors.Muted)
		}
		list, _ := providers.Get()
		if len(list) == 0 {
			return core.Text{Content: empty, Style: core.Style{FontSize: 11, LineHeight: 16}, StyleFunc: ui.Colored(colors.Warn)}
		}
		choices := make([]choice[string], 0, len(list))
		for _, cfg := range list {
			choices = append(choices, choice[string]{Value: cfg.ID, Label: cfg.ID})
		}
		current := func() string {
			if cfg := providerFor(list, selected.Get(), anyUnknown); cfg != nil {
				return cfg.ID
			}
			return selected.Get()
		}
		return core.View{Style: core.Style{Gap: 4}, Children: []core.Node{
			ui.Text(apptext.T("供应商"), 10.5, ui.Medium, colors.Muted),
			choiceChips(choices, current, selected.Set),
		}}
	})
}

// mediaProvidersReady says the run button may start a request.
func mediaProvidersReady(providers *core.Resource[[]providerConfig]) bool {
	if providers.Loading() {
		return false
	}
	list, _ := providers.Get()
	return len(list) > 0
}
