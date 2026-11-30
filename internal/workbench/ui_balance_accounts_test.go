//go:build !js && !android && !ios

package workbench

import (
	"slices"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func balanceAccountsTestScreen(t *testing.T) (*nsgotest.App, *app, balanceAccount) {
	t.Helper()
	dir := t.TempDir()
	original := balanceAccount{ID: "account-a", Name: "Account A", URL: "https://balance.example/a", Key: "secret-A", Path: "data.balance", Currency: "CNY"}
	if err := saveBalanceAccounts(dir, []balanceAccount{original}); err != nil {
		t.Fatal(err)
	}
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, st: &store{dir: dir}, lifetime: t.Context()}
		return a.balanceAccountsSettings()
	}, nsgotest.Size(900, 800), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))
	screen.WaitUntil(5*time.Second, func() bool { return screen.Enabled("id:balance-accounts-open") })
	screen.Press("id:balance-accounts-open")
	screen.WaitFor("id:balance-account-edit-"+original.ID, 5*time.Second)
	return screen, a, original
}

func fillBalanceAccountForm(screen *nsgotest.App, account balanceAccount) {
	for _, field := range []struct{ id, value string }{
		{"name", account.Name}, {"url", account.URL}, {"key", account.Key}, {"path", account.Path}, {"currency", account.Currency},
	} {
		screen.Clear("id:balance-account-" + field.id)
		screen.Type("id:balance-account-"+field.id, field.value)
	}
}

func assertBalanceAccountForm(t *testing.T, screen *nsgotest.App, want balanceAccount) {
	t.Helper()
	for _, field := range []struct{ id, value string }{
		{"name", want.Name}, {"url", want.URL}, {"key", want.Key}, {"path", want.Path}, {"currency", want.Currency},
	} {
		if got := screen.Find("id:balance-account-" + field.id).Text; got != field.value {
			t.Errorf("balance account %s field did not retain its expected value", field.id)
		}
	}
}

func assertBalanceAccountFormReset(t *testing.T, screen *nsgotest.App, h *balanceAccountsState, wantStatus string) {
	t.Helper()
	assertBalanceAccountForm(t, screen, balanceAccount{Path: "balance", Currency: "USD"})
	if h.selected.GetUntracked() != "" || h.deleting.GetUntracked() != "" || h.status.GetUntracked() != wantStatus {
		t.Fatalf("form state was not reset: selected=%q deleting=%q status=%q", h.selected.GetUntracked(), h.deleting.GetUntracked(), h.status.GetUntracked())
	}
	if screen.Exists("id:balance-account-editing") || screen.Exists("id:balance-account-cancel") {
		t.Fatal("new account form still presents an editing identity or cancel action")
	}
}

func TestBalanceAccountsCancelOrNewDoesNotOverwriteEditedAccount(t *testing.T) {
	for _, action := range []string{"cancel", "new"} {
		t.Run(action, func(t *testing.T) {
			screen, a, original := balanceAccountsTestScreen(t)
			screen.Press("id:balance-account-edit-" + original.ID)
			fillBalanceAccountForm(screen, balanceAccount{Name: "Discarded draft", URL: "https://balance.example/draft", Key: "draft-key", Path: "draft.credit", Currency: "EUR"})
			screen.Press("id:balance-account-delete-" + original.ID)
			if a.balanceAccounts.deleting.GetUntracked() != original.ID || a.balanceAccounts.status.GetUntracked() == "" {
				t.Fatal("delete confirmation fixture did not populate transient state")
			}
			screen.Press("id:balance-account-" + action)
			assertBalanceAccountFormReset(t, screen, a.balanceAccounts, "")
			second := balanceAccount{Name: "Account B", URL: "https://balance.example/b", Key: "secret-B", Path: "credit", Currency: "EUR"}
			fillBalanceAccountForm(screen, second)
			screen.Press("id:balance-account-save")
			screen.WaitFor("text:"+apptext.T("已保存余额账户。"), 5*time.Second)
			assertBalanceAccountFormReset(t, screen, a.balanceAccounts, apptext.T("已保存余额账户。"))
			accounts := readBalanceAccounts(a.st.dir)
			if len(accounts) != 2 || accounts[0] != original {
				t.Fatal("creating account B after leaving edit mode did not preserve account A")
			}
			if accounts[1].ID == "" || accounts[1].ID == original.ID {
				t.Fatal("new account reused the edited account ID")
			}
			second.ID = accounts[1].ID
			if accounts[1] != second || !slices.Equal(a.balanceAccounts.list.GetUntracked(), accounts) {
				t.Fatal("new account data did not match the form and persisted accounts")
			}
		})
	}
}

