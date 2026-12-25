package harness

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

func fakeRunner(result execx.StreamResult, err error, stdout, stderr string) *execx.Fake {
	return &execx.Fake{
		StreamHandler: func(_ context.Context, _ execx.Request, handlers execx.StreamHandlers) (execx.StreamResult, error) {
			if handlers.Stdout != nil && stdout != "" {
				_ = handlers.Stdout([]byte(stdout))
			}
			if handlers.Stderr != nil && stderr != "" {
				_ = handlers.Stderr([]byte(stderr))
			}
			return result, err
		},
	}
}

func fakeResolver(resolved map[string]string) func(name, dir string, env []string) (string, error) {
	return func(name, _ string, _ []string) (string, error) {
		if path, ok := resolved[name]; ok {
			return path, nil
		}
		return "", fmt.Errorf("harness test: %q not found", name)
	}
}

func testDetector(t *testing.T, goos string, env []string, resolved map[string]string, runner execx.StreamRunner) *Detector {
	t.Helper()
	return newDetector(env, t.TempDir(), goos, fakeResolver(resolved), runner, time.Second)
}

func TestNewDetector(t *testing.T) {
	detector := NewDetector()
	if detector == nil {
		t.Fatal("NewDetector() returned nil")
	}
	if detector.goos != runtime.GOOS {
		t.Errorf("goos = %q, want %q", detector.goos, runtime.GOOS)
	}
	if !filepath.IsAbs(detector.dir) {
		t.Errorf("dir = %q, want absolute", detector.dir)
	}
	if _, err := os.Stat(detector.dir); err != nil {
		t.Errorf("dir %q is not usable: %v", detector.dir, err)
	}
	if detector.timeout != defaultProbeTimeout {
		t.Errorf("timeout = %v, want %v", detector.timeout, defaultProbeTimeout)
	}
	if detector.runner == nil {
		t.Error("runner is nil")
	}
	if detector.Environ() == nil {
		t.Error("Environ() returned nil")
	}
}

func TestDetectorAvailable(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "fake 1.2.3\n", "")
	detector := testDetector(t, "linux", []string{"PATH=/bin"}, map[string]string{"fake": "/bin/fake"}, fake)
	def := Definition{ID: "fake", Label: "Fake", Group: groupPrimary, Executable: "fake", LaunchArgs: []string{"--go"}}

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect error: %v", err)
	}
	if det.Status != Available || det.Reason != "" || det.Detail != "" {
		t.Fatalf("detection = %+v, want available", det)
	}
	if det.Version != "1.2.3" {
		t.Errorf("Version = %q, want 1.2.3", det.Version)
	}
	if want := []string{"/bin/fake", "--go"}; !reflect.DeepEqual(det.Argv, want) {
		t.Errorf("Argv = %v, want %v", det.Argv, want)
	}

	requests := fake.Requests()
	if len(requests) != 1 {
		t.Fatalf("probe request count = %d, want 1", len(requests))
	}
	req := requests[0]
	if want := []string{"/bin/fake", "--version"}; !reflect.DeepEqual(req.Argv, want) {
		t.Errorf("probe Argv = %v, want %v", req.Argv, want)
	}
	if req.Dir != detector.dir {
		t.Errorf("probe Dir = %q, want %q", req.Dir, detector.dir)
	}
	if req.Timeout != detector.timeout {
		t.Errorf("probe Timeout = %v, want %v", req.Timeout, detector.timeout)
	}
	if req.Env["NO_COLOR"] != "1" || req.Env["CI"] != "1" {
		t.Errorf("probe Env = %v, want NO_COLOR=1 CI=1", req.Env)
	}
}

func TestDetectorAntigravity(t *testing.T) {
	def, ok := Lookup("antigravity")
	if !ok {
		t.Fatal("antigravity missing from catalog")
	}
	if want := []string{"google", "agy"}; !reflect.DeepEqual(def.SearchAliases, want) {
		t.Errorf("SearchAliases = %v, want %v", def.SearchAliases, want)
	}
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "1.6.4\n", "")
	path := "/home/test/.local/bin/agy"
	detector := testDetector(t, "linux", nil, map[string]string{"agy": path}, fake)

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect error: %v", err)
	}
	if det.Status != Available || det.Version != "1.6.4" {
		t.Fatalf("detection = %+v, want available 1.6.4", det)
	}
	if want := []string{path}; !reflect.DeepEqual(det.Argv, want) {
		t.Errorf("Argv = %v, want %v", det.Argv, want)
	}
	requests := fake.Requests()
	if len(requests) != 1 || !reflect.DeepEqual(requests[0].Argv, []string{path, "--version"}) {
		t.Errorf("probe requests = %+v, want agy --version", requests)
	}
}

