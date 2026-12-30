package runtime

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf16"
)

// AutostartArtifact describes the login-start item installed for a user.
type AutostartArtifact struct {
	Kind    string   `json:"kind"` // launchd|systemd|xdg|schtasks
	Path    string   `json:"path,omitempty"`
	Label   string   `json:"label"`
	Command []string `json:"command,omitempty"`
}

const (
	autostartLabel = "dev.icode.runtime"
)

func ReadLoginStartSetting(paths Paths) LoginStartSetting {
	var setting LoginStartSetting
	if err := ReadJSON(paths.SettingsFile(), &setting); err != nil {
		return LoginStartSetting{LoginStart: false}
	}
	return setting
}

func WriteLoginStartSetting(paths Paths, enabled bool) error {
	return WriteJSONAtomic(paths.SettingsFile(), LoginStartSetting{LoginStart: enabled, UpdatedAt: NowUTC()})
}

func launcherCommand(launcher, profile, runtimeRoot string, atLogin bool) []string {
	cmd := []string{launcher}
	if atLogin {
		cmd = append(cmd, "--at-login")
	}
	cmd = append(cmd, "--profile-dir", profile, "--runtime-root", runtimeRoot)
	return cmd
}

func xmlEscape(value string) string {
	var buf bytes.Buffer
	_ = xml.EscapeText(&buf, []byte(value))
	return buf.String()
}

// InstallLoginStart installs the per-user login item only when the user
// explicitly enables the setting. Default installations never call this.
func InstallLoginStart(paths Paths, launcher string) (AutostartArtifact, error) {
	if strings.TrimSpace(launcher) == "" {
		launcher = paths.LauncherPath()
	}
	cmd := launcherCommand(launcher, paths.ProfileDir, paths.RuntimeRoot, true)
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		dir := filepath.Join(home, "Library", "LaunchAgents")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return AutostartArtifact{}, err
		}
		path := filepath.Join(dir, autostartLabel+".plist")
		var args strings.Builder
		for _, arg := range cmd {
			args.WriteString("<string>" + xmlEscape(arg) + "</string>\n\t\t")
		}
		plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>%s</string>
	<key>ProgramArguments</key>
	<array>
		%s
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ProcessType</key>
	<string>Background</string>
</dict>
</plist>
`, autostartLabel, args.String())
		if err := WriteFileAtomic(path, []byte(plist), 0o600); err != nil {
			return AutostartArtifact{}, err
		}
		_ = exec.Command("launchctl", "bootstrap", fmt.Sprintf("gui/%d", os.Getuid()), path).Run()
		return AutostartArtifact{Kind: "launchd", Path: path, Label: autostartLabel, Command: cmd}, nil
	case "windows":
		taskName := autostartLabel
		principalUser, triggerUser := windowsTaskUsers()
		xmlPath, err := writeWindowsLoginTaskXML(cmd, principalUser, triggerUser)
		if err != nil {
			return AutostartArtifact{}, fmt.Errorf("runtime: create login task xml: %w", err)
		}
		defer os.Remove(xmlPath)
		create := exec.Command("schtasks.exe", "/Create", "/TN", taskName, "/XML", xmlPath, "/F")
		if out, err := create.CombinedOutput(); err != nil {
			return AutostartArtifact{}, fmt.Errorf("runtime: create login task: %v: %s", err, strings.TrimSpace(string(out)))
		}
		return AutostartArtifact{Kind: "schtasks", Label: taskName, Command: cmd}, nil
	default:
		if systemdUserAvailable() {
			dir := filepath.Join(home, ".config", "systemd", "user")
			wants := filepath.Join(dir, "default.target.wants")
			if err := os.MkdirAll(wants, 0o755); err != nil {
				return AutostartArtifact{}, err
			}
			unit := filepath.Join(dir, autostartLabel+".service")
			execStart := strings.Join(cmd, " ")
			content := fmt.Sprintf(`[Unit]
Description=iCode runtime manager

[Service]
Type=simple
ExecStart=%s
Restart=on-failure
RestartSec=2
KillMode=process

