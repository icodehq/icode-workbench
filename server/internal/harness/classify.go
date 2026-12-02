package harness

import (
	"errors"
	"fmt"
	"io/fs"
	"regexp"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

var versionPattern = regexp.MustCompile(`(?:^|[^\w.])v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)`)

type incompatibilitySignature struct {
	kind    string
	pattern *regexp.Regexp
}

// These are generic installation diagnostics, not harness-specific facts. The
// order is meaningful: the first match names the incompatibility.
var incompatibilitySignatures = []incompatibilitySignature{
	{
		kind:    IncompatibilityMissingPlatformBinary,
		pattern: regexp.MustCompile(`(?is)missing optional dependency.{0,160}(linux|darwin|win32)|cannot find module.{0,160}(linux|darwin|win32)-(x64|arm64)`),
	},
	{
		kind:    IncompatibilityWrongPlatformPackage,
		pattern: regexp.MustCompile(`(?is)failed to install the right version.{0,160}platform|package manager failed to install.{0,160}(right|correct) version`),
	},
	{
		kind:    IncompatibilityUnsupportedPlatform,
		pattern: regexp.MustCompile(`(?i)exec format error|cannot execute binary file|not supported on (this|your) platform|unsupported platform`),
	},
	{
		kind:    IncompatibilityRuntime,
		pattern: regexp.MustCompile(`(?i)node_module_version|glibc_[0-9.]+. not found|incompatible (node|runtime|abi)`),
	},
}

// extractVersion returns the first semver in stdout, then stderr.
func extractVersion(stdout, stderr string) string {
	match := versionPattern.FindStringSubmatch(stdout + "\n" + stderr)
	if len(match) < 2 {
		return ""
	}
	return match[1]
}

// detectIncompatibility checks stderr before stdout, matching the Electron
// classifier.
func detectIncompatibility(stderr, stdout string) (string, bool) {
	haystack := stderr + "\n" + stdout
	for _, signature := range incompatibilitySignatures {
		if signature.pattern.MatchString(haystack) {
			return signature.kind, true
		}
	}
	return "", false
}

func probeSubject(def Definition, probe string) string {
	if def.UserShell {
		return probe
	}
	return def.Label + " " + probe
}

// classifyProbe converts probe evidence into a Detection. The error is non-nil
// only for caller cancellation/deadline; every probe outcome is a value.
func classifyProbe(def Definition, evidence probeEvidence, launchArgv []string, parseVersion bool, ctxErr error) (Detection, error) {
	if ctxErr != nil {
		return Detection{}, ctxErr
	}

	det := Detection{ID: def.ID}
	probe := "version probe"
	if def.UserShell {
		probe = "shell health check"
	}
	subject := probeSubject(def, probe)

	if evidence.err != nil {
		switch {
		case errors.Is(evidence.err, execx.ErrTimeout):
			det.Status = DetectionFailed
			det.Reason = ReasonTimeout
			det.Detail = fmt.Sprintf("%s timed out", subject)
		case errors.Is(evidence.err, execx.ErrCanceled):
			det.Status = DetectionFailed
			det.Reason = ReasonSpawnError
			det.Detail = fmt.Sprintf("%s was canceled", subject)
		case errors.Is(evidence.err, execx.ErrStart) && errors.Is(evidence.err, fs.ErrNotExist):
			det.Status = Unavailable
			det.Reason = ReasonNotFound
			if def.UserShell {
				det.Detail = "Shell executable not found"
			} else {
				det.Detail = "Executable not found on PATH"
			}
		case errors.Is(evidence.err, execx.ErrStart) && errors.Is(evidence.err, fs.ErrPermission):
			det.Status = Unavailable
			det.Reason = ReasonPermissionDenied
			det.Detail = "Executable is not runnable with the current permissions"
		case errors.Is(evidence.err, execx.ErrStart):
			det.Status = DetectionFailed
			det.Reason = ReasonSpawnError
			det.Detail = fmt.Sprintf("Could not start the %s: %v", probe, evidence.err)
		default:
			det.Status = DetectionFailed
			det.Reason = ReasonSpawnError
			det.Detail = fmt.Sprintf("Could not run the %s: %v", probe, evidence.err)
		}
		return det, nil
	}

	if evidence.signal != nil {
		det.Status = DetectionFailed
		det.Reason = ReasonTerminatedBySignal
		det.Detail = fmt.Sprintf("%s terminated by %s", subject, evidence.signal)
		return det, nil
	}

	if evidence.exitCode == 0 {
		det.Status = Available
		det.Argv = append([]string(nil), launchArgv...)
		if parseVersion {
			det.Version = extractVersion(evidence.stdout, evidence.stderr)
		}
		return det, nil
	}

	if kind, ok := detectIncompatibility(evidence.stderr, evidence.stdout); ok {
		det.Status = Unavailable
		det.Reason = ReasonIncompatibleInstallation
		det.Incompatibility = kind
		det.Detail = "Installed command cannot run in this environment"
		return det, nil
	}

	det.Status = DetectionFailed
	det.Reason = ReasonNonzeroExit
	det.Detail = fmt.Sprintf("%s exited with code %d", subject, evidence.exitCode)
	return det, nil
}
