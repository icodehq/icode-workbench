package harness

import (
	"context"
	"fmt"
	"strings"
)

var windowsShellCandidates = []string{"pwsh.exe", "powershell.exe", "cmd.exe"}

func (d *Detector) detectShell(ctx context.Context, def Definition) (Detection, error) {
	shell, failure, ok := d.resolveShell(def)
	if !ok {
		return failure, nil
	}

	launchArgv := []string{shell}
	if d.goos == "darwin" {
		launchArgv = append(launchArgv, "-l")
	}
	if d.goos == "windows" {
		// Windows shells have no safe non-interactive version flag:
		// cmd.exe rejects --version, and PowerShell would sit interactive until
		// the probe timeout. Resolution is the evidence.
		return Detection{ID: def.ID, Status: Available, Argv: launchArgv}, nil
	}

	// POSIX: verify the shell can execute a command. --version is not portable
	// (sh/dash reject it), so use a trivial -c command and report no version.
	evidence := d.runProbe(ctx, []string{shell, "-c", "exit 0"})
	return classifyProbe(def, evidence, launchArgv, false, ctx.Err())
}

func (d *Detector) resolveShell(def Definition) (string, Detection, bool) {
	if d.goos == "windows" {
		return d.resolveWindowsShell(def)
	}
	return d.resolveUnixShell(def)
}

func (d *Detector) resolveWindowsShell(def Definition) (string, Detection, bool) {
	failure := func(detail string) (string, Detection, bool) {
		return "", Detection{
			ID:     def.ID,
			Status: DetectionFailed,
			Reason: ReasonSpawnError,
			Detail: detail,
		}, false
	}

	if value, ok := d.lookupEnv("SHELL"); ok {
		value = strings.TrimSpace(value)
		if value != "" {
			if resolved, err := d.resolve(value, d.dir, d.env); err == nil {
				return resolved, Detection{}, true
			}
			return failure(fmt.Sprintf(
				"SHELL is set to %q, but no executable exists at that path. Correct or unset SHELL, or set it to a shell such as pwsh.exe from `where pwsh`.",
				value,
			))
		}
	}

	for _, candidate := range windowsShellCandidates {
		if resolved, err := d.resolve(candidate, d.dir, d.env); err == nil {
			return resolved, Detection{}, true
		}
	}

	comspec, comspecSet := d.lookupEnv("COMSPEC")
	comspec = strings.TrimSpace(comspec)
	if comspecSet && comspec != "" {
		if resolved, err := d.resolve(comspec, d.dir, d.env); err == nil {
			return resolved, Detection{}, true
		}
	}

	detail := "No Windows shell was found. Tried " + strings.Join(windowsShellCandidates, ", ")
	if comspecSet && comspec != "" {
		detail += " and COMSPEC (" + comspec + ")"
	}
	detail += ". Install PowerShell 7 (pwsh.exe) or confirm that cmd.exe is on PATH."
	return failure(detail)
}

func (d *Detector) resolveUnixShell(def Definition) (string, Detection, bool) {
	if value, ok := d.lookupEnv("SHELL"); ok {
		value = strings.TrimSpace(value)
		if value != "" {
			if resolved, err := d.resolve(value, d.dir, d.env); err == nil {
				return resolved, Detection{}, true
			}
			if strings.Contains(value, "/") {
				// An explicit path is probed so Start can report ENOENT/EACCES
				// as evidence instead of guessing here.
				return value, Detection{}, true
			}
			return "", Detection{
				ID:     def.ID,
				Status: Unavailable,
				Reason: ReasonNotFound,
				Detail: fmt.Sprintf("Shell %q not found on PATH", value),
			}, false
		}
	}

	fallback := "/bin/bash"
	if d.goos == "darwin" {
		fallback = "/bin/zsh"
	}
	return fallback, Detection{}, true
}

func (d *Detector) lookupEnv(key string) (string, bool) {
	for _, entry := range d.env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if d.goos == "windows" {
			if strings.EqualFold(name, key) {
				return value, true
			}
			continue
		}
		if name == key {
			return value, true
		}
	}
	return "", false
}
