package execx

import (
	"strings"
	"testing"
)

func TestQuoteWindowsArg(t *testing.T) {
	tests := []struct{ name, in, want string }{
		{"empty", "", `""`},
		{"plain", "plain", "plain"},
		{"path", `C:\tools\claude.cmd`, `C:\tools\claude.cmd`},
		{"space", `C:\Program Files\claude.cmd`, `"C:\Program Files\claude.cmd"`},
		{"tab", "a\tb", "\"a\tb\""},
		{"newline", "a\nb", "\"a\nb\""},
		{"quote", `a"b`, `"a""b"`},
		// cmd metacharacters pass through unquoted. These are catalog argv
		// elements, never user-authored command lines; quoting only on
		// whitespace or quotes matches the Electron harness launcher.
		{"ampersand", "a&b", "a&b"},
		{"pipe", "a|b", "a|b"},
		{"redirect", "a<b>c", "a<b>c"},
		{"caret", "a^b", "a^b"},
		{"percent", "%USERPROFILE%", "%USERPROFILE%"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := quoteWindowsArg(tc.in); got != tc.want {
				t.Fatalf("quoteWindowsArg(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

// The expected strings mirror the Electron launcher's tests
// (src/main/harness/launch-command.test.ts), so both implementations quote
// identically during the transition.
func TestWindowsShimCommandLine(t *testing.T) {
	tests := []struct {
		name string
		shim string
		args []string
		want string
	}{
		{
			name: "space in shim, no arguments",
			shim: `C:\Program Files\nodejs\claude.cmd`,
			want: `/d /s /c ""C:\Program Files\nodejs\claude.cmd""`,
		},
		{
			name: "space in shim and argument",
			shim: `C:\Program Files\nodejs\claude.cmd`,
			args: []string{"--settings", `C:\Users\A B\settings.json`},
			want: `/d /s /c ""C:\Program Files\nodejs\claude.cmd" --settings "C:\Users\A B\settings.json""`,
		},
		{
			name: "no spaces",
			shim: `C:\tools\kiro-cli.cmd`,
			args: []string{"chat", "--tui", "--settings", `C:\tmp\settings.json`},
			want: `/d /s /c "C:\tools\kiro-cli.cmd chat --tui --settings C:\tmp\settings.json"`,
		},
		{
			name: "empty argument survives",
			shim: `C:\tools\prog.cmd`,
			args: []string{""},
			want: `/d /s /c "C:\tools\prog.cmd """`,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := windowsShimCommandLine(tc.shim, tc.args); got != tc.want {
				t.Fatalf("windowsShimCommandLine = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestWindowsCommandLine(t *testing.T) {
	got := windowsCommandLine(`C:\Windows\system32\cmd.exe`, `C:\Program Files\nodejs\claude.cmd`, nil)
	want := `C:\Windows\system32\cmd.exe /d /s /c ""C:\Program Files\nodejs\claude.cmd""`
	if got != want {
		t.Fatalf("windowsCommandLine = %q, want %q", got, want)
	}

	got = windowsCommandLine(`C:\Program Files\cmd.exe`, `C:\tools\p.cmd`, []string{"x"})
	want = `"C:\Program Files\cmd.exe" /d /s /c "C:\tools\p.cmd x"`
	if got != want {
		t.Fatalf("windowsCommandLine with a spaced interpreter = %q, want %q", got, want)
	}
}

func TestIsCmdShim(t *testing.T) {
	cases := map[string]bool{
		`C:\tools\claude.cmd`:  true,
		`C:\tools\CLAUDE.CMD`:  true,
		`C:\tools\run.bat`:     true,
		`C:\tools\run.BAT`:     true,
		`C:\tools\claude.exe`:  false,
		`C:\tools\claude.cmdx`: false,
		`C:\tools\cmd`:         false,
	}
	for path, want := range cases {
		if got := isCmdShim(path); got != want {
			t.Fatalf("isCmdShim(%q) = %v, want %v", path, got, want)
		}
	}
}

func TestComspecFromEnv(t *testing.T) {
	tests := []struct {
		name string
		env  []string
		want string
	}{
		{"comspec", []string{`ComSpec=C:\custom\cmd.exe`}, `C:\custom\cmd.exe`},
		{"comspec casing", []string{`COMSPEC=C:\custom\cmd.exe`}, `C:\custom\cmd.exe`},
		{"empty comspec falls back", []string{"ComSpec=", `SystemRoot=C:\Windows`}, `C:\Windows\System32\cmd.exe`},
		{"system root", []string{`SystemRoot=C:\Windows`}, `C:\Windows\System32\cmd.exe`},
		{"system root trailing separator", []string{`SystemRoot=C:\Windows\`}, `C:\Windows\System32\cmd.exe`},
		{"nothing", nil, "cmd.exe"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := comspecFromEnv(tc.env); got != tc.want {
				t.Fatalf("comspecFromEnv = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestWindowsPathExts(t *testing.T) {
	if got := strings.Join(windowsPathExts(nil), ";"); got != ".COM;.EXE;.BAT;.CMD" {
		t.Fatalf("default PATHEXT = %q", got)
	}
	if got := strings.Join(windowsPathExts([]string{"PATHEXT="}), ";"); got != ".COM;.EXE;.BAT;.CMD" {
		t.Fatalf("empty PATHEXT = %q", got)
	}
	if got := strings.Join(windowsPathExts([]string{"PATHEXT=.EXE;.PS1;.CMD"}), ";"); got != ".EXE;.CMD" {
		t.Fatalf("PATHEXT with .PS1 = %q", got)
	}
	// The key itself is matched case-insensitively, as Windows does.
	if got := windowsPathExts([]string{"pathext=.exe"}); len(got) != 1 || got[0] != ".exe" {
		t.Fatalf("lower-case PATHEXT key = %q", got)
	}
}

func TestHasFileExtension(t *testing.T) {
	cases := map[string]bool{
		"claude":          false,
		"powershell.exe":  true,
		"node.js":         true,
		"a.2":             true,
		"a.":              false,
		".hidden":         false,
		"a.b-c":           false,
		`C:\tools\claude`: false,
	}
	for name, want := range cases {
		if got := hasFileExtension(name); got != want {
			t.Fatalf("hasFileExtension(%q) = %v, want %v", name, got, want)
		}
	}
}
