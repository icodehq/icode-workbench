package harness

import (
	"context"
	"io/fs"
	"reflect"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

var shellDefinition = Definition{ID: "shell", Label: "Shell", Group: groupTerminal, UserShell: true}

func TestWindowsShellExplicit(t *testing.T) {
	path := `C:\Tools\pwsh.exe`
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "", "")
	detector := testDetector(t, "windows", []string{"SHELL=" + path}, map[string]string{path: path}, fake)

	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != Available {
		t.Fatalf("detection = %+v, want available", det)
	}
	if !reflect.DeepEqual(det.Argv, []string{path}) {
		t.Errorf("Argv = %v, want [%q]", det.Argv, path)
	}
	if det.Version != "" {
		t.Errorf("Version = %q, want empty", det.Version)
	}
	if len(fake.Requests()) != 0 {
		t.Errorf("Windows shell must not probe: %+v", fake.Requests())
	}
}

func TestWindowsShellPrecedence(t *testing.T) {
	tests := []struct {
		name     string
		resolved map[string]string
		want     string
	}{
		{"pwsh first", map[string]string{"pwsh.exe": "pwsh.exe", "powershell.exe": "powershell.exe", "cmd.exe": "cmd.exe"}, "pwsh.exe"},
		{"powershell second", map[string]string{"powershell.exe": "powershell.exe", "cmd.exe": "cmd.exe"}, "powershell.exe"},
		{"cmd last", map[string]string{"cmd.exe": "cmd.exe"}, "cmd.exe"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			detector := testDetector(t, "windows", nil, tc.resolved, fakeRunner(execx.StreamResult{}, nil, "", ""))
			det, err := detector.Detect(context.Background(), shellDefinition)
			if err != nil {
				t.Fatal(err)
			}
			if det.Status != Available || !reflect.DeepEqual(det.Argv, []string{tc.want}) {
				t.Fatalf("detection = %+v, want available %q", det, tc.want)
			}
		})
	}
}

func TestWindowsShellCOMSPECFallback(t *testing.T) {
	comspec := `C:\Windows\System32\cmd.exe`
	detector := testDetector(t, "windows", []string{"COMSPEC=" + comspec}, map[string]string{comspec: comspec}, fakeRunner(execx.StreamResult{}, nil, "", ""))
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != Available || !reflect.DeepEqual(det.Argv, []string{comspec}) {
		t.Fatalf("detection = %+v, want COMSPEC", det)
	}
}

func TestWindowsShellInvalidSHELL(t *testing.T) {
	path := `C:\missing\pwsh.exe`
	fake := fakeRunner(execx.StreamResult{}, nil, "", "")
	detector := testDetector(t, "windows", []string{"SHELL=" + path}, nil, fake)
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != DetectionFailed || det.Reason != ReasonSpawnError {
		t.Fatalf("detection = %+v, want detection_failed/spawn_error", det)
	}
	if !strings.Contains(det.Detail, "SHELL is set") {
		t.Errorf("Detail = %q, want SHELL guidance", det.Detail)
	}
	if len(fake.Requests()) != 0 {
		t.Errorf("Windows shell must not probe: %+v", fake.Requests())
	}
}

func TestWindowsShellNotFound(t *testing.T) {
	detector := testDetector(t, "windows", nil, nil, fakeRunner(execx.StreamResult{}, nil, "", ""))
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != DetectionFailed || det.Reason != ReasonSpawnError {
		t.Fatalf("detection = %+v, want detection_failed/spawn_error", det)
	}
	if !strings.Contains(det.Detail, "No Windows shell") {
		t.Errorf("Detail = %q, want no-shell guidance", det.Detail)
	}
}

func TestWindowsShellCOMSPECUnresolved(t *testing.T) {
	comspec := `C:\missing\cmd.exe`
	detector := testDetector(t, "windows", []string{"COMSPEC=" + comspec}, nil, fakeRunner(execx.StreamResult{}, nil, "", ""))
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != DetectionFailed || det.Reason != ReasonSpawnError {
		t.Fatalf("detection = %+v, want detection_failed/spawn_error", det)
	}
	if !strings.Contains(det.Detail, "COMSPEC") {
		t.Errorf("Detail = %q, want COMSPEC mention", det.Detail)
	}
}

func TestLookupEnvMalformedEntry(t *testing.T) {
	detector := testDetector(t, "linux", []string{"NOEQUALS", "A=1"}, nil, fakeRunner(execx.StreamResult{}, nil, "", ""))
	if _, ok := detector.lookupEnv("NOEQUALS"); ok {
		t.Error("lookupEnv found a malformed entry")
	}
	if value, ok := detector.lookupEnv("A"); !ok || value != "1" {
		t.Errorf("lookupEnv(A) = %q, %v; want 1, true", value, ok)
	}
}

