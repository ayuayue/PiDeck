//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
)

// Viewing account usage never starts pi, executes a command key or borrows a
// different provider's environment variable. OAuth refresh remains pi's job.
func resolveUsageProbeCredential(provider providerConfig, cfg usageProbeConfig, now time.Time) (providerModelCredential, error) {
	if cfg.APIKey != "" || cfg.Template == "cookie" || cfg.Template == "newapi" || cfg.Template == "volcengine" {
		return providerModelCredential{}, nil
	}
	resolve := func(value string) (providerModelCredential, error) {
		source, _ := keyOrigin(value)
		if source == keyCommand {
			return providerModelCredential{}, errors.New(apptext.T("用量查询不支持执行命令形式的密钥，请使用环境变量或令牌"))
		}
		key := strings.TrimSpace(providerHeaderValue(value))
		if key == "" {
			return providerModelCredential{}, errors.New(apptext.T("用量查询缺少凭据"))
		}
		return providerModelCredential{Value: key}, nil
	}
	doc, err := readAuthDoc()
	if err != nil {
		return providerModelCredential{}, errors.New(apptext.T("用量查询缺少凭据"))
	}
	if raw, ok := doc[provider.ID]; ok {
		var auth struct {
			Type    string `json:"type"`
			Key     string `json:"key"`
			Access  string `json:"access"`
			Expires int64  `json:"expires"`
		}
		if json.Unmarshal(raw, &auth) != nil {
			return providerModelCredential{}, errors.New(apptext.T("用量查询缺少凭据"))
		}
		switch auth.Type {
		case "oauth":
			if auth.Expires > 0 && !now.Before(time.UnixMilli(auth.Expires)) {
				return providerModelCredential{}, errors.New(apptext.T("登录已过期，请重新登录"))
			}
			credential, err := resolve(auth.Access)
			credential.Bearer = true
			return credential, err
		case "", "api_key":
			return resolve(auth.Key)
		default:
			return providerModelCredential{}, errors.New(apptext.T("用量查询缺少凭据"))
		}
	}
	if strings.TrimSpace(provider.APIKey) != "" {
		return resolve(provider.APIKey)
	}
	id := strings.ToUpper(strings.NewReplacer("-", "_", ".", "_").Replace(provider.ID))
	for _, name := range []string{envVarOf(provider.ID), id + "_API_KEY", id + "_KEY"} {
		if name != "" && strings.TrimSpace(os.Getenv(name)) != "" {
			return resolve(os.Getenv(name))
		}
	}
	return providerModelCredential{}, errors.New(apptext.T("用量查询缺少凭据"))
}
