//go:build !js && !android && !ios

package workbench

import (
	"os"
	"testing"
	"time"
)

func TestUsageProbeCredentialProviderIsolation(t *testing.T) {
	now := time.Unix(2000, 0)
	for _, tc := range []struct {
		name, id, auth, key, want string
		probe                     usageProbeConfig
		bearer, problem           bool
	}{
		{name: "no-unrelated-fallback", id: "unrelated", auth: `{}`, problem: true},
		{name: "provider-env", id: "quota-test", auth: `{}`, want: "provider-fixture"},
		{name: "known-openai-env", id: "openai", auth: `{}`, want: "openai-fixture"},
		{name: "explicit-env", id: "unrelated", auth: `{}`, key: "$QUOTA_TEST_API_KEY", want: "provider-fixture"},
		{name: "explicit-literal", id: "unrelated", auth: `{}`, key: "literal-fixture", want: "literal-fixture"},
		{name: "saved-key", id: "unrelated", auth: `{"unrelated":{"type":"api_key","key":"saved-fixture"}}`, key: "draft-fixture", want: "saved-fixture"},
		{name: "saved-env", id: "unrelated", auth: `{"unrelated":{"type":"api_key","key":"$QUOTA_TEST_API_KEY"}}`, want: "provider-fixture"},
		{name: "other-auth-ignored", id: "unrelated", auth: `{"openai":{"type":"api_key","key":"other-fixture"}}`, problem: true},
		{name: "saved-command-blocked", id: "quota-test", auth: `{"quota-test":{"type":"api_key","key":"!fixture-command"}}`, problem: true},
		{name: "connection-command-blocked", id: "quota-test", auth: `{}`, key: "!fixture-command", problem: true},
		{name: "empty-env-blocks-fallback", id: "unrelated", auth: `{}`, key: "$QUOTA_EMPTY_KEY", problem: true},
		{name: "oauth-access", id: "unrelated", auth: `{"unrelated":{"type":"oauth","access":"access-fixture","expires":3000000}}`, want: "access-fixture", bearer: true},
		{name: "expired-oauth", id: "unrelated", auth: `{"unrelated":{"type":"oauth","access":"access-fixture","expires":1000000}}`, problem: true},
		{name: "invalid-auth", id: "unrelated", auth: `{`, problem: true},
		{name: "independent-key-skips-auth", id: "unrelated", auth: `{`, key: "!fixture-command", probe: usageProbeConfig{APIKey: "panel-fixture"}},
		{name: "cookie-skips-auth", id: "unrelated", auth: `{`, probe: usageProbeConfig{Template: "cookie"}},
		{name: "newapi-skips-auth", id: "unrelated", auth: `{`, probe: usageProbeConfig{Template: "newapi"}},
		{name: "volcengine-skips-auth", id: "unrelated", auth: `{`, probe: usageProbeConfig{Template: "volcengine"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
			t.Setenv("OPENAI_API_KEY", "openai-fixture")
			t.Setenv("QUOTA_TEST_API_KEY", "provider-fixture")
			t.Setenv("QUOTA_EMPTY_KEY", "")
			t.Setenv("UNRELATED_API_KEY", "")
			t.Setenv("UNRELATED_KEY", "")
			if err := os.WriteFile(authPath(), []byte(tc.auth), 0o600); err != nil {
				t.Fatal(err)
			}
			got, err := resolveUsageProbeCredential(providerConfig{ID: tc.id, APIKey: tc.key}, tc.probe, now)
			if (err != nil) != tc.problem || got.Value != tc.want || (err == nil && got.Bearer != tc.bearer) {
				t.Errorf("credential source or failure did not match case %s (error=%v)", tc.name, err != nil)
			}
		})
	}
}
