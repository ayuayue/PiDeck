//go:build !js && !android && !ios

package workbench

// Where agents run. A target is this machine, a WSL distribution, or a host
// over SSH; it decides how pi is spawned and where its sessions live. The
// rest of the app only ever asks a target to build a command, so nothing
// else needs to know how the process gets there.

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"example.com/pideck/internal/viewkit"
	"golang.org/x/text/encoding/simplifiedchinese"
)

// targetKind is where the agent runs.
type targetKind int

const (
	targetLocal targetKind = iota
	targetWSL
	targetSSH
)

// target is one place agents can run.
type target struct {
	Kind   targetKind
	Distro string // WSL distribution
	Host   string // SSH host, user@host allowed
}

// localTarget is this machine.
var localTarget = target{}

// key is the target's stable name, "" for this machine.
func (t target) key() string {
	switch t.Kind {
	case targetWSL:
		return "wsl:" + t.Distro
	case targetSSH:
		return "ssh:" + t.Host
	}
	return ""
}

// label names the target in the UI.
func (t target) label() string {
	switch t.Kind {
	case targetWSL:
		return "WSL · " + t.Distro
	case targetSSH:
		return "SSH · " + t.Host
	}
	return "本机"
}

// remote reports whether the target is somewhere else.
func (t target) remote() bool { return t.Kind != targetLocal }

// shortLabel is the badge a workspace or session shows.
func (t target) shortLabel() string {
	switch t.Kind {
	case targetWSL:
		return "WSL"
	case targetSSH:
		return "SSH"
	}
	return ""
}

// remoteDir is where pi keeps a remote target's sessions: the app's own
// folder under the target user's home, expanded by its shell.
const remoteDir = `$HOME/.pideck-v2/sessions`

// command builds the process that runs pi with args in dir, for a session
// named by id in the app's store, or for an existing session file.
func (t target) command(piPath, dir, appSessions, id, sessionFile string, args []string) (*exec.Cmd, error) {
	all := append([]string{}, args...)
	if sessionFile != "" {
		all = append(all, "--session", sessionFile)
	} else {
		if !t.remote() {
			all = append(all, "--session-dir", appSessions)
		}
		if id != "" {
			all = append(all, "--session-id", id)
		}
	}
	switch t.Kind {
	case targetLocal:
		var cmd *exec.Cmd
		if isBatch(piPath) {
			// A .cmd shim has no process image of its own; cmd.exe runs it.
			cmd = batchCommand(piPath, all)
		} else {
			cmd = exec.Command(piPath, all...)
		}
		cmd.Dir = dir
		hideWindow(cmd)
		return cmd, nil
	case targetWSL:
		if runtime.GOOS != "windows" {
			return nil, fmt.Errorf("WSL 只能在 Windows 上使用")
		}
		script := targetPiInvocation(all, sessionFile)
		cmd := exec.Command("wsl.exe", "-d", t.Distro, "--cd", dir, "--exec", "sh", "-lc", script)
		hideWindow(cmd)
		return cmd, nil
	default:
		script := "cd " + shellQuote(dir) + " && " + targetPiInvocation(all, sessionFile)
		cmd := exec.Command("ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-T", "--", t.Host, script)
		hideWindow(cmd)
		return cmd, nil
	}
}

func targetPiInvocation(args []string, sessionFile string) string {
	script := "exec " + shellJoin(append([]string{"pi"}, args...))
	if sessionFile == "" {
		script += ` --session-dir "` + remoteDir + `"`
	}
	return script
}

// openFile builds a command that opens a path in the target's file manager.
func (t target) openFile(path string) error {
	switch t.Kind {
	case targetWSL:
		cmd := exec.Command("wsl.exe", "-d", t.Distro, "--", "explorer.exe", path)
		hideWindow(cmd)
		return cmd.Start()
	case targetSSH:
		return fmt.Errorf("SSH 目标不能在远端打开文件")
	}
	return nil
}

// isBatch reports whether a path is a cmd.exe script.
func isBatch(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".cmd", ".bat":
		return true
	}
	return false
}

// batchLine is path and its arguments as cmd.exe takes them.
func batchLine(path string, args []string) string {
	parts := make([]string, 0, len(args)+1)
	for _, p := range append([]string{path}, args...) {
		parts = append(parts, `"`+strings.ReplaceAll(p, `"`, `""`)+`"`)
	}
	return strings.Join(parts, " ")
}

