//go:build !linux && !js && !android && !ios

package mobilehost

import "os/exec"

// Other hosts run the protocol tests; the shipped runtime is Linux only.
func configureProcess(cmd *exec.Cmd) {}
func killProcessGroup(cmd *exec.Cmd) error { return cmd.Process.Kill() }
