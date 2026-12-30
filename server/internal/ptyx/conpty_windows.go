//go:build windows

package ptyx

// A small ConPTY binding for the host. go-pty always creates the pseudo console
// at 80x25, and a ResizePseudoConsole issued before the client process attaches
// can be dropped (observed on Windows Server CI), so a session configured with
// another size started at the wrong geometry. CreatePseudoConsole is the only
// API that sets the size the client sees on its first console query.

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"unicode/utf16"
	"unsafe"

	"github.com/icodehq/icode-workbench/server/internal/execx"
	"golang.org/x/sys/windows"
)

// PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE. x/sys/windows does not export it.
const procThreadAttributePseudoConsole = 0x20016

// conptyTerminal adapts the ConPTY handle and its two pipes to terminal.
type conptyTerminal struct {
	mu     sync.Mutex
	handle windows.Handle
	job    windows.Handle
	in     *os.File
	out    *os.File
}

func (t *conptyTerminal) Read(p []byte) (int, error)  { return t.out.Read(p) }
func (t *conptyTerminal) Write(p []byte) (int, error) { return t.in.Write(p) }

func (t *conptyTerminal) Resize(cols, rows int) error {
	t.mu.Lock()
	handle := t.handle
	t.mu.Unlock()
	if handle == 0 {
		return errors.New("ptyx: pseudo console is closed")
	}
	return windows.ResizePseudoConsole(handle, windows.Coord{X: int16(cols), Y: int16(rows)})
}

// CloseConsole closes only the pseudo console so the output pipe reaches EOF
// while the read end is still open; process.Close calls it before Close.
func (t *conptyTerminal) CloseConsole() error {
	t.mu.Lock()
	handle := t.handle
	t.handle = 0
	t.mu.Unlock()
	if handle != 0 {
		windows.ClosePseudoConsole(handle)
	}
	return nil
}

