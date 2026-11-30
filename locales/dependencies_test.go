package locales

import (
	"strings"
	"testing"

	diagram "github.com/nsgo-dev/nsgo/base/diagram/locales"
	formula "github.com/nsgo-dev/nsgo/base/formula/locales"
	base "github.com/nsgo-dev/nsgo/base/locales"
	terminal "github.com/nsgo-dev/nsgo/base/terminal/locales"
	textview "github.com/nsgo-dev/nsgo/base/textview/locales"
	desktop "github.com/nsgo-dev/nsgo/desktop/locales"
	mobile "github.com/nsgo-dev/nsgo/mobile/locales"
	chat "github.com/nsgo-dev/nsgo/ui/chat/locales"
	updater "github.com/nsgo-dev/nsgo/updater/locales"
)

func TestDependencyTranslations(t *testing.T) {
	catalogs := []struct {
		name string
		say  func(string) string
	}{
		{"base", func(lang string) string { return base.In(lang).DiffExpandAll() }},
		{"diagram", func(lang string) string { return diagram.In(lang).Diagram() }},
		{"textview", func(lang string) string { return textview.In(lang).AlertWarning() }},
		{"formula", func(lang string) string { return formula.In(lang).Formula() }},
		{"mobile", func(lang string) string { return mobile.In(lang).ShareDone() }},
		{"chat", func(lang string) string { return chat.In(lang).Copy() }},
		{"updater", func(lang string) string { return updater.In(lang).Update() }},
		{"terminal", func(lang string) string { return terminal.In(lang).Copy() }},
		{"desktop", func(lang string) string { return desktop.In(lang).Copy() }},
	}
	for _, lang := range []string{"fr", "ja", "ko", "ru", "zh-Hant"} {
		for _, catalog := range catalogs {
			t.Run(lang+"/"+catalog.name, func(t *testing.T) {
				got := catalog.say(lang)
				if got == "" || got == catalog.say("en") {
					t.Fatalf("%s in %s is missing or falls back to English: %q", catalog.name, lang, got)
				}
			})
		}
	}
}

func TestDependencyTranslationArguments(t *testing.T) {
	for _, lang := range []string{"fr", "ja", "ko", "ru", "zh-Hant"} {
		cases := []struct {
			name string
			got  string
			want []string
		}{
			{"sort", base.In(lang).SortBy("COLUMN_MARKER"), []string{"COLUMN_MARKER"}},
			{"diff", base.In(lang).DiffUnchangedLines(3), []string{"3"}},
			{"flow", base.In(lang).FlowLabel(3, 7), []string{"3", "7"}},
			{"diagram", diagram.In(lang).Described("TITLE_MARKER", "DESCRIPTION_MARKER"), []string{"TITLE_MARKER", "DESCRIPTION_MARKER"}},
			{"fraction", formula.In(lang).Fraction("NUMERATOR_MARKER", "DENOMINATOR_MARKER"), []string{"NUMERATOR_MARKER", "DENOMINATOR_MARKER"}},
			{"matrix", formula.In(lang).Matrix(3, "ROWS_MARKER"), []string{"3", "ROWS_MARKER"}},
			{"share", mobile.In(lang).ShareSaved("APP_MARKER"), []string{"APP_MARKER"}},
			{"thinking", chat.In(lang).Thinking(7), []string{"7"}},
			{"update", updater.In(lang).UpdateAvailableMessage("APP_MARKER", "VERSION_MARKER", "CURRENT_MARKER"), []string{"APP_MARKER", "VERSION_MARKER", "CURRENT_MARKER"}},
			{"exit", terminal.In(lang).ProcessExitedWithCode(42), []string{"42"}},
			{"permission", desktop.In(lang).GuideDrag("APP_MARKER", "PERMISSION_MARKER"), []string{"APP_MARKER", "PERMISSION_MARKER"}},
		}
		for _, tc := range cases {
			t.Run(lang+"/"+tc.name, func(t *testing.T) {
				for _, arg := range tc.want {
					if !strings.Contains(tc.got, arg) {
						t.Errorf("%s in %s lost argument %q: %q", tc.name, lang, arg, tc.got)
					}
				}
			})
		}
	}
}
