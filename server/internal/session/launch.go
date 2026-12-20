package session

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
)

func (s *Service) detect(ctx context.Context, harnessID string) (harness.Definition, harness.Detection, error) {
	def, ok := harness.Lookup(harnessID)
	if !ok {
		return harness.Definition{}, harness.Detection{}, fmt.Errorf("%w: unknown harness %q", ErrInvalidRequest, harnessID)
	}
	detection, err := s.detector.Detect(ctx, def)
	if err != nil {
		return harness.Definition{}, harness.Detection{}, err
	}
	if detection.Status != harness.Available || len(detection.Argv) == 0 {
		detail := detection.Detail
		if detail == "" {
			detail = detection.Reason
		}
		return harness.Definition{}, harness.Detection{}, fmt.Errorf("%w: %s: %s", ErrInvalidRequest, def.Label, detail)
	}
	return def, detection, nil
}

// providerScopeMaterializer adapts provider.Materializer to the session
// ProviderFiles interface without changing the provider package's
// Materialize signature.
type providerScopeMaterializer struct {
	m *provider.Materializer
}

func (p providerScopeMaterializer) Materialize(ctx context.Context, cfg provider.Config, plan *provider.Plan, scope string) (provider.Materialization, error) {
	return p.m.MaterializeScoped(cfg, plan, scope)
}

func (p providerScopeMaterializer) Sweep(ctx context.Context) error { return p.m.Sweep(ctx) }

func (s *Service) resolveProvider(ctx context.Context, harnessID, providerID string) (provider.Config, *provider.Plan, error) {
	if s.opts.ProviderResolver == nil {
		return provider.Config{}, nil, fmt.Errorf("%w: no provider resolver", ErrProviderUnavailable)
	}
	cfg, err := s.opts.ProviderResolver.Resolve(ctx, providerID)
	if err != nil {
		return provider.Config{}, nil, err
	}
	if cfg.ID != providerID || string(cfg.Harness) != harnessID {
		return provider.Config{}, nil, fmt.Errorf("%w: provider %q does not match harness %q", ErrProviderUnavailable, providerID, harnessID)
	}
	plan, err := provider.Build(cfg)
	if err != nil {
		return provider.Config{}, nil, err
	}
	return cfg, plan, nil
}

func (s *Service) prepareEnv(def harness.Definition, rec hostdata.Session, spec provider.LaunchSpec) ([]string, error) {
	env := s.composeEnv(spec)
	if def.SessionDirEnv == "" {
		return env, nil
	}
	dir := s.agentSessionDir(rec)
	if !filepath.IsAbs(dir) {
		return nil, fmt.Errorf("%w: agent session dir must be absolute", ErrInvalidRequest)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return execx.MergeEnv(env, map[string]string{def.SessionDirEnv: dir}), nil
}

func activityCapabilities(def harness.Definition) activity.Capabilities {
	return activity.Capabilities{
		Hook:    def.Capabilities.Hook,
		Program: def.Capabilities.Program,
		Title:   def.Capabilities.Title,
		Plugin:  def.Capabilities.Plugin,
	}
}

func composeArgs(
	detection harness.Detection,
	providerSpec provider.LaunchSpec,
	approvalArgs, resumeArgs, activityArgs []string,
) []string {
	argv := make([]string, 0, len(detection.Argv)+len(providerSpec.Args)+len(approvalArgs)+len(resumeArgs)+len(activityArgs))
	argv = append(argv, detection.Argv...)
	argv = append(argv, providerSpec.Args...)
	// Global approval flags must precede a resume/create subcommand (Codex).
	argv = append(argv, approvalArgs...)
	argv = append(argv, resumeArgs...)
	argv = append(argv, activityArgs...)
	return argv
}

func (s *Service) composeEnv(providerSpec provider.LaunchSpec) []string {
	// Advertise OSC 8 support the way Orca does; tools that honor this
	// environment variable (supports-hyperlinks) emit clickable links for
	// URLs and file paths even when stdout is a PTY.
	base := execx.MergeEnv(s.detector.Environ(), map[string]string{"FORCE_HYPERLINK": "1"})
	if len(providerSpec.Env) == 0 {
		return base
	}
	return execx.MergeEnv(base, providerSpec.Env)
}

func resumeArgs(def harness.Definition, token string) ([]string, error) {
	if token == "" {
		return nil, ErrNoResumeToken
	}
	if len(def.ResumeArgs) == 0 {
		return nil, ErrNotResumable
	}
	args, ok := def.ResumePlan(token)
	if !ok {
		return nil, ErrNotResumable
	}
	return args, nil
}

func defaultDimensions(cols, rows uint16) (uint16, uint16) {
	if cols == 0 {
		cols = 100
	}
	if rows == 0 {
		rows = 30
	}
	return cols, rows
}

func sanitizeError(err error) *SessionError {
	if err == nil {
		return nil
	}
	message := strings.TrimSpace(err.Error())
	if len(message) > 2048 {
		message = message[:2048]
	}
	return &SessionError{Code: "launch_failed", Message: message}
}
