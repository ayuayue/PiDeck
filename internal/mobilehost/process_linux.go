//go:build linux && !android

package mobilehost

import (
	"os/exec"
	"syscall"
)

// Each pi owns a process group so stopping the runtime also stops its shell tools.
func configureProcess(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid:true, Pdeathsig:syscall.SIGKILL}
}

func killProcessGroup(cmd *exec.Cmd) error {
	return syscall.Kill(-cmd.Process.Pid,syscall.SIGKILL)
}
