//go:build !windows

package harness

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

func writeUnixScript(t *testing.T, dir, name, body string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
		t.Fatalf("WriteFile(%s): %v", name, err)
	}
	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatalf("Chmod(%s): %v", name, err)
	}
	return path
}

func unixEnv(t *testing.T, scriptDir string) []string {
	t.Helper()
	return []string{
		"PATH=" + scriptDir + ":/bin:/usr/bin",
		"HOME=" + t.TempDir(),
		"SHELL=/bin/sh",
	}
}

func newUnixDetector(t *testing.T, env []string, timeout time.Duration) *Detector {
	t.Helper()
	runner, err := execx.NewLocal(execx.Options{BaseEnv: env})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	return newDetector(env, t.TempDir(), runtime.GOOS, execx.ResolveExecutable, runner, timeout)
}

func TestDetectRealAvailable(t *testing.T) {
	dir := t.TempDir()
	path := writeUnixScript(t, dir, "fake-agent", "#!/bin/sh\necho 'fake-agent 1.2.3'\n")
	detector := newUnixDetector(t, unixEnv(t, dir), 5*time.Second)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake-agent", LaunchArgs: []string{"--go"}}

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available {
		t.Fatalf("detection = %+v, want available", det)
	}
	if det.Version != "1.2.3" {
		t.Errorf("Version = %q, want 1.2.3", det.Version)
	}
	if want := []string{path, "--go"}; !stringsEqual(det.Argv, want) {
		t.Errorf("Argv = %v, want %v", det.Argv, want)
	}
}

func TestDetectRealVersionOnStderr(t *testing.T) {
	dir := t.TempDir()
	writeUnixScript(t, dir, "fake-agent", "#!/bin/sh\necho 'fake-agent 2.3.4' >&2\n")
	detector := newUnixDetector(t, unixEnv(t, dir), 5*time.Second)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake-agent"}

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available || det.Version != "2.3.4" {
		t.Fatalf("detection = %+v, want available 2.3.4", det)
	}
}

func TestDetectRealAliasFallback(t *testing.T) {
	dir := t.TempDir()
	path := writeUnixScript(t, dir, "alias-agent", "#!/bin/sh\necho 'alias 1.0.0'\n")
	detector := newUnixDetector(t, unixEnv(t, dir), 5*time.Second)
	def := Definition{ID: "fake", Label: "Fake", Executable: "missing-agent", Aliases: []string{"alias-agent"}}

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available || len(det.Argv) == 0 || det.Argv[0] != path {
		t.Fatalf("detection = %+v, want alias path %q", det, path)
	}
}

func TestDetectRealRequiresMissingDoesNotProbe(t *testing.T) {
	dir := t.TempDir()
	marker := filepath.Join(t.TempDir(), "probed")
	writeUnixScript(t, dir, "fake-agent", "#!/bin/sh\ntouch \"$MARKER\"\n")
	env := append(unixEnv(t, dir), "MARKER="+marker)
	detector := newUnixDetector(t, env, 5*time.Second)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake-agent", Requires: []string{"missing-dep"}}

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Unavailable || det.Reason != ReasonNotFound {
		t.Fatalf("detection = %+v, want unavailable/not_found", det)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Error("probe ran despite a missing requirement")
	}
}

func TestDetectRealNonzeroClassification(t *testing.T) {
	dir := t.TempDir()
	writeUnixScript(t, dir, "ambiguous", "#!/bin/sh\necho 'boom' >&2\nexit 1\n")
	writeUnixScript(t, dir, "incompatible", "#!/bin/sh\necho 'exec format error' >&2\nexit 1\n")
	detector := newUnixDetector(t, unixEnv(t, dir), 5*time.Second)

	ambiguous, err := detector.Detect(context.Background(), Definition{ID: "ambiguous", Label: "Ambiguous", Executable: "ambiguous"})
	if err != nil {
		t.Fatal(err)
	}
	if ambiguous.Status != DetectionFailed || ambiguous.Reason != ReasonNonzeroExit {
		t.Errorf("ambiguous = %+v, want detection_failed/nonzero_exit", ambiguous)
	}

	incompatible, err := detector.Detect(context.Background(), Definition{ID: "incompatible", Label: "Incompatible", Executable: "incompatible"})
	if err != nil {
		t.Fatal(err)
	}
	if incompatible.Status != Unavailable || incompatible.Reason != ReasonIncompatibleInstallation ||
		incompatible.Incompatibility != IncompatibilityUnsupportedPlatform {
		t.Errorf("incompatible = %+v, want unavailable/incompatible_installation", incompatible)
	}
}

