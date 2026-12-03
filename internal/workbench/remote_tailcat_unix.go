//go:build !windows && !js && !android && !ios

package workbench

func tailcatPlatformCandidates() []string {
	return nil
}
