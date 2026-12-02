package execx

// This file builds Windows command lines. It deliberately has no build tag so
// the same quoting rules are unit-tested on every platform.

import "strings"

// defaultWindowsPathExt is used when PATHEXT is unset or empty: the standard
// Windows executable extensions that can actually be started directly or
// through cmd.exe.
const defaultWindowsPathExt = ".COM;.EXE;.BAT;.CMD"

// IsCmdShim reports whether path is a .cmd/.bat shim, which CreateProcess
// cannot start directly and must run through the command interpreter.
func IsCmdShim(path string) bool { return isCmdShim(path) }

// isCmdShim reports whether path is a batch shim, which CreateProcess cannot
// start directly and must run through the command interpreter.
func isCmdShim(path string) bool {
	lower := strings.ToLower(path)
	return strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".bat")
}

func needsWindowsQuoting(value string) bool {
	if value == "" {
		return true
	}
	for i := 0; i < len(value); i++ {
		switch value[i] {
		case ' ', '\t', '\n', '\v', '\f', '\r', '"':
			return true
		}
	}
	return false
}

// quoteWindowsArg quotes one argv element for cmd.exe. Interior quotes are
// doubled, the batch-file convention; this matches the Electron harness
// launcher (src/main/harness/launch-command.ts) so both paths quote
// identically during the transition.
func quoteWindowsArg(value string) string {
	if value == "" {
		return `""`
	}
	if !needsWindowsQuoting(value) {
		return value
	}
	return `"` + strings.ReplaceAll(value, `"`, `""`) + `"`
}

// windowsShimCommandLine builds the cmd.exe /d /s /c script for a batch shim.
// The outer quotes are part of cmd's documented /s form.
func windowsShimCommandLine(shim string, args []string) string {
	parts := make([]string, 0, len(args)+1)
	parts = append(parts, quoteWindowsArg(shim))
	for _, arg := range args {
		parts = append(parts, quoteWindowsArg(arg))
	}
	return `/d /s /c "` + strings.Join(parts, " ") + `"`
}

// WindowsCommandLine builds the raw CreateProcess command line for a batch
// shim: the interpreter token followed by the /d /s /c script. It is installed
// verbatim through syscall.SysProcAttr.CmdLine, so the executable token must
// be part of it. Exported for ptyx, which starts shims through go-pty's
// SysProcAttr.CmdLine.
func WindowsCommandLine(comspec, shim string, args []string) string {
	return windowsCommandLine(comspec, shim, args)
}

// windowsCommandLine builds the raw CreateProcess command line for a batch
// shim: the interpreter token followed by the /d /s /c script. It is installed
// verbatim through syscall.SysProcAttr.CmdLine, so the executable token must
// be part of it.
func windowsCommandLine(comspec, shim string, args []string) string {
	return quoteWindowsArg(comspec) + " " + windowsShimCommandLine(shim, args)
}

// ComSpecFromEnv finds the command interpreter for batch shims: ComSpec, then
// %SystemRoot%\System32\cmd.exe, then a bare cmd.exe. It never falls back to
// PowerShell, which cannot run a .cmd shim as a child process. Exported for
// ptyx's Windows shim path.
func ComSpecFromEnv(env []string) string { return comspecFromEnv(env) }

// comspecFromEnv finds the command interpreter for batch shims: ComSpec, then
// %SystemRoot%\System32\cmd.exe, then a bare cmd.exe. It never falls back to
// PowerShell, which cannot run a .cmd shim as a child process.
func comspecFromEnv(env []string) string {
	if comspec, ok := lookupEnv(env, "ComSpec", true); ok && comspec != "" {
		return comspec
	}
	if root, ok := lookupEnv(env, "SystemRoot", true); ok && root != "" {
		return strings.TrimRight(root, `\/`) + `\System32\cmd.exe`
	}
	return "cmd.exe"
}

// windowsPathExts parses PATHEXT, dropping .PS1 because Windows runs
// PowerShell scripts through the script host rather than CreateProcess. An
// unset or empty PATHEXT falls back to the system default.
func windowsPathExts(env []string) []string {
	value, ok := lookupEnv(env, "PATHEXT", true)
	if !ok || strings.TrimSpace(value) == "" {
		value = defaultWindowsPathExt
	}
	exts := make([]string, 0, 5)
	for _, ext := range strings.Split(value, ";") {
		ext = strings.TrimSpace(ext)
		if ext == "" || strings.EqualFold(ext, ".PS1") {
			continue
		}
		exts = append(exts, ext)
	}
	return exts
}

// hasFileExtension reports whether name ends in a dot-suffix of ASCII letters
// or digits. This matches the Electron resolver's rule (find-executable.ts) so
// a name like "powershell.exe" is not searched as "powershell.exe.EXE".
func hasFileExtension(name string) bool {
	dot := strings.LastIndexByte(name, '.')
	if dot <= 0 || dot == len(name)-1 {
		return false
	}
	for i := dot + 1; i < len(name); i++ {
		c := name[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9') {
			return false
		}
	}
	return true
}