func TestDetectorAliasFallback(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "fake 1.2.3\n", "")
	detector := testDetector(t, "linux", nil, map[string]string{"alias": "/bin/alias"}, fake)
	def := Definition{ID: "fake", Label: "Fake", Executable: "canonical", Aliases: []string{"alias"}}

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect error: %v", err)
	}
	if det.Status != Available {
		t.Fatalf("detection = %+v, want available", det)
	}
	if want := []string{"/bin/alias"}; !reflect.DeepEqual(det.Argv, want) {
		t.Errorf("Argv = %v, want %v", det.Argv, want)
	}
	requests := fake.Requests()
	if len(requests) != 1 || requests[0].Argv[0] != "/bin/alias" {
		t.Errorf("probe requests = %+v, want alias path", requests)
	}
}

func TestDetectorResolvesEachNameOnce(t *testing.T) {
	calls := map[string]int{}
	resolve := func(name, _ string, _ []string) (string, error) {
		calls[name]++
		if name == "alias" {
			return "/bin/alias", nil
		}
		return "", fmt.Errorf("not found")
	}
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "fake 1.2.3\n", "")
	detector := newDetector(nil, t.TempDir(), "linux", resolve, fake, time.Second)
	def := Definition{ID: "fake", Label: "Fake", Executable: "canonical", Aliases: []string{"alias"}}

	if _, err := detector.Detect(context.Background(), def); err != nil {
		t.Fatal(err)
	}
	if calls["canonical"] != 1 || calls["alias"] != 1 {
		t.Errorf("resolve calls = %v, want canonical=1 alias=1", calls)
	}
}

func TestDetectorRequiresMissingDoesNotProbe(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "fake 1.2.3\n", "")
	detector := testDetector(t, "linux", nil, map[string]string{"fake": "/bin/fake"}, fake)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake", Requires: []string{"dep"}}

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect error: %v", err)
	}
	if det.Status != Unavailable || det.Reason != ReasonNotFound {
		t.Fatalf("detection = %+v, want unavailable/not_found", det)
	}
	if len(fake.Requests()) != 0 {
		t.Errorf("probe ran despite a missing requirement: %+v", fake.Requests())
	}
}

func TestDetectorNotFoundDoesNotProbe(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "", "")
	detector := testDetector(t, "linux", nil, nil, fake)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake"}

	det, err := detector.Detect(context.Background(), def)
	if err != nil {
		t.Fatalf("Detect error: %v", err)
	}
	if det.Status != Unavailable || det.Reason != ReasonNotFound {
		t.Fatalf("detection = %+v, want unavailable/not_found", det)
	}
	if len(fake.Requests()) != 0 {
		t.Errorf("probe ran for an unresolved executable: %+v", fake.Requests())
	}
}

func TestDetectorProbeOutcomes(t *testing.T) {
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake"}
	tests := []struct {
		name       string
		result     execx.StreamResult
		err        error
		stdout     string
		stderr     string
		wantStatus Status
		wantReason string
	}{
		{
			name: "timeout", err: &execx.TimeoutError{Timeout: time.Second},
			wantStatus: DetectionFailed, wantReason: ReasonTimeout,
		},
		{
			name: "signal", result: execx.StreamResult{Signal: os.Interrupt, ExitCode: -1},
			wantStatus: DetectionFailed, wantReason: ReasonTerminatedBySignal,
		},
		{
			name: "start not found", err: &execx.StartError{Path: "/bin/fake", Err: fs.ErrNotExist},
			wantStatus: Unavailable, wantReason: ReasonNotFound,
		},
		{
			name: "start permission", err: &execx.StartError{Path: "/bin/fake", Err: fs.ErrPermission},
			wantStatus: Unavailable, wantReason: ReasonPermissionDenied,
		},
		{
			name: "start other", err: &execx.StartError{Path: "/bin/fake", Err: errors.New("boom")},
			wantStatus: DetectionFailed, wantReason: ReasonSpawnError,
		},
		{
			name: "nonzero ambiguous", result: execx.StreamResult{ExitCode: 1}, stderr: "boom",
			wantStatus: DetectionFailed, wantReason: ReasonNonzeroExit,
		},
		{
			name: "nonzero incompatible", result: execx.StreamResult{ExitCode: 1}, stderr: "exec format error",
			wantStatus: Unavailable, wantReason: ReasonIncompatibleInstallation,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			fake := fakeRunner(tc.result, tc.err, tc.stdout, tc.stderr)
			detector := testDetector(t, "linux", nil, map[string]string{"fake": "/bin/fake"}, fake)
			det, err := detector.Detect(context.Background(), def)
			if err != nil {
				t.Fatalf("Detect error: %v", err)
			}
			if det.Status != tc.wantStatus || det.Reason != tc.wantReason {
				t.Fatalf("detection = %+v, want status %q reason %q", det, tc.wantStatus, tc.wantReason)
			}
		})
	}
}

