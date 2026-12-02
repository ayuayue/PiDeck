//go:build !js && !android && !ios

package workbench

import "example.com/pideck/extensions"

type startupExtensionPaths struct {
	localTools string
	ask        string
	retry      string
	bundled    []string
	skill      string
}

func prepareStartupExtensions(dir string) startupExtensionPaths {
	return startupExtensionPaths{
		localTools: installLocalToolsExtension(dir),
		ask:        installAskExtension(dir),
		retry:      installBundledExtension(dir, "pi-deck-retry-no-body.ts", extensions.RetryNoBody),
		bundled:    installBundledExtensions(dir),
		skill:      installBundledSkills(),
	}
}