func (t *conptyTerminal) Close() error {
	t.mu.Lock()
	job := t.job
	t.job = 0
	t.mu.Unlock()
	if job != 0 {
		// KILL_ON_JOB_CLOSE plus an explicit TerminateJobObject makes the
		// ConPTY leader and every descendant terminate together even when
		// taskkill is unavailable or a grandchild raced the kill.
		_ = windows.TerminateJobObject(job, 1)
		_ = windows.CloseHandle(job)
	}
	var errs []error
	for _, file := range []*os.File{t.in, t.out} {
		if file == nil {
			continue
		}
		if err := file.Close(); err != nil && !errors.Is(err, os.ErrClosed) {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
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

	ptyIn, inPipe, err := os.Pipe()
	if err != nil {
		return nil, &StartError{Argv: cfg.Argv, Err: err}
	}
	outPipe, ptyOut, err := os.Pipe()
	if err != nil {
		_ = ptyIn.Close()
		_ = inPipe.Close()
		return nil, &StartError{Argv: cfg.Argv, Err: err}
	}
	var console windows.Handle
	size := windows.Coord{X: int16(normalized.Cols), Y: int16(normalized.Rows)}
	if err := windows.CreatePseudoConsole(size, windows.Handle(ptyIn.Fd()), windows.Handle(ptyOut.Fd()), 0, &console); err != nil {
		_ = ptyIn.Close()
		_ = ptyOut.Close()
		_ = inPipe.Close()
		_ = outPipe.Close()
		return nil, &StartError{Argv: cfg.Argv, Err: fmt.Errorf("create pseudo console: %w", err)}
	}
	// The console duplicated the pipe handles it needs.
	_ = ptyIn.Close()
	_ = ptyOut.Close()
	term := &conptyTerminal{handle: console, in: inPipe, out: outPipe}
	fail := func(cause error) (Process, error) {
		_ = term.CloseConsole()
		_ = term.Close()
		return nil, &StartError{Argv: cfg.Argv, Err: cause}
	}

	attrs, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return fail(fmt.Errorf("thread attribute list: %w", err))
	}
	defer attrs.Delete()
	// The attribute stores the HPCON value itself, not a pointer to the
	// variable (the Microsoft sample passes the handle directly).
	if err := attrs.Update(procThreadAttributePseudoConsole, *(*unsafe.Pointer)(unsafe.Pointer(&console)), unsafe.Sizeof(console)); err != nil {
		return fail(fmt.Errorf("pseudo console attribute: %w", err))
	}

	cmdline := windows.ComposeCommandLine(append([]string{spec.Path}, normalized.Argv[1:]...))
	if spec.SysProcAttr != nil && spec.SysProcAttr.CmdLine != "" {
		cmdline = spec.SysProcAttr.CmdLine
	}
	appName, err := windows.UTF16PtrFromString(spec.Path)
	if err != nil {
		return fail(err)
	}
	commandLine, err := windows.UTF16PtrFromString(cmdline)
	if err != nil {
		return fail(err)
	}
	dir, err := windows.UTF16PtrFromString(normalized.Dir)
	if err != nil {
		return fail(err)
	}
	env := conptyEnvBlock(normalized.Env)

	var info windows.StartupInfoEx
	info.Flags = windows.STARTF_USESTDHANDLES
	info.ProcThreadAttributeList = attrs.List()
	info.Cb = uint32(unsafe.Sizeof(info))
	var zero windows.SecurityAttributes
	security := &windows.SecurityAttributes{
		Length:        uint32(unsafe.Sizeof(zero)),
		InheritHandle: 1,
	}
	var process windows.ProcessInformation
	flags := uint32(windows.CREATE_UNICODE_ENVIRONMENT | windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_SUSPENDED)
	if err := windows.CreateProcess(appName, commandLine, security, security, false, flags, env, dir, &info.StartupInfo, &process); err != nil {
		return fail(fmt.Errorf("create process: %w", err))
	}
	var job windows.Handle
	if createdJob, jobErr := windows.CreateJobObject(nil, nil); jobErr == nil {
		job = createdJob
		var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
		limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
		if _, setErr := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
			uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); setErr == nil {
			if assignErr := windows.AssignProcessToJobObject(job, process.Process); assignErr == nil {
				term.job = job
			} else {
				_ = windows.CloseHandle(job)
				job = 0
			}
		} else {
			_ = windows.CloseHandle(job)
			job = 0
		}
	}
	if _, resumeErr := windows.ResumeThread(process.Thread); resumeErr != nil {
		_ = windows.TerminateProcess(process.Process, 1)
		_ = windows.CloseHandle(process.Thread)
		_ = windows.CloseHandle(process.Process)
		if job != 0 {
			_ = windows.CloseHandle(job)
			term.job = 0
		}
		return fail(fmt.Errorf("resume process: %w", resumeErr))
	}
	_ = windows.CloseHandle(process.Thread)
	handle, err := os.FindProcess(int(process.ProcessId))
	if err != nil {
		_ = windows.TerminateProcess(process.Process, 1)
		_ = windows.CloseHandle(process.Process)
		return fail(fmt.Errorf("find process: %w", err))
	}
	_ = windows.CloseHandle(process.Process)

	return newProcess(term, handle, func() (ExitStatus, error) {
		state, waitErr := handle.Wait()
		return waitStatus(state, waitErr)
	}), nil
}

// conptyEnvBlock builds the UTF-16 environment block CreateProcess expects,
// keeping one entry per variable (last value wins, matching exec) and making
// sure SYSTEMROOT survives.
func conptyEnvBlock(env []string) *uint16 {
	values := make([]string, 0, len(env)+1)
	index := make(map[string]int, len(env)+1)
	for _, entry := range env {
		name := entry
		if eq := strings.IndexByte(entry, '='); eq >= 0 {
			name = entry[:eq]
		}
		name = strings.ToLower(name)
		if at, ok := index[name]; ok {
			values[at] = entry
			continue
		}
		index[name] = len(values)
		values = append(values, entry)
	}
	if _, ok := index["systemroot"]; !ok {
		values = append(values, "SYSTEMROOT="+os.Getenv("SYSTEMROOT"))
	}

	block := make([]uint16, 0, 64)
	for _, entry := range values {
		unit := utf16.Encode([]rune(entry))
		block = append(block, unit...)
		block = append(block, 0)
	}
	block = append(block, 0, 0)
	return &block[0]
}
