//go:build !windows && !js && !android && !ios

package workbench

import (
	"os"
	"os/exec"
)

func toolEnvironment() []string {
	return os.Environ()
}

func toolLookPath(command string, _ []string) (string, error) {
	return exec.LookPath(command)
}
