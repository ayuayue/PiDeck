//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"example.com/pideck/internal/viewkit"
)

type tailscaleState uint8

const (
	tailscaleUnchecked tailscaleState = iota
	tailscaleMissing
	tailscaleUnavailable
	tailscaleStopped
	tailscaleNeedsLogin
	tailscaleNeedsApproval
	tailscaleStarting
	tailscaleNoAddress
	tailscaleConnected
)

type tailscaleStatus struct {
	State   tailscaleState
	Address string
	Error   string
}

func probeTailscale(ctx context.Context) tailscaleStatus {
	candidates := []string{
		"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
		"/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale", "/usr/bin/tailscale",
	}
	switch runtime.GOOS {
	case "windows":
		for _, base := range []string{os.Getenv("ProgramW6432"), os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)")} {
			if base != "" {
				candidates = append(candidates, filepath.Join(base, "Tailscale", "tailscale.exe"),
					filepath.Join(base, "Tailscale IPN", "tailscale.exe"))
			}
		}
	case "darwin":
		if home, err := os.UserHomeDir(); err == nil {
			candidates = append(candidates, filepath.Join(home, "Applications", "Tailscale.app", "Contents", "MacOS", "Tailscale"))
		}
	}
	path := findTool("tailscale", candidates)
	if path == "" {
		return tailscaleStatus{State: tailscaleMissing}
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "status", "--json", "--peers=false")
	hideWindow(cmd)
	if runtime.GOOS == "darwin" {
		cmd.Env = append(os.Environ(), "TAILSCALE_BE_CLI=1")
	}
	out, err := cmd.Output()
	return parseTailscaleStatus(out, err)
}

func parseTailscaleStatus(out []byte, commandErr error) tailscaleStatus {
	// Some CLI versions exit nonzero when the client is disconnected.
	var status struct {
		BackendState string
		TailscaleIPs []string
		Self         struct {
			TailscaleIPs []string
		}
	}
	if json.Unmarshal(out, &status) != nil {
		result := tailscaleStatus{State: tailscaleUnavailable}
		if commandErr != nil {
			result.Error = viewkit.FirstLine(commandErr.Error(), 160)
			var exitErr *exec.ExitError
			if errors.As(commandErr, &exitErr) && len(exitErr.Stderr) > 0 {
				result.Error = viewkit.FirstLine(string(exitErr.Stderr), 160)
			}
		}
		return result
	}
	switch status.BackendState {
	case "Stopped":
		return tailscaleStatus{State: tailscaleStopped}
	case "NeedsLogin":
		return tailscaleStatus{State: tailscaleNeedsLogin}
	case "NeedsMachineAuth":
		return tailscaleStatus{State: tailscaleNeedsApproval}
	case "Starting":
		return tailscaleStatus{State: tailscaleStarting}
	case "Running":
		var ipv6 netip.Addr
		for _, addresses := range [][]string{status.Self.TailscaleIPs, status.TailscaleIPs} {
			for _, address := range addresses {
				ip, err := netip.ParseAddr(address)
				if err != nil || !ip.IsGlobalUnicast() || ip.Zone() != "" {
					continue
				}
				if ip.Unmap().Is4() {
					return tailscaleStatus{State: tailscaleConnected, Address: ip.Unmap().String()}
				}
				if !ipv6.IsValid() {
					ipv6 = ip
				}
			}
		}
		if ipv6.IsValid() {
			return tailscaleStatus{State: tailscaleConnected, Address: ipv6.String()}
		}
		return tailscaleStatus{State: tailscaleNoAddress}
	default:
		return tailscaleStatus{State: tailscaleUnavailable}
	}
}
