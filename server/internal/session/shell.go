package session

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/approval"
	"github.com/icodehq/icode-workbench/server/internal/execx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/provider"
	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

// ShellHarness is the reserved session harness for plain user terminals. It is
// intentionally not part of the agent harness catalog.
const ShellHarness = "shell"

func (s *Service) createShell(
	ctx context.Context,
	req CreateRequest,
	kind Kind,
	approvalMode string,
) (LaunchResult, error) {
	if kind != KindTerminal {
		return LaunchResult{}, fmt.Errorf("%w: shell sessions must be terminals", ErrInvalidRequest)
	}
	if req.ProviderID != "" {
		return LaunchResult{}, fmt.Errorf("%w: shell sessions do not use a provider", ErrInvalidRequest)
	}
	if req.ResumeToken != "" {
		return LaunchResult{}, fmt.Errorf("%w: shell sessions do not accept a resume token", ErrInvalidRequest)
	}
	if !approval.Valid(approvalMode) || approvalMode != approval.ModeDefault {
		return LaunchResult{}, fmt.Errorf("%w: shell sessions do not support starting without prompts", ErrInvalidRequest)
	}
	dir, err := s.resolveSessionDirectory(ctx, req.WorktreeID, req.Cwd)
	if err != nil {
		return LaunchResult{}, err
	}
	argv, err := s.shellArgv()
	if err != nil {
		return LaunchResult{}, err
	}
	sessionID := s.opts.NewID("ses_")
	incarnationID := s.opts.NewID("inc_")
	if err := validateGeneratedID("ses_", sessionID); err != nil {
		return LaunchResult{}, err
	}
	if err := validateGeneratedID("inc_", incarnationID); err != nil {
		return LaunchResult{}, err
	}
	title := strings.TrimSpace(req.Title)
	if title == "" && dir.Relative != "" {
		title = path.Base(dir.Relative)
	}
	if title == "" {
		title = "Shell"
	}
	title = truncateTitle(title)
	now := s.now()
	rec := hostdata.Session{
		ID: sessionID, WorktreeID: dir.WorktreeID, Title: title, Kind: KindTerminal,
		Harness: ShellHarness, ApprovalMode: approvalMode, Cwd: dir.Relative,
		State: hostdata.SessionStateStarting, IncarnationID: incarnationID,
		CreatedAt: now, UpdatedAt: now,
	}
	store, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	if err := store.WithTx(ctx, func(tx *hostdata.Tx) error {
		_, err := tx.CreateSessionIfWorktreeReady(ctx, rec)
		return err
	}); err != nil {
		switch {
		case errors.Is(err, hostdata.ErrWorktreeNotReady):
			return LaunchResult{}, fmt.Errorf("%w: %v", ErrWorktreeNotReady, err)
		case errors.Is(err, hostdata.ErrNotFound):
			return LaunchResult{}, ErrWorktreeNotFound
		default:
			return LaunchResult{}, err
		}
	}
	cols, rows := defaultDimensions(req.Cols, req.Rows)
	return s.launchShell(ctx, rec, dir, argv, cols, rows)
}

