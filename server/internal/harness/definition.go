package harness

import (
	"errors"
	"fmt"
	"strings"
)

// Definition describes one launchable harness.
//
// ID, Label, Group, Executable, Aliases, Requires, LaunchArgs and SearchAliases
// are launch metadata. ResumeArgs and FallbackArgs describe how the harness's
// own CLI resumes a conversation. Capabilities describe what iCode can observe;
// they do not affect launchability.
type Definition struct {
	ID    string
	Label string
	Group string // primary, secondary, or terminal

	// Executable is the canonical command name. UserShell selects the user's
	// configured shell instead; exactly one of the two must be set. Shell
	// definitions ignore Aliases, Requires, LaunchArgs, and resume recipes.
	Executable string
	UserShell  bool

	// Aliases are extra executable names tried after Executable.
	Aliases []string
	// Requires are commands that must also resolve before the entry is usable.
	Requires []string
	// LaunchArgs are appended after the executable, before provider and resume
	// arguments.
	LaunchArgs []string
	// SearchAliases are picker-only search terms.
	SearchAliases []string

	// ResumeArgs may contain the literal "$TOKEN" placeholder. FallbackArgs are
	// used when no resume token was captured.
	ResumeArgs   []string
	FallbackArgs []string

	Capabilities Capabilities
}

// Capabilities records what iCode can observe for a harness. A catalog entry
// existing is not evidence that any of this is available.
type Capabilities struct {
	// Hook is true when iCode installs and consumes provider hook events.
	Hook bool
	// Program is true when OSC 7501 program status is consumed.
	Program bool
	// Title is true when OSC 0/2 terminal titles are consumed as a correction
	// channel.
	Title bool
	// Plugin is true when a managed harness plugin reports full status snapshots.
	Plugin bool
	// ResumeMode is "token" when the catalog has a resume recipe, otherwise
	// "none".
	ResumeMode string
	// TerminalTaskCompletion is true when a terminal-derived turn end may
	// complete an unattended task.
	TerminalTaskCompletion bool
}

// Status is the outcome of a detection check.
type Status string

const (
	// Available means the command resolved and its probe succeeded.
	Available Status = "available"
	// Unavailable means there is evidence the command cannot run here.
	Unavailable Status = "unavailable"
	// DetectionFailed means the check was ambiguous or transient and may be
	// retried.
	DetectionFailed Status = "detection_failed"
)

// Reason is a stable machine-readable detail for a non-available Detection.
const (
	ReasonNotFound                 = "not_found"
	ReasonPermissionDenied         = "permission_denied"
	ReasonIncompatibleInstallation = "incompatible_installation"
	ReasonTimeout                  = "timeout"
	ReasonTerminatedBySignal       = "terminated_by_signal"
	ReasonSpawnError               = "spawn_error"
	ReasonNonzeroExit              = "nonzero_exit"
)

// Incompatibility kinds reported when Reason is ReasonIncompatibleInstallation.
const (
	IncompatibilityMissingPlatformBinary = "missing_platform_binary"
	IncompatibilityWrongPlatformPackage  = "wrong_platform_package"
	IncompatibilityUnsupportedPlatform   = "unsupported_platform"
	IncompatibilityRuntime               = "incompatible_runtime"
)

// Detection is one harness's observed state on the host.
type Detection struct {
	ID     string
	Status Status

	// Reason is empty when Status is Available. It is stable for clients.
	Reason string
	// Detail is human-readable and not machine-stable.
	Detail string
	// Version is the first semver reported by the probe. It is empty when
	// absent and always empty for the user shell.
	Version string
	// Incompatibility is set only when Reason is
	// ReasonIncompatibleInstallation.
	Incompatibility string

	// Argv is nil unless Status is Available. Argv[0] is the resolved
	// executable path and LaunchArgs are already included. The session service
	// appends provider and resume arguments; it must not re-append LaunchArgs.
	Argv []string
}

func validateDefinition(def Definition) error {
	if def.ID == "" {
		return errors.New("harness: definition has no ID")
	}
	if def.UserShell == (def.Executable != "") {
		return fmt.Errorf("harness: definition %q must set exactly one of Executable or UserShell", def.ID)
	}
	for _, value := range definitionStrings(def) {
		if strings.IndexByte(value, 0) >= 0 {
			return fmt.Errorf("harness: definition %q contains NUL", def.ID)
		}
	}
	return nil
}

func definitionStrings(def Definition) []string {
	values := make([]string, 0, 4+len(def.Aliases)+len(def.Requires)+len(def.LaunchArgs)+len(def.SearchAliases)+len(def.ResumeArgs)+len(def.FallbackArgs))
	values = append(values, def.ID, def.Label, def.Group, def.Executable)
	values = append(values, def.Aliases...)
	values = append(values, def.Requires...)
	values = append(values, def.LaunchArgs...)
	values = append(values, def.SearchAliases...)
	values = append(values, def.ResumeArgs...)
	values = append(values, def.FallbackArgs...)
	return values
}