func TestDetectRealTimeout(t *testing.T) {
	dir := t.TempDir()
	writeUnixScript(t, dir, "slow-agent", "#!/bin/sh\nsleep 5\n")
	detector := newUnixDetector(t, unixEnv(t, dir), 250*time.Millisecond)
	det, err := detector.Detect(context.Background(), Definition{ID: "slow", Label: "Slow", Executable: "slow-agent"})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != DetectionFailed || det.Reason != ReasonTimeout {
		t.Fatalf("detection = %+v, want detection_failed/timeout", det)
	}
}

func TestDetectRealSignal(t *testing.T) {
	dir := t.TempDir()
	writeUnixScript(t, dir, "signal-agent", "#!/bin/sh\nkill -TERM $$\n")
	detector := newUnixDetector(t, unixEnv(t, dir), 5*time.Second)
	det, err := detector.Detect(context.Background(), Definition{ID: "signal", Label: "Signal", Executable: "signal-agent"})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != DetectionFailed || det.Reason != ReasonTerminatedBySignal {
		t.Fatalf("detection = %+v, want detection_failed/terminated_by_signal", det)
	}
}

func TestDetectRealMissingExplicitPath(t *testing.T) {
	dir := t.TempDir()
	detector := newUnixDetector(t, unixEnv(t, dir), 5*time.Second)
	def := Definition{ID: "missing", Label: "Missing", Executable: filepath.Join(dir, "does-not-exist")}
	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Unavailable || det.Reason != ReasonNotFound {
		t.Fatalf("detection = %+v, want unavailable/not_found", det)
	}
}

func TestDetectRealPermissionDenied(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can execute files without the execute bit")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "not-executable")
	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	detector := newUnixDetector(t, unixEnv(t, dir), 5*time.Second)
	def := Definition{ID: "noexec", Label: "NoExec", Executable: path}
	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Unavailable || det.Reason != ReasonPermissionDenied {
		t.Fatalf("detection = %+v, want unavailable/permission_denied", det)
	}
}

func TestDetectRealLargeStdout(t *testing.T) {
	dir := t.TempDir()
	writeUnixScript(t, dir, "noisy-agent", `#!/bin/sh
echo 'fake-agent 9.9.9'
i=0
while [ $i -lt 2000 ]; do
  echo 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
  i=$((i+1))
done
`)
	detector := newUnixDetector(t, unixEnv(t, dir), 10*time.Second)
	det, err := detector.Detect(context.Background(), Definition{ID: "noisy", Label: "Noisy", Executable: "noisy-agent"})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available || det.Version != "9.9.9" {
		t.Fatalf("detection = %+v, want available 9.9.9; a noisy probe must not be killed", det)
	}
}

func TestDetectRealSignatureBeforeLargeStderr(t *testing.T) {
	dir := t.TempDir()
	writeUnixScript(t, dir, "noisy-broken", `#!/bin/sh
echo 'exec format error' >&2
i=0
while [ $i -lt 2000 ]; do
  echo 'yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy' >&2
  i=$((i+1))
done
exit 1
`)
	detector := newUnixDetector(t, unixEnv(t, dir), 10*time.Second)
	det, err := detector.Detect(context.Background(), Definition{ID: "noisy-broken", Label: "Noisy Broken", Executable: "noisy-broken"})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Unavailable || det.Reason != ReasonIncompatibleInstallation {
		t.Fatalf("detection = %+v, want unavailable/incompatible_installation", det)
	}
}

func TestDetectRealProbeEnv(t *testing.T) {
	dir := t.TempDir()
	writeUnixScript(t, dir, "env-agent", `#!/bin/sh
[ "$NO_COLOR" = "1" ] || exit 3
[ "$CI" = "1" ] || exit 4
echo 'fake-agent 5.6.7'
`)
	detector := newUnixDetector(t, unixEnv(t, dir), 5*time.Second)
	det, err := detector.Detect(context.Background(), Definition{ID: "env", Label: "Env", Executable: "env-agent"})
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available || det.Version != "5.6.7" {
		t.Fatalf("detection = %+v, want available 5.6.7", det)
	}
}

func TestDetectRealShell(t *testing.T) {
	dir := t.TempDir()
	detector := newUnixDetector(t, unixEnv(t, dir), 5*time.Second)
	det, err := detector.Detect(context.Background(), shellDefinition)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if det.Status != Available || len(det.Argv) == 0 {
		t.Fatalf("detection = %+v, want available shell", det)
	}
	if det.Version != "" {
		t.Errorf("Version = %q, want empty", det.Version)
	}
	want := []string{"/bin/sh"}
	if runtime.GOOS == "darwin" {
		want = append(want, "-l")
	}
	if !stringsEqual(det.Argv, want) {
		t.Errorf("Argv = %v, want %v", det.Argv, want)
	}
}

func stringsEqual(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}
