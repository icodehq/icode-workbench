package harness

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

const defaultProbeTimeout = 10 * time.Second

// Detector resolves harness executables and probes them on the host where it
// was constructed. It is immutable and safe for concurrent use. The zero value
// is not usable; construct it with NewDetector.
type Detector struct {
	env     []string
	dir     string
	goos    string
	resolve func(name, dir string, env []string) (string, error)
	runner  execx.StreamRunner
	timeout time.Duration
}

// NewDetector snapshots the process environment and working directory and
// returns a detector for the current host.
func NewDetector() *Detector {
	env := cloneStrings(os.Environ())
	if env == nil {
		env = []string{}
	}
	dir, err := os.Getwd()
	if err != nil || !filepath.IsAbs(dir) {
		dir = os.TempDir()
	}
	runner, err := execx.NewLocal(execx.Options{BaseEnv: env})
	if err != nil {
		// Zero-value options are valid; a failure here is a programming error.
		panic("harness: NewLocal: " + err.Error())
	}
	return newDetector(env, dir, runtime.GOOS, execx.ResolveExecutable, runner, defaultProbeTimeout)
}

// newDetector is the test seam. It must not consult the process environment or
// runtime.GOOS.
func newDetector(env []string, dir, goos string, resolve func(name, dir string, env []string) (string, error), runner execx.StreamRunner, timeout time.Duration) *Detector {
	envCopy := cloneStrings(env)
	if envCopy == nil {
		envCopy = []string{}
	}
	return &Detector{
		env:     envCopy,
		dir:     dir,
		goos:    goos,
		resolve: resolve,
		runner:  runner,
		timeout: timeout,
	}
}

// Environ returns a copy of the environment snapshot used for resolution and
// probes. Launch the detected command with the same base environment.
func (d *Detector) Environ() []string {
	return append([]string{}, d.env...)
}

// Detect checks one definition on this host.
//
// The error is non-nil only when the check itself cannot run: an invalid
// definition, a nil context, or caller cancellation. Probe outcomes are
// reported in Detection.
func (d *Detector) Detect(ctx context.Context, def Definition) (Detection, error) {
	if ctx == nil {
		return Detection{}, errors.New("harness: nil context")
	}
	if err := validateDefinition(def); err != nil {
		return Detection{}, err
	}
	if def.UserShell {
		return d.detectShell(ctx, def)
	}
	return d.detectExecutable(ctx, def)
}

func (d *Detector) detectExecutable(ctx context.Context, def Definition) (Detection, error) {
	resolved, err := d.resolveFirst(def)
	if err != nil {
		return Detection{
			ID:     def.ID,
			Status: Unavailable,
			Reason: ReasonNotFound,
			Detail: fmt.Sprintf("%s not found on PATH", def.Label),
		}, nil
	}
	for _, name := range def.Requires {
		if _, err := d.resolve(name, d.dir, d.env); err != nil {
			return Detection{
				ID:     def.ID,
				Status: Unavailable,
				Reason: ReasonNotFound,
				Detail: fmt.Sprintf("%s requires %q on PATH", def.Label, name),
			}, nil
		}
	}

	launchArgv := make([]string, 0, 1+len(def.LaunchArgs))
	launchArgv = append(launchArgv, resolved)
	launchArgv = append(launchArgv, def.LaunchArgs...)

	evidence := d.runProbe(ctx, []string{resolved, "--version"})
	return classifyProbe(def, evidence, launchArgv, true, ctx.Err())
}

func (d *Detector) resolveFirst(def Definition) (string, error) {
	names := make([]string, 0, 1+len(def.Aliases))
	names = append(names, def.Executable)
	names = append(names, def.Aliases...)

	var lastErr error
	for _, name := range names {
		resolved, err := d.resolve(name, d.dir, d.env)
		if err == nil {
			return resolved, nil
		}
		lastErr = err
	}
	if lastErr == nil {
		lastErr = errors.New("harness: no executable names")
	}
	return "", lastErr
}