func TestBalanceAccountsReopenIdentifiesEditedAccountAndKeepsDraft(t *testing.T) {
	screen, a, original := balanceAccountsTestScreen(t)
	screen.Press("id:balance-account-edit-" + original.ID)
	draft := balanceAccount{Name: "Unsaved name", URL: "https://balance.example/draft", Key: "draft-key", Path: "draft.credit", Currency: "EUR"}
	fillBalanceAccountForm(screen, draft)
	wantIdentity := apptext.T("正在编辑账户：%s", original.Name)
	if got := screen.Find("id:balance-account-editing").Text; got != wantIdentity || strings.Contains(got, original.Key) || strings.Contains(got, draft.Key) {
		t.Fatalf("editing identity should use the saved account name: got %q, want %q", got, wantIdentity)
	}
	if !screen.Find("id:balance-account-key").Input.Masked {
		t.Fatal("editing exposed an unmasked credential field")
	}
	screen.Press("id:balance-accounts-open")
	if screen.Exists("id:balance-account-name") {
		t.Fatal("collapsed account form is still visible")
	}
	screen.Press("id:balance-accounts-open")
	if got := screen.Find("id:balance-account-editing").Text; got != wantIdentity || a.balanceAccounts.selected.GetUntracked() != original.ID {
		t.Fatalf("reopened form lost its editing identity: %q", got)
	}
	assertBalanceAccountForm(t, screen, draft)
	if got := readBalanceAccounts(a.st.dir); !slices.Equal(got, []balanceAccount{original}) {
		t.Fatal("collapsing the form saved the draft")
	}
}

func TestBalanceAccountsFailedSaveKeepsEditingDraft(t *testing.T) {
	for _, failure := range []string{"validation", "conflict"} {
		t.Run(failure, func(t *testing.T) {
			screen, a, original := balanceAccountsTestScreen(t)
			screen.Press("id:balance-account-edit-" + original.ID)
			draft := balanceAccount{Name: "Unsaved name", URL: "https://balance.example/draft", Key: "draft-key", Path: "draft.credit", Currency: "EUR"}
			persisted := original
			if failure == "validation" {
				draft.URL = "http://external.example/balance"
			} else {
				persisted.Name = "Externally updated A"
				if err := saveBalanceAccounts(a.st.dir, []balanceAccount{persisted}); err != nil {
					t.Fatal(err)
				}
			}
			fillBalanceAccountForm(screen, draft)
			screen.Press("id:balance-account-save")
			screen.WaitUntil(5*time.Second, func() bool {
				return !a.balanceAccounts.busy.GetUntracked() && a.balanceAccounts.status.GetUntracked() != ""
			})
			if a.balanceAccounts.selected.GetUntracked() != original.ID || !slices.Equal(a.balanceAccounts.list.GetUntracked(), []balanceAccount{original}) {
				t.Fatal("failed save discarded the selected account or original list")
			}
			assertBalanceAccountForm(t, screen, draft)
			if got := screen.Find("id:balance-account-editing").Text; got != apptext.T("正在编辑账户：%s", original.Name) {
				t.Fatalf("failed save lost the original editing identity: %q", got)
			}
			if got := readBalanceAccounts(a.st.dir); !slices.Equal(got, []balanceAccount{persisted}) {
				t.Fatal("failed save changed the persisted account")
			}
		})
	}
}

func TestBalanceAccountsBusyBlocksCancelAndNewThenSaveResetsForm(t *testing.T) {
	screen, a, original := balanceAccountsTestScreen(t)
	screen.Press("id:balance-account-edit-" + original.ID)
	draft := balanceAccount{ID: original.ID, Name: "Updated A", URL: "https://balance.example/updated", Key: "updated-key", Path: "updated.credit", Currency: "EUR"}
	fillBalanceAccountForm(screen, draft)
	screen.Press("id:balance-account-delete-" + original.ID)
	func() {
		balanceAccountsMu.Lock()
		defer balanceAccountsMu.Unlock()
		screen.Press("id:balance-account-save")
		if !a.balanceAccounts.busy.GetUntracked() {
			t.Fatal("save fixture did not enter its busy state")
		}
		for _, action := range []string{"cancel", "new"} {
			if screen.Enabled("id:balance-account-" + action) {
				t.Errorf("%s remains enabled during an account save", action)
			}
		}
		assertBalanceAccountForm(t, screen, draft)
		if a.balanceAccounts.selected.GetUntracked() != original.ID {
			t.Fatal("busy save lost the edited account ID")
		}
	}()
	screen.WaitFor("text:"+apptext.T("已保存余额账户。"), 5*time.Second)
	assertBalanceAccountFormReset(t, screen, a.balanceAccounts, apptext.T("已保存余额账户。"))
	if got := readBalanceAccounts(a.st.dir); !slices.Equal(got, []balanceAccount{draft}) {
		t.Fatal("saving an edited account did not preserve its ID and updated fields")
	}
}