func TestDetectorContextCancellation(t *testing.T) {
	fake := &execx.Fake{
		StreamHandler: func(context.Context, execx.Request, execx.StreamHandlers) (execx.StreamResult, error) {
			return execx.StreamResult{}, &execx.CanceledError{Cause: context.Canceled}
		},
	}
	detector := testDetector(t, "linux", nil, map[string]string{"fake": "/bin/fake"}, fake)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake"}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := detector.Detect(ctx, def)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Detect error = %v, want context.Canceled", err)
	}
}

func TestDetectorContextDeadline(t *testing.T) {
	fake := &execx.Fake{
		StreamHandler: func(context.Context, execx.Request, execx.StreamHandlers) (execx.StreamResult, error) {
			return execx.StreamResult{}, &execx.TimeoutError{Timeout: time.Second, Cause: context.DeadlineExceeded}
		},
	}
	detector := testDetector(t, "linux", nil, map[string]string{"fake": "/bin/fake"}, fake)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake"}

	ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	_, err := detector.Detect(ctx, def)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Detect error = %v, want context.DeadlineExceeded", err)
	}
}

func TestDetectorInputValidation(t *testing.T) {
	detector := testDetector(t, "linux", nil, map[string]string{"fake": "/bin/fake"}, fakeRunner(execx.StreamResult{}, nil, "", ""))
	if _, err := detector.Detect(context.Background(), Definition{}); err == nil {
		t.Error("Detect accepted an empty definition")
	}
	if _, err := detector.Detect(nil, Definition{ID: "fake", Label: "Fake", Executable: "fake"}); err == nil {
		t.Error("Detect accepted a nil context")
	}
}

func TestDetectorEnviron(t *testing.T) {
	detector := newDetector([]string{"A=1", "B=2"}, t.TempDir(), "linux", fakeResolver(nil), fakeRunner(execx.StreamResult{}, nil, "", ""), time.Second)
	env := detector.Environ()
	if want := []string{"A=1", "B=2"}; !reflect.DeepEqual(env, want) {
		t.Fatalf("Environ() = %v, want %v", env, want)
	}
	env[0] = "mutated"
	if got := detector.Environ()[0]; got != "A=1" {
		t.Errorf("Environ returned aliased storage: %q", got)
	}

	empty := newDetector(nil, t.TempDir(), "linux", fakeResolver(nil), fakeRunner(execx.StreamResult{}, nil, "", ""), time.Second).Environ()
	if empty == nil || len(empty) != 0 {
		t.Errorf("Environ() for nil env = %#v, want non-nil empty", empty)
	}
}

func TestDetectorDoesNotCache(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "fake 1.2.3\n", "")
	detector := testDetector(t, "linux", nil, map[string]string{"fake": "/bin/fake"}, fake)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake"}

	for i := 0; i < 2; i++ {
		if _, err := detector.Detect(context.Background(), def); err != nil {
			t.Fatal(err)
		}
	}
	if got := len(fake.Requests()); got != 2 {
		t.Errorf("probe request count = %d, want 2 (no cache)", got)
	}
}

func TestDetectorConcurrent(t *testing.T) {
	fake := fakeRunner(execx.StreamResult{ExitCode: 0}, nil, "fake 1.2.3\n", "")
	detector := testDetector(t, "linux", nil, map[string]string{"fake": "/bin/fake"}, fake)
	def := Definition{ID: "fake", Label: "Fake", Executable: "fake"}

	var wg sync.WaitGroup
	errs := make(chan error, 16)
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			det, err := detector.Detect(context.Background(), def)
			if err != nil {
				errs <- err
				return
			}
			if det.Status != Available {
				errs <- fmt.Errorf("status = %q", det.Status)
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
}
