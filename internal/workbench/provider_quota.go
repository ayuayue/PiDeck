//go:build !js && !android && !ios

package workbench

import (
	"context"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/core"
)

// Account readings are shared by provider, never by model or session. They
// contain no credentials and are not persisted or sent to remote clients.
type providerQuotaView struct {
	Result   usageProbeResult
	Problem  string
	Checked  time.Time
	Interval time.Duration
	Busy     bool
	Enabled  bool
	Loaded   bool
}

type providerQuota struct {
	view   *core.Signal[providerQuotaView]
	seq    uint64
	cancel context.CancelFunc
}

func (a *app) quotaFor(id string) *providerQuota {
	if a.providerQuotas == nil {
		a.providerQuotas = map[string]*providerQuota{}
	}
	q := a.providerQuotas[id]
	if q == nil {
		q = &providerQuota{view: core.NewSignalFunc(a.cx, providerQuotaView{}, nil)}
		a.providerQuotas[id] = q
	}
	return q
}

func quotaDue(v providerQuotaView, now time.Time) bool {
	return !v.Busy && (!v.Loaded || (v.Interval > 0 && now.Sub(v.Checked) >= v.Interval))
}

func (a *app) invalidateProviderQuota(id string) {
	if q := a.providerQuotas[id]; q != nil {
		q.seq++
		if q.cancel != nil {
			q.cancel()
		}
		q.view.Set(providerQuotaView{})
	}
}

func (a *app) refreshProviderQuota(id string, force bool) {
	if id == "" {
		return
	}
	q := a.quotaFor(id)
	v := q.view.GetUntracked()
	if v.Busy || (!force && !quotaDue(v, a.cx.Now())) {
		return
	}
	q.seq++
	seq := q.seq
	v.Busy, v.Problem = true, ""
	q.view.Set(v)
	ctx, cancel := context.WithCancel(a.lifetime)
	q.cancel = cancel
	piPath := a.piPath()
	fallback := providerConfig{ID: id}
	for _, p := range a.providers.GetUntracked() {
		if p.ID == id {
			fallback.API, fallback.BaseURL = p.API, p.BaseURL
			break
		}
	}
	go func() {
		defer cancel()
		cfg, _, err := loadUsageProbeConfig(id)
		provider := fallback
		for _, p := range readCatalogProviders() {
			if p.ID == id {
				if provider.BaseURL == "" {
					provider.BaseURL = p.BaseURL
				}
				if provider.API == "" {
					provider.API = p.API
				}
				break
			}
		}
		for _, p := range readProviderConfigs() {
			if p.ID == id {
				if p.BaseURL != "" {
					provider.BaseURL = p.BaseURL
				}
				if p.API != "" {
					provider.API = p.API
				}
				provider.APIKey, provider.Headers = p.APIKey, p.Headers
				break
			}
		}
		enabled, _, timeout, interval := effectiveUsageProbe(provider, cfg)
		next := providerQuotaView{Enabled: enabled, Loaded: true, Interval: time.Duration(interval) * time.Minute}
		if err == nil && enabled {
			requestCtx, stop := context.WithTimeout(ctx, time.Duration(timeout)*time.Second)
			credential := providerModelCredential{}
			// Panel-specific secrets must not start pi or resolve chat keys.
			if cfg.APIKey == "" && cfg.Template != "cookie" && cfg.Template != "newapi" && cfg.Template != "volcengine" {
				credential = resolveProviderModelCredential(requestCtx, piPath, provider)
			}
			next.Result, err = queryProviderUsage(requestCtx, appHTTPClient, provider, credential, cfg)
			stop()
		}
		if err != nil {
			next.Problem = err.Error()
		}
		a.cx.Post(func() {
			if q.seq != seq || a.lifetime.Err() != nil {
				return
			}
			next.Checked = a.cx.Now()
			q.view.Set(next)
			q.cancel = nil
		})
	}()
}

func quotaStatus(v providerQuotaView) string {
	switch {
	case v.Busy:
		return apptext.T("正在查询…")
	case v.Problem != "":
		return v.Problem
	case !v.Loaded:
		return apptext.T("未测量")
	case !v.Enabled:
		return apptext.T("用量查询未启用")
	}
	return ""
}

func quotaWindowPercent(w usageProbeWindow) (float64, bool) {
	if w.percent != nil {
		return usageProbeClamp(*w.percent), true
	}
	if w.total != nil && *w.total > 0 && w.used != nil {
		return usageProbeClamp(*w.used / *w.total * 100), true
	}
	return 0, false
}
