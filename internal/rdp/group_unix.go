//go:build unix

package rdp

import (
	"os/exec"
	"syscall"
)

// ownGroup keeps Ctrl-C in a terminal from ending the sessions before the
// server has closed them.
func ownGroup(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} }
