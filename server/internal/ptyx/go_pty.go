package ptyx

import (
	"errors"
	"fmt"
	"os"
	"syscall"

	"github.com/aymanbagabas/go-pty"
	"github.com/icodehq/icode-workbench/server/internal/execx"
)

// This is the only adapter family that imports go-pty. Everything above it
// (config, process, session, manager) uses the terminal/Process interfaces, so
// replacing the PTY library is localized here. The execx helpers ensure bare
// names, PATH/PATHEXT, and Windows .cmd/.bat shims resolve identically to
// one-shot commands.

// spawnSpec is what the platform layer contributes to a PTY spawn: the path
// (argv[0]) to start and optional Windows process attributes.
type spawnSpec struct {
	Path        string
	SysProcAttr *syscall.SysProcAttr
}

func startLocal(cfg Config) (Process, error) {
	normalized, err := normalizeConfig(cfg)
	if err != nil {
		return nil, err
	}
	resolved, err := execx.ResolveExecutable(normalized.Argv[0], normalized.Dir, normalized.Env)
	if err != nil {
		return nil, &StartError{Argv: cfg.Argv, Err: err}
	}
	spec, err := platformSpawn(resolved, normalized.Dir, normalized.Argv, normalized.Env)
	if err != nil {
		return nil, &StartError{Argv: cfg.Argv, Err: err}
	}

	p, err := pty.New()
	if err != nil {
		return nil, &StartError{Argv: cfg.Argv, Err: err}
	}
	if err := p.Resize(int(normalized.Cols), int(normalized.Rows)); err != nil {
		_ = p.Close()
		return nil, &StartError{Argv: cfg.Argv, Err: fmt.Errorf("initial size: %w", err)}
	}
	cmd := p.Command(spec.Path, normalized.Argv[1:]...)
	cmd.Dir = normalized.Dir
	cmd.Env = normalized.Env
	if spec.SysProcAttr != nil {
		cmd.SysProcAttr = spec.SysProcAttr
	}
	if err := cmd.Start(); err != nil {
		_ = p.Close()
		return nil, &StartError{Argv: cfg.Argv, Err: err}
	}
	// ConPTY ignores a resize that happens before the client process attaches
	// and keeps the 80x25 size from CreatePseudoConsole; resize again now that
	// the child exists so the configured size is what it observes.
	if err := p.Resize(int(normalized.Cols), int(normalized.Rows)); err != nil {
		_ = p.Close()
		return nil, &StartError{Argv: cfg.Argv, Err: fmt.Errorf("initial size: %w", err)}
	}
	// go-pty leaves the slave end open in the parent on Unix. Without closing
	// it, the master never reaches EIO after the child exits and the reader
	// blocks forever. creack/pty performs the same close internally.
	if up, ok := p.(pty.UnixPty); ok {
		if err := up.Slave().Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			_ = p.Close()
			return nil, &StartError{Argv: cfg.Argv, Err: fmt.Errorf("close pty slave: %w", err)}
		}
	}

	term := &ptyTerminal{p: p}
	return newProcess(term, cmd.Process, func() (ExitStatus, error) {
		waitErr := cmd.Wait()
		return waitStatus(cmd.ProcessState, waitErr)
	}), nil
}

// ptyTerminal adapts go-pty's Pty to the platform-neutral terminal interface.
// It is also where the Windows split teardown lives: the console handle and the
// pipe read ends are closed separately so the final output can drain.
type ptyTerminal struct {
	p pty.Pty
}

func (t *ptyTerminal) Read(b []byte) (int, error)  { return t.p.Read(b) }
func (t *ptyTerminal) Write(b []byte) (int, error) { return t.p.Write(b) }

func (t *ptyTerminal) Resize(cols, rows int) error { return t.p.Resize(cols, rows) }

func (t *ptyTerminal) CloseConsole() error {
	if cp, ok := t.p.(pty.ConPty); ok {
		return closeConsole(cp.Fd())
	}
	return nil
}

func (t *ptyTerminal) Close() error {
	if up, ok := t.p.(pty.UnixPty); ok {
		// The slave was closed after Start; closing it again would make
		// pty.Close return a joined "already closed" error. Close the master
		// directly instead.
		err := up.Master().Close()
		if errors.Is(err, os.ErrClosed) {
			return nil
		}
		return err
	}
	if cp, ok := t.p.(pty.ConPty); ok {
		// Do not call pty.Close: it closes ClosePseudoConsole and both pipe
		// ends at once, discarding buffered final output. The console is
		// closed first by CloseConsole; this only releases the pipes.
		var errs []error
		if err := cp.InputPipe().Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			errs = append(errs, err)
		}
		if err := cp.OutputPipe().Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			errs = append(errs, err)
		}
		return errors.Join(errs...)
	}
	return t.p.Close()
}