func TestWindowsShellEnvIsCaseInsensitive(t *testing.T) {
	path := `C:\Tools\pwsh.exe`
	detector := testDetector(t, "windows", []string{"shell=" + path}, map[string]string{path: path}, fakeRunner(execx.StreamResult{}, nil, "", ""))
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != Available || !reflect.DeepEqual(det.Argv, []string{path}) {
		t.Fatalf("detection = %+v, want available %q", det, path)
	}
}

func TestMacOSShell(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "", "")
	detector := testDetector(t, "darwin", []string{"SHELL=/bin/zsh"}, map[string]string{"/bin/zsh": "/bin/zsh"}, fake)
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != Available {
		t.Fatalf("detection = %+v, want available", det)
	}
	if want := []string{"/bin/zsh", "-l"}; !reflect.DeepEqual(det.Argv, want) {
		t.Errorf("Argv = %v, want %v", det.Argv, want)
	}
	requests := fake.Requests()
	if len(requests) != 1 {
		t.Fatalf("probe request count = %d, want 1", len(requests))
	}
	if want := []string{"/bin/zsh", "-c", "exit 0"}; !reflect.DeepEqual(requests[0].Argv, want) {
		t.Errorf("probe Argv = %v, want %v", requests[0].Argv, want)
	}
	if det.Version != "" {
		t.Errorf("Version = %q, want empty", det.Version)
	}
}

func TestMacOSShellFallback(t *testing.T) {
	detector := testDetector(t, "darwin", nil, map[string]string{"/bin/zsh": "/bin/zsh"}, fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "", ""))
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != Available || !reflect.DeepEqual(det.Argv, []string{"/bin/zsh", "-l"}) {
		t.Fatalf("detection = %+v, want /bin/zsh -l", det)
	}
}

func TestLinuxShell(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "", "")
	detector := testDetector(t, "linux", []string{"SHELL=/bin/sh"}, map[string]string{"/bin/sh": "/bin/sh"}, fake)
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != Available || !reflect.DeepEqual(det.Argv, []string{"/bin/sh"}) {
		t.Fatalf("detection = %+v, want /bin/sh", det)
	}
	requests := fake.Requests()
	if len(requests) != 1 || !reflect.DeepEqual(requests[0].Argv, []string{"/bin/sh", "-c", "exit 0"}) {
		t.Errorf("probe requests = %+v, want /bin/sh -c exit 0", requests)
	}
}

func TestLinuxShellFallback(t *testing.T) {
	detector := testDetector(t, "linux", nil, map[string]string{"/bin/bash": "/bin/bash"}, fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "", ""))
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != Available || !reflect.DeepEqual(det.Argv, []string{"/bin/bash"}) {
		t.Fatalf("detection = %+v, want /bin/bash", det)
	}
}

func TestLinuxShellBareNameMissing(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{}, nil, "", "")
	detector := testDetector(t, "linux", []string{"SHELL=definitely-missing-shell"}, nil, fake)
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != Unavailable || det.Reason != ReasonNotFound {
		t.Fatalf("detection = %+v, want unavailable/not_found", det)
	}
	if len(fake.Requests()) != 0 {
		t.Errorf("probe ran for an unresolved bare shell: %+v", fake.Requests())
	}
}

func TestLinuxShellAbsoluteMissing(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{}, &execx.StartError{Path: "/missing/sh", Err: fs.ErrNotExist}, "", "")
	detector := testDetector(t, "linux", []string{"SHELL=/missing/sh"}, nil, fake)
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != Unavailable || det.Reason != ReasonNotFound {
		t.Fatalf("detection = %+v, want unavailable/not_found", det)
	}
	requests := fake.Requests()
	if len(requests) != 1 || !reflect.DeepEqual(requests[0].Argv, []string{"/missing/sh", "-c", "exit 0"}) {
		t.Errorf("probe requests = %+v, want raw absolute shell", requests)
	}
}

func TestShellIgnoresLaunchArgs(t *testing.T) {
	def := shellDefinition
	def.LaunchArgs = []string{"--ignored"}
	detector := testDetector(t, "linux", []string{"SHELL=/bin/sh"}, map[string]string{"/bin/sh": "/bin/sh"}, fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "", ""))
	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(det.Argv, []string{"/bin/sh"}) {
		t.Errorf("Argv = %v, want launch args ignored", det.Argv)
	}
}

func TestShellNonzeroProbe(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{ExitCode: 2}, nil, "", "")
	detector := testDetector(t, "linux", []string{"SHELL=/bin/sh"}, map[string]string{"/bin/sh": "/bin/sh"}, fake)
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatal(err)
	}
	if det.Status != DetectionFailed || det.Reason != ReasonNonzeroExit {
		t.Fatalf("detection = %+v, want detection_failed/nonzero_exit", det)
	}
	if !strings.Contains(det.Detail, "shell health check") {
		t.Errorf("Detail = %q, want shell health check wording", det.Detail)
	}
}