func (s *Service) resolveSessionDirectory(
	ctx context.Context,
	worktreeID, cwd string,
) (hostdata.WorktreeDirectory, error) {
	if s.opts.Worktrees == nil {
		return hostdata.WorktreeDirectory{}, fmt.Errorf("%w: worktree resolver is unavailable", ErrInvalidRequest)
	}
	if cwd == "" {
		target, err := s.opts.Worktrees.ResolveForSession(ctx, worktreeID)
		if err != nil {
			return hostdata.WorktreeDirectory{}, err
		}
		if target.ID != worktreeID || target.Path == "" || !filepath.IsAbs(target.Path) {
			return hostdata.WorktreeDirectory{}, fmt.Errorf("%w: resolver returned a different worktree", ErrWorktreeInconsistent)
		}
		return hostdata.WorktreeDirectory{WorktreeID: target.ID, Path: target.Path}, nil
	}
	dir, err := s.opts.Worktrees.ResolveSessionDirectory(ctx, worktreeID, cwd)
	if err != nil {
		return hostdata.WorktreeDirectory{}, err
	}
	if dir.WorktreeID != worktreeID || dir.Path == "" || !filepath.IsAbs(dir.Path) {
		return hostdata.WorktreeDirectory{}, fmt.Errorf("%w: resolver returned a different worktree", ErrWorktreeInconsistent)
	}
	if dir.Relative == "" || strings.HasPrefix(dir.Relative, "/") || strings.Contains(dir.Relative, `\`) {
		return hostdata.WorktreeDirectory{}, fmt.Errorf("%w: resolver returned an invalid directory", ErrWorktreeInconsistent)
	}
	for _, segment := range strings.Split(dir.Relative, "/") {
		if segment == "" || segment == "." || segment == ".." || strings.EqualFold(segment, ".git") {
			return hostdata.WorktreeDirectory{}, fmt.Errorf("%w: resolver returned an invalid directory", ErrWorktreeInconsistent)
		}
	}
	return dir, nil
}

func (s *Service) shellArgv() ([]string, error) {
	argv, err := resolveShellArgv(runtime.GOOS, s.detector.Environ())
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidRequest, err)
	}
	return argv, nil
}

func (s *Service) launchShell(
	ctx context.Context,
	rec hostdata.Session,
	dir hostdata.WorktreeDirectory,
	argv []string,
	cols, rows uint16,
) (LaunchResult, error) {
	env := s.composeEnv(provider.LaunchSpec{})
	if runtime.GOOS != "windows" {
		env = execx.MergeEnv(env, map[string]string{"PWD": dir.Path})
	}
	var ptySession TerminalSession
	var err error
	if s.opts.TerminalOwner != nil {
		ptySession, err = s.opts.TerminalOwner.SpawnTerminal(ctx, TerminalOwnerSpec{
			SessionID: rec.ID, IncarnationID: rec.IncarnationID,
			Argv: argv, Dir: dir.Path, Env: env, Cols: cols, Rows: rows,
		})
	} else {
		ptySession, err = s.pty.Create(ptyx.Spec{
			ID: rec.IncarnationID, Argv: argv, Dir: dir.Path, Env: env, Cols: cols, Rows: rows,
		})
	}
	if err != nil {
		return s.failLaunch(ctx, rec, stageSpawn, err)
	}
	rt := &sessionRuntime{pty: ptySession, incarnationID: rec.IncarnationID, harness: rec.Harness}
	s.setRuntime(rec.ID, rt)
	go s.watchExit(rec.ID, rec.IncarnationID, ptySession)
	ok, err := s.storeMarkLive(ctx, rec.ID, rec.IncarnationID)
	if err != nil || !ok {
		s.removeTerminalProcess(ctx, rec.ID, rec.IncarnationID, rt)
		s.setRuntime(rec.ID, nil)
		if err == nil {
			err = errors.New("session: lost live transition")
		}
		return s.failLaunch(ctx, rec, stageSpawn, err)
	}
	updated, err := s.get(ctx, rec.ID)
	if err != nil {
		return LaunchResult{}, err
	}
	s.recordOwnerRuntime(ctx, rec.ID, rec.IncarnationID, rt)
	s.publishState(updated)
	return LaunchResult{Session: s.snapshot(updated)}, nil
}

func (s *Service) relaunchShell(
	ctx context.Context,
	rec hostdata.Session,
	resume bool,
) (LaunchResult, error) {
	if normalizeChatKind(rec.Kind) == KindChat {
		return LaunchResult{}, fmt.Errorf("%w: shell sessions must be terminals", ErrInvalidRequest)
	}
	if resume {
		return LaunchResult{}, ErrNotResumable
	}
	dir, err := s.resolveSessionDirectory(ctx, rec.WorktreeID, rec.Cwd)
	if err != nil {
		return LaunchResult{}, err
	}
	argv, err := s.shellArgv()
	if err != nil {
		return LaunchResult{}, err
	}
	incarnationID := s.opts.NewID("inc_")
	if err := validateGeneratedID("inc_", incarnationID); err != nil {
		return LaunchResult{}, err
	}
	oldIncarnation := rec.IncarnationID
	store, err := s.mustStore()
	if err != nil {
		return LaunchResult{}, err
	}
	ok, err := store.Sessions().MarkStarting(ctx, rec.ID, incarnationID, "", s.now())
	if err != nil {
		return LaunchResult{}, err
	}
	if !ok {
		return LaunchResult{}, ErrLiveSession
	}
	rec.State = StateStarting
	rec.IncarnationID = incarnationID
	rec.ResumeToken = ""
	rec.ExitCode = nil
	rec.ExitRequested = false
	rec.Error = nil
	if rt := s.runtimeFor(rec.ID); rt != nil {
		s.closePrepared(rt)
		if rt.pty != nil && oldIncarnation != "" {
			s.removeTerminalProcess(ctx, rec.ID, oldIncarnation, rt)
		}
		s.setRuntime(rec.ID, nil)
	}
	cols, rows := defaultDimensions(0, 0)
	return s.launchShell(ctx, rec, dir, argv, cols, rows)
}

// resolveShellArgv chooses the user's interactive shell using only the host
// environment. It returns a fixed argv; the working directory is passed to the
// PTY directly and is never interpolated into a command string.
func resolveShellArgv(goos string, env []string) ([]string, error) {
	if goos == "windows" {
		if value, ok := envLookup(env, "SHELL", goos); ok && strings.TrimSpace(value) != "" {
			value = strings.TrimSpace(value)
			if resolved, ok := resolveExecutable(value, goos, env); ok {
				return []string{resolved}, nil
			}
			return nil, fmt.Errorf("SHELL is set to %q, but no executable exists at that path", value)
		}
		for _, candidate := range []string{"pwsh.exe", "powershell.exe", "cmd.exe"} {
			if resolved, ok := resolveExecutable(candidate, goos, env); ok {
				return []string{resolved}, nil
			}
		}
		if value, ok := envLookup(env, "COMSPEC", goos); ok && strings.TrimSpace(value) != "" {
			if resolved, ok := resolveExecutable(strings.TrimSpace(value), goos, env); ok {
				return []string{resolved}, nil
			}
		}
		return nil, errors.New("no Windows shell was found; install PowerShell 7 or confirm that cmd.exe is available")
	}
	if value, ok := envLookup(env, "SHELL", goos); ok && strings.TrimSpace(value) != "" {
		value = strings.TrimSpace(value)
		if resolved, ok := resolveExecutable(value, goos, env); ok {
			argv := []string{resolved}
			if goos == "darwin" {
				argv = append(argv, "-l")
			}
			return argv, nil
		}
		return nil, fmt.Errorf("SHELL is set to %q, but no executable exists at that path", value)
	}
	fallback := "/bin/bash"
	if goos == "darwin" {
		fallback = "/bin/zsh"
	}
	if _, ok := resolveExecutable(fallback, goos, env); !ok && goos == "darwin" {
		fallback = "/bin/bash"
	}
	if _, ok := resolveExecutable(fallback, goos, env); !ok {
		return nil, fmt.Errorf("no shell was found; %s is not executable", fallback)
	}
	argv := []string{fallback}
	if goos == "darwin" {
		argv = append(argv, "-l")
	}
	return argv, nil
}

func envLookup(env []string, key, goos string) (string, bool) {
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if goos == "windows" {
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

func resolveExecutable(name, goos string, env []string) (string, bool) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", false
	}
	hasPath := strings.ContainsAny(name, `/\`) || (goos == "windows" && len(name) >= 2 && name[1] == ':')
	if hasPath {
		candidate := name
		if goos == "windows" && filepath.Ext(candidate) == "" {
			if isShellExecutable(candidate+".exe", goos) {
				return candidate + ".exe", true
			}
		}
		if isShellExecutable(candidate, goos) {
			return candidate, true
		}
		return "", false
	}
	pathValue, _ := envLookup(env, "PATH", goos)
	separator := ":"
	if goos == "windows" {
		separator = ";"
	}
	for _, dir := range strings.Split(pathValue, separator) {
		dir = strings.TrimSpace(dir)
		if dir == "" {
			continue
		}
		if goos == "windows" {
			dir = strings.Trim(dir, `"`)
		}
		candidate := filepath.Join(dir, name)
		if goos == "windows" && filepath.Ext(candidate) == "" {
			if isShellExecutable(candidate+".exe", goos) {
				return candidate + ".exe", true
			}
		}
		if isShellExecutable(candidate, goos) {
			return candidate, true
		}
	}
	return "", false
}

func isShellExecutable(path, goos string) bool {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	if goos == "windows" {
		return true
	}
	return info.Mode().Perm()&0o111 != 0
}