// consoleText is a child's output as text. cmd.exe writes its own
// messages in the console code page, which is GBK on a Chinese Windows;
// pi itself writes UTF-8, which passes through unchanged.
func consoleText(b []byte, console bool) string {
	if !console || utf8.Valid(b) {
		return string(b)
	}
	if decoded, err := simplifiedchinese.GBK.NewDecoder().Bytes(b); err == nil {
		return string(decoded)
	}
	return strings.ToValidUTF8(string(b), "�")
}

// shellQuote quotes s for a POSIX shell.
func shellQuote(s string) string {
	if s == "" {
		return "''"
	}
	if !strings.ContainsAny(s, " \t\n'\"\\$&|;<>()*?[]#~!`") {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// shellJoin quotes each word and joins them.
func shellJoin(words []string) string {
	quoted := make([]string, len(words))
	for i, w := range words {
		quoted[i] = shellQuote(w)
	}
	return strings.Join(quoted, " ")
}

// parseTarget turns a workspace's stored target key back into a target.
func parseTarget(key string) target {
	switch {
	case strings.HasPrefix(key, "wsl:"):
		return target{Kind: targetWSL, Distro: strings.TrimPrefix(key, "wsl:")}
	case strings.HasPrefix(key, "ssh:"):
		return target{Kind: targetSSH, Host: strings.TrimPrefix(key, "ssh:")}
	}
	return localTarget
}

// wslDistro is one WSL distribution, and whether pi answers inside it.
type wslDistro struct {
	Name   string
	PiPath string
	Error  string
}

// sshHost is one host from the ssh config, and whether pi answers there.
type sshHost struct {
	Name   string
	PiPath string
	Error  string
}

// envInfo is what the app knows about the machines it can run on. It is
// probed off the UI thread and read by the settings page.
type envInfo struct {
	PiPath         string
	PiVersion      string
	PiError        string
	PiManaged      bool
	SessionsDir    string // pi's own sessions, for browsing
	AppDir         string
	WSL            []wslDistro
	SSH            []sshHost
	TerminalShells []terminalShell
	Probed         bool
	Probing        bool
	TargetsProbing bool
}

// piSessionsDir is where pi keeps its sessions, without starting anything.
func piSessionsDir() string {
	if dir := os.Getenv("PI_CODING_AGENT_SESSION_DIR"); dir != "" {
		return dir
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".pi", "agent", "sessions")
}

// probeLocal finds pi here: its path, its version, where its sessions are.
func probeLocal(info envInfo) envInfo {
	return probeLocalWithExecutable(info, "")
}

func probeLocalWithExecutable(info envInfo, executable string) envInfo {
	info.SessionsDir = piSessionsDir()
	info.TerminalShells = localTerminalShells()
	return probeLocalPi(info, executable)
}

func probeLocalPi(info envInfo, executable string) envInfo {
	info.Probed, info.Probing, info.PiManaged = true, false, false
	path, version, err := "", "", error(nil)
	if executable == "" {
		if managed := managedPiPath(info.AppDir); managed != "" {
			path, version, err = probePiWithExecutable("", "", managed)
			info.PiManaged = true
		}
	}
	if !info.PiManaged || err != nil {
		otherPath, otherVersion, otherErr := probePiWithExecutable("", "", executable)
		if !info.PiManaged || otherErr == nil {
			path, version, err = otherPath, otherVersion, otherErr
			info.PiManaged = false
		}
	}
	info.PiPath, info.PiVersion, info.PiError = path, version, ""
	if err != nil {
		info.PiError = err.Error()
	}
	return info
}

// probeTargets finds pi in each WSL distribution and on each SSH host.
func probeTargets(info envInfo) envInfo {
	info.WSL = nil
	info.SSH = nil
	info.TargetsProbing = false
	if runtime.GOOS == "windows" {
		for _, d := range listWSL() {
			distro := wslDistro{Name: d}
			if p, v, err := probePi("wsl", d); err != nil {
				distro.Error = err.Error()
			} else {
				distro.PiPath = p + " · " + v
			}
			info.WSL = append(info.WSL, distro)
		}
	}
	for _, h := range sshHosts() {
		host := sshHost{Name: h}
		if p, v, err := probePi("ssh", h); err != nil {
			host.Error = viewkit.FirstLine(err.Error(), 120)
		} else {
			host.PiPath = p + " · " + v
		}
		info.SSH = append(info.SSH, host)
	}
	info.Probing = false
	info.Probed = true
	return info
}

// probeEnv finds pi here and everywhere else, as a convenience for tools
// that want the whole picture at once.
func probeEnv(appDir string) envInfo {
	info := probeLocal(envInfo{AppDir: appDir, Probing: true})
	return probeTargets(info)
}

// probePi finds pi's path and version on a target, "this machine" when
// kind is empty.
func probePi(kind, where string) (path, version string, err error) {
	return probePiWithExecutable(kind, where, "")
}

func probePiWithExecutable(kind, where, executable string) (path, version string, err error) {
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	var cmd *exec.Cmd
	localBatch := false
	script := "command -v pi && pi --version"
	switch kind {
	case "wsl":
		cmd = exec.CommandContext(ctx, "wsl.exe", "-d", where, "--exec", "sh", "-lc", script)
	case "ssh":
		cmd = exec.CommandContext(ctx, "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-T", where, script)
	default:
		p, e := resolvePiExecutable(executable)
		if e != nil {
			return executable, "", e
		}
		path = p
		if isBatch(p) {
			localBatch = true
			cmd = batchCommandContext(ctx, p, []string{"--version"})
		} else {
			cmd = exec.CommandContext(ctx, p, "--version")
		}
	}
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		msg := strings.TrimSpace(consoleText(out, localBatch))
		if ee, ok := err.(*exec.ExitError); ok {
			if s := strings.TrimSpace(consoleText(ee.Stderr, localBatch)); s != "" {
				msg = s
			}
		}
		if msg == "" {
			msg = err.Error()
		}
		return path, "", fmt.Errorf("%s", viewkit.FirstLine(msg, 200))
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	version = strings.TrimSpace(lines[len(lines)-1])
	if path == "" && len(lines) > 1 {
		path = strings.TrimSpace(lines[0])
	}
	if path == "" {
		path = "pi"
	}
	return path, version, nil
}

// resolvePi finds pi on this machine: an executable first, then a cmd
// shim.
func resolvePi() (string, error) {
	if p, err := exec.LookPath("pi.exe"); err == nil {
		return p, nil
	}
	if p, err := exec.LookPath("pi"); err == nil {
		return p, nil
	}
	// Desktop launchers may have started before the installer updated PATH.
	home, _ := os.UserHomeDir()
	var candidates []string
	if configDir := piConfigDir(); filepath.IsAbs(configDir) {
		candidates = append(candidates, filepath.Join(configDir, "bin", piLauncherName()))
	}
	if runtime.GOOS == "windows" {
		if appData := os.Getenv("APPDATA"); filepath.IsAbs(appData) {
			candidates = append(candidates, filepath.Join(appData, "npm", "pi.cmd"))
		}
	} else if home != "" {
		candidates = append(candidates, filepath.Join(home, ".local", "bin", "pi"))
	}
	for _, candidate := range candidates {
		if path, err := exec.LookPath(candidate); err == nil {
			return path, nil
		}
	}
	return "", fmt.Errorf("找不到 pi 命令：请把 pi 放进 PATH")
}

// resolvePiExecutable never falls back to PATH when the user selected a path.
func resolvePiExecutable(executable string) (string, error) {
	executable = strings.TrimSpace(executable)
	if executable == "" || executable == "pi" {
		return resolvePi()
	}
	path, err := exec.LookPath(executable)
	if err != nil {
		return "", err
	}
	return filepath.Abs(path)
}

// listWSL lists the WSL distributions this machine has.
func listWSL() []string {
	if runtime.GOOS != "windows" {
		return nil
	}
	cmd := exec.Command("wsl.exe", "-l", "-q")
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	// WSL writes UTF-16LE; the NULs are the giveaway.
	text := strings.ReplaceAll(string(out), "\x00", "")
	var names []string
	for _, line := range strings.Split(text, "\n") {
		name := strings.TrimSpace(line)
		if name == "" || strings.Contains(name, "docker-desktop") {
			continue
		}
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// sshHosts lists the hosts in the user's ssh config that look usable.
func sshHosts() []string {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	f, err := os.Open(filepath.Join(home, ".ssh", "config"))
	if err != nil {
		return nil
	}
	defer f.Close()
	var hosts []string
	seen := map[string]bool{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(strings.ToLower(line), "host ") {
			continue
		}
		for _, h := range strings.Fields(line)[1:] {
			if strings.ContainsAny(h, "*?!") || seen[h] {
				continue
			}
			seen[h] = true
			hosts = append(hosts, h)
		}
	}
	sort.Strings(hosts)
	return hosts
}
