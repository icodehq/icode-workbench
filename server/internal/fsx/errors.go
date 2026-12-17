package fsx

import (
	"context"
	"errors"
	"os"
	"strings"
	"syscall"
)

// Sentinel errors for errors.Is.
var (
	ErrEngineClosed       = errors.New("fsx: engine closed")
	ErrWorkspaceClosed    = errors.New("fsx: workspace closed")
	ErrSubscriptionClosed = errors.New("fsx: subscription closed")
	ErrInvalidArgument    = errors.New("fsx: invalid argument")
	ErrOutsideWorkspace   = errors.New("fsx: path outside workspace")
	ErrNotFound           = errors.New("fsx: not found")
	ErrNotFile            = errors.New("fsx: not a file")
	ErrNotDir             = errors.New("fsx: not a directory")
	ErrNotEmpty           = errors.New("fsx: directory not empty")
	ErrAlreadyExists      = errors.New("fsx: already exists")
	ErrChangedOnDisk      = errors.New("fsx: changed on disk")
	ErrSymlink            = errors.New("fsx: symlink not supported")
	ErrCrossDevice        = errors.New("fsx: cross-device operation")
	ErrPermission         = errors.New("fsx: permission denied")
	ErrWatchUnsupported   = errors.New("fsx: watch unsupported")
	ErrWatchLimit         = errors.New("fsx: watch limit reached")
	ErrTooLarge           = errors.New("fsx: file is too large")
	ErrUploadNotFound     = errors.New("fsx: upload not found")
	ErrUploadOffset       = errors.New("fsx: upload offset mismatch")
	ErrUploadIncomplete   = errors.New("fsx: upload incomplete")
	ErrUploadLimit        = errors.New("fsx: upload limit reached")
)

// PathError reports a failed operation. Path is always the workspace-relative
// spelling; host absolute paths never appear in client-facing errors.
type PathError struct {
	Op   string
	Path string
	Err  error
}

func (e *PathError) Error() string {
	if e.Path == "" {
		return "fsx: " + e.Op + ": " + e.Err.Error()
	}
	return "fsx: " + e.Op + " " + e.Path + ": " + e.Err.Error()
}

func (e *PathError) Unwrap() error { return e.Err }

// ConflictError reports a write precondition failure. Missing means the path
// no longer exists; otherwise CurrentETag names the version that was found.
type ConflictError struct {
	Path        string
	CurrentETag string
	Missing     bool
}

func (e *ConflictError) Error() string {
	if e.Missing {
		return "fsx: write " + e.Path + ": changed on disk (missing)"
	}
	return "fsx: write " + e.Path + ": changed on disk"
}

func (e *ConflictError) Unwrap() error { return ErrChangedOnDisk }

// ConfigError reports invalid Options or IgnoreConfig.
type ConfigError struct {
	Field  string
	Reason string
}

func (e *ConfigError) Error() string {
	return "fsx: invalid " + e.Field + ": " + e.Reason
}

func (e *ConfigError) Unwrap() error { return ErrInvalidArgument }

func invalidConfig(field, reason string) *ConfigError {
	return &ConfigError{Field: field, Reason: reason}
}

// pathErr classifies err and wraps it with the relative spelling.
func pathErr(op, rel string, err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	if errors.Is(err, ErrEngineClosed) || errors.Is(err, ErrWorkspaceClosed) ||
		errors.Is(err, ErrSubscriptionClosed) || errors.Is(err, ErrInvalidArgument) {
		return err
	}

	classified := classifyError(err)
	return &PathError{Op: op, Path: rel, Err: classified}
}

// classifyError maps OS and os.Root errors to fsx sentinels, stripping any
// absolute host path in the process.
func classifyError(err error) error {
	if err == nil {
		return nil
	}
	if isEscapeError(err) {
		return ErrOutsideWorkspace
	}

	sanitized := sanitizeOSError(err)
	if isEscapeError(sanitized) {
		return ErrOutsideWorkspace
	}

	switch {
	case errors.Is(sanitized, os.ErrNotExist):
		return ErrNotFound
	case errors.Is(sanitized, os.ErrPermission):
		return ErrPermission
	case errors.Is(sanitized, os.ErrClosed):
		return ErrWorkspaceClosed
	case errors.Is(sanitized, syscall.ENOTDIR):
		return ErrNotDir
	case errors.Is(sanitized, syscall.EISDIR):
		return ErrNotFile
	case errors.Is(sanitized, syscall.EEXIST):
		return ErrAlreadyExists
	case errors.Is(sanitized, syscall.EXDEV):
		return ErrCrossDevice
	case isDirNotEmpty(sanitized):
		return ErrNotEmpty
	case errors.Is(sanitized, syscall.ELOOP):
		return ErrSymlink
	}
	return sanitized
}

// sanitizeOSError removes the *os.PathError/*os.LinkError wrapper, which may
// carry an absolute host path, while keeping the underlying syscall error.
func sanitizeOSError(err error) error {
	var pathErr *os.PathError
	if errors.As(err, &pathErr) {
		return pathErr.Err
	}
	var linkErr *os.LinkError
	if errors.As(err, &linkErr) {
		return linkErr.Err
	}
	var syscallErr *os.SyscallError
	if errors.As(err, &syscallErr) {
		return syscallErr.Err
	}
	return err
}

// isEscapeError identifies os.Root's unexported errPathEscapes. The standard
// library exposes no sentinel in Go 1.26.3; paths_test pins this wording.
func isEscapeError(err error) bool {
	return err != nil && strings.Contains(err.Error(), "path escapes from parent")
}
