//go:build !unix

package rdp

import "os/exec"

func ownGroup(*exec.Cmd) {}