[Install]
WantedBy=default.target
`, execStart)
			if err := WriteFileAtomic(unit, []byte(content), 0o600); err != nil {
				return AutostartArtifact{}, err
			}
			link := filepath.Join(wants, autostartLabel+".service")
			_ = os.Remove(link)
			if err := os.Symlink(unit, link); err != nil {
				return AutostartArtifact{}, err
			}
			_ = exec.Command("systemctl", "--user", "daemon-reload").Run()
			return AutostartArtifact{Kind: "systemd", Path: unit, Label: autostartLabel, Command: cmd}, nil
		}
		dir := filepath.Join(home, ".config", "autostart")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return AutostartArtifact{}, err
		}
		path := filepath.Join(dir, autostartLabel+".desktop")
		content := fmt.Sprintf(`[Desktop Entry]
Type=Application
Name=iCode Runtime
Comment=Start the iCode runtime at login
Exec=%s
X-GNOME-Autostart-enabled=true
`, strings.Join(cmd, " "))
		if err := WriteFileAtomic(path, []byte(content), 0o600); err != nil {
			return AutostartArtifact{}, err
		}
		return AutostartArtifact{Kind: "xdg", Path: path, Label: autostartLabel, Command: cmd}, nil
	}
}

func quoteWindowsArgs(args []string) []string {
	out := make([]string, 0, len(args))
	for _, arg := range args {
		if strings.ContainsAny(arg, " \t\"") {
			out = append(out, `"`+strings.ReplaceAll(arg, `"`, `\"`)+`"`)
		} else {
			out = append(out, arg)
		}
	}
	return out
}

// windowsTaskUsers returns the current user's SID for the task principal and
// DOMAIN\user form for the logon trigger. Task Scheduler XML avoids the
// 261-character /TR command-line limit that schtasks /Create /TR enforces.
func windowsTaskUsers() (principal, trigger string) {
	if u, err := user.Current(); err == nil {
		principal = strings.TrimSpace(u.Uid)
		trigger = strings.TrimSpace(u.Username)
		if trigger == "" {
			trigger = strings.TrimSpace(u.Name)
		}
	}
	if trigger == "" {
		name := strings.TrimSpace(os.Getenv("USERNAME"))
		domain := strings.TrimSpace(os.Getenv("USERDOMAIN"))
		if name != "" {
			if domain != "" {
				trigger = domain + `\` + name
			} else {
				trigger = name
			}
		}
	}
	if principal == "" {
		principal = trigger
	}
	if trigger == "" {
		trigger = principal
	}
	return principal, trigger
}

func windowsLoginTaskXML(cmd []string, principalUser, triggerUser string) string {
	command := ""
	arguments := ""
	if len(cmd) > 0 {
		command = cmd[0]
		arguments = strings.Join(quoteWindowsArgs(cmd[1:]), " ")
	}
	principalID := ""
	if principalUser != "" {
		principalID = "\n      <UserId>" + xmlEscape(principalUser) + "</UserId>"
	}
	triggerID := ""
	if triggerUser != "" {
		triggerID = "\n      <UserId>" + xmlEscape(triggerUser) + "</UserId>"
	}
	argumentsXML := ""
	if arguments != "" {
		argumentsXML = "\n      <Arguments>" + xmlEscape(arguments) + "</Arguments>"
	}
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>iCode runtime manager</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>%s
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">%s
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>%s</Command>%s
    </Exec>
  </Actions>
</Task>
`, triggerID, principalID, xmlEscape(command), argumentsXML)
}

func encodeWindowsTaskXML(raw string) []byte {
	units := utf16.Encode([]rune(raw))
	out := make([]byte, 2+2*len(units))
	out[0], out[1] = 0xFF, 0xFE
	for i, unit := range units {
		out[2+2*i] = byte(unit)
		out[3+2*i] = byte(unit >> 8)
	}
	return out
}

