// Package locales registers PiDeck's languages and translations of NSGo controls.
package locales

//go:generate go tool nsgo i18n -source fr ./fr
//go:generate go tool nsgo i18n -source ja ./ja
//go:generate go tool nsgo i18n -source ko ./ko
//go:generate go tool nsgo i18n -source ru ./ru
//go:generate go tool nsgo i18n -source zh-Hant ./zhhant

// Keep each language's generated dependency translations below the source-size limit.
import (
	_ "example.com/pideck/locales/fr"
	_ "example.com/pideck/locales/ja"
	_ "example.com/pideck/locales/ko"
	_ "example.com/pideck/locales/ru"
	_ "example.com/pideck/locales/zhhant"
)