func writeWindowsLoginTaskXML(cmd []string, principalUser, triggerUser string) (string, error) {
	file, err := os.CreateTemp("", "icode-login-task-*.xml")
	if err != nil {
		return "", err
	}
	path := file.Name()
	raw := windowsLoginTaskXML(cmd, principalUser, triggerUser)
	if _, err := file.Write(encodeWindowsTaskXML(raw)); err != nil {
		_ = file.Close()
		_ = os.Remove(path)
		return "", err
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(path)
		return "", err
	}
	return path, nil
}

func RemoveLoginStart(paths Paths) error {
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		path := filepath.Join(home, "Library", "LaunchAgents", autostartLabel+".plist")
		_ = exec.Command("launchctl", "bootout", fmt.Sprintf("gui/%d", os.Getuid()), path).Run()
		_ = os.Remove(path)
	case "windows":
		_ = exec.Command("schtasks.exe", "/Delete", "/TN", autostartLabel, "/F").Run()
	default:
		unitDir := filepath.Join(home, ".config", "systemd", "user")
		_ = os.Remove(filepath.Join(unitDir, "default.target.wants", autostartLabel+".service"))
		_ = os.Remove(filepath.Join(unitDir, autostartLabel+".service"))
		_ = os.Remove(filepath.Join(home, ".config", "autostart", autostartLabel+".desktop"))
		_ = exec.Command("systemctl", "--user", "daemon-reload").Run()
	}
	_ = WriteLoginStartSetting(paths, false)
	return nil
}

// LoginStartArtifact inspects the current login-start artifact without
// creating anything.
func LoginStartArtifact(paths Paths, launcher string) AutostartArtifact {
	home, _ := os.UserHomeDir()
	if strings.TrimSpace(launcher) == "" {
		launcher = paths.LauncherPath()
	}
	cmd := launcherCommand(launcher, paths.ProfileDir, paths.RuntimeRoot, true)
	switch runtime.GOOS {
	case "darwin":
		return AutostartArtifact{Kind: "launchd", Path: filepath.Join(home, "Library", "LaunchAgents", autostartLabel+".plist"), Label: autostartLabel, Command: cmd}
	case "windows":
		return AutostartArtifact{Kind: "schtasks", Label: autostartLabel, Command: cmd}
	default:
		if systemdUserAvailable() {
			return AutostartArtifact{Kind: "systemd", Path: filepath.Join(home, ".config", "systemd", "user", autostartLabel+".service"), Label: autostartLabel, Command: cmd}
		}
		return AutostartArtifact{Kind: "xdg", Path: filepath.Join(home, ".config", "autostart", autostartLabel+".desktop"), Label: autostartLabel, Command: cmd}
	}
}

func LoginStartInstalled(paths Paths, launcher string) bool {
	artifact := LoginStartArtifact(paths, launcher)
	if artifact.Kind == "schtasks" {
		out, err := exec.Command("schtasks.exe", "/Query", "/TN", autostartLabel).CombinedOutput()
		return err == nil && len(out) > 0
	}
	_, err := os.Stat(artifact.Path)
	return err == nil && ReadLoginStartSetting(paths).LoginStart
}

func systemdUserAvailable() bool {
	if runtime.GOOS != "linux" {
		return false
	}
	if _, err := exec.LookPath("systemctl"); err != nil {
		return false
	}
	// A running systemd user manager is the reliable signal; CI/containers
	// fall back to XDG autostart.
	if _, err := os.Stat("/run/systemd/system"); err == nil {
		return true
	}
	return os.Getenv("ICODE_FORCE_SYSTEMD_AUTOSTART") == "1"
}

// SetLoginStart is the manager entry point for the Settings toggle. Disabling
// removes the login item without stopping a running manager or its sessions.
func SetLoginStart(paths Paths, enabled bool, launcher string) (AutostartArtifact, error) {
	if !enabled {
		if err := RemoveLoginStart(paths); err != nil {
			return AutostartArtifact{}, err
		}
		return LoginStartArtifact(paths, launcher), nil
	}
	if err := WriteLoginStartSetting(paths, true); err != nil {
		return AutostartArtifact{}, err
	}
	return InstallLoginStart(paths, launcher)
}

var errUnsupported = errors.New("runtime: autostart unsupported")
