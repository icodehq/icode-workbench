package gitx

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/execx"
)

func TestCommandContractEnv(t *testing.T) {
	var requests []execx.Request
	var mu sync.Mutex
	fake := &execx.Fake{Handler: func(_ context.Context, req execx.Request) (execx.Result, error) {
		mu.Lock()
		requests = append(requests, req)
		mu.Unlock()
		if len(req.Argv) > 1 && req.Argv[len(req.Argv)-1] == "--version" {
			return execx.Result{Stdout: "git version 2.43.0\n"}, nil
		}
		return execx.Result{Stdout: "origin\thttps://alice:secret@example.com/o/r.git (fetch)\norigin\thttps://alice:secret@example.com/o/r.git (push)\n"}, nil
	}}
	engine, err := New(fake, Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	repo := &Repository{engine: engine, commonDir: "/repo/.git", root: t.TempDir(), queue: newKeyedQueue()}

	remotes, err := repo.Remotes(context.Background())
	if err != nil {
		t.Fatalf("Remotes: %v", err)
	}
	if len(remotes) != 1 || remotes[0].Name != "origin" {
		t.Fatalf("remotes = %+v", remotes)
	}
	if strings.Contains(remotes[0].Redacted().FetchURL, "secret") {
		t.Fatalf("redaction failed: %q", remotes[0].Redacted().FetchURL)
	}

	mu.Lock()
	observeRequest := requests[len(requests)-1]
	mu.Unlock()
	observeEnv := observeRequest.Env
	if observeEnv["GIT_TERMINAL_PROMPT"] != "0" || observeEnv["GIT_LITERAL_PATHSPECS"] != "1" {
		t.Fatalf("observe env = %+v", observeEnv)
	}
	if observeEnv["GIT_OPTIONAL_LOCKS"] != "0" {
		t.Fatalf("observe env missing GIT_OPTIONAL_LOCKS=0: %+v", observeEnv)
	}
	if !containsString(observeRequest.UnsetEnv, "GIT_DIR") || !containsString(observeRequest.UnsetEnv, "GIT_CONFIG_COUNT") {
		t.Fatalf("UnsetEnv = %+v", observeRequest.UnsetEnv)
	}
	if observeRequest.Argv[0] != "git" || len(observeRequest.Argv) < 4 || observeRequest.Argv[1] != "-c" {
		t.Fatalf("argv = %+v", observeRequest.Argv)
	}

	mu.Lock()
	requests = nil
	mu.Unlock()
	if err := repo.UpdateRef(context.Background(), UpdateRefInput{
		Ref: "refs/heads/test", NewOID: "0123456789012345678901234567890123456789",
	}); err != nil {
		t.Fatalf("UpdateRef: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	var mutation *execx.Request
	for i := range requests {
		if containsString(requests[i].Argv, "update-ref") {
			mutation = &requests[i]
			break
		}
	}
	if mutation == nil {
		t.Fatal("update-ref request was not captured")
	}
	if _, ok := mutation.Env["GIT_OPTIONAL_LOCKS"]; ok {
		t.Fatalf("mutation env unexpectedly has GIT_OPTIONAL_LOCKS: %+v", mutation.Env)
	}
}

func TestIndexLockRetryAndExhaustion(t *testing.T) {
	var calls int
	handler := func(_ context.Context, req execx.Request) (execx.Result, error) {
		if len(req.Argv) > 1 && req.Argv[len(req.Argv)-1] == "--version" {
			return execx.Result{Stdout: "git version 2.43.0\n"}, nil
		}
		calls++
		return execx.Result{
			ExitCode:   128,
			StderrTail: "fatal: Unable to create '/repo/.git/index.lock': File exists.",
		}, nil
	}
	engine, err := New(&execx.Fake{Handler: handler}, Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	repo := &Repository{engine: engine, commonDir: "/repo/.git", root: t.TempDir(), queue: newKeyedQueue()}
	err = repo.UpdateRef(context.Background(), UpdateRefInput{
		Ref: "refs/heads/x", NewOID: "0123456789012345678901234567890123456789",
	})
	if !errors.Is(err, ErrIndexLocked) {
		t.Fatalf("err = %v, want ErrIndexLocked", err)
	}
	if calls != len(indexLockBackoffs)+1 {
		t.Fatalf("calls = %d, want %d", calls, len(indexLockBackoffs)+1)
	}

	calls = 0
	recovering := func(_ context.Context, req execx.Request) (execx.Result, error) {
		if len(req.Argv) > 1 && req.Argv[len(req.Argv)-1] == "--version" {
			return execx.Result{Stdout: "git version 2.43.0\n"}, nil
		}
		calls++
		if calls == 1 {
			return execx.Result{ExitCode: 128, StderrTail: "index.lock busy"}, nil
		}
		return execx.Result{}, nil
	}
	engine, err = New(&execx.Fake{Handler: recovering}, Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	repo = &Repository{engine: engine, commonDir: "/repo/.git", root: t.TempDir(), queue: newKeyedQueue()}
	if err := repo.UpdateRef(context.Background(), UpdateRefInput{
		Ref: "refs/heads/x", NewOID: "0123456789012345678901234567890123456789",
	}); err != nil {
		t.Fatalf("retry did not recover: %v", err)
	}
	if calls != 2 {
		t.Fatalf("calls = %d, want 2", calls)
	}
}

func TestAmbiguousMutation(t *testing.T) {
	fake := &execx.Fake{Handler: func(_ context.Context, req execx.Request) (execx.Result, error) {
		if len(req.Argv) > 1 && req.Argv[len(req.Argv)-1] == "--version" {
			return execx.Result{Stdout: "git version 2.43.0\n"}, nil
		}
		return execx.Result{}, execx.ErrTimeout
	}}
	engine, err := New(fake, Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	repo := &Repository{engine: engine, commonDir: "/repo/.git", root: t.TempDir(), queue: newKeyedQueue()}
	err = repo.UpdateRef(context.Background(), UpdateRefInput{
		Ref: "refs/heads/x", NewOID: "0123456789012345678901234567890123456789",
	})
	if !errors.Is(err, ErrAmbiguousMutation) || !errors.Is(err, execx.ErrTimeout) {
		t.Fatalf("err = %v, want ErrAmbiguousMutation + execx.ErrTimeout", err)
	}
}

func TestWithLongPaths(t *testing.T) {
	fake := &execx.Fake{}
	windows, err := New(fake, Options{Platform: "windows", ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	cmd := windows.withLongPaths(windows.cmd(ClassRef, "worktree add", "worktree", "add"))
	if len(cmd.args) < 2 || cmd.args[0] != "-c" || cmd.args[1] != "core.longpaths=true" {
		t.Fatalf("windows args = %+v", cmd.args)
	}
	linux, err := New(fake, Options{Platform: "linux", ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	cmd = linux.withLongPaths(linux.cmd(ClassRef, "worktree add", "worktree", "add"))
	for i := 0; i+1 < len(cmd.args); i++ {
		if cmd.args[i] == "-c" && cmd.args[i+1] == "core.longpaths=true" {
			t.Fatalf("linux args unexpectedly include longpaths: %+v", cmd.args)
		}
	}
}

func TestVersionFloor(t *testing.T) {
	fake := &execx.Fake{Handler: func(context.Context, execx.Request) (execx.Result, error) {
		return execx.Result{Stdout: "git version 2.24.0\n"}, nil
	}}
	engine, err := New(fake, Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if _, err := engine.Version(context.Background()); !errors.Is(err, ErrUnsupportedGit) {
		t.Fatalf("Version err = %v, want ErrUnsupportedGit", err)
	}
}

func TestRepairVersionGate(t *testing.T) {
	fake := &execx.Fake{Handler: func(context.Context, execx.Request) (execx.Result, error) {
		return execx.Result{Stdout: "git version 2.29.0\n"}, nil
	}}
	engine, err := New(fake, Options{ProbeDir: t.TempDir()})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	repo := &Repository{engine: engine, commonDir: "/repo/.git", root: t.TempDir(), queue: newKeyedQueue()}
	if err := repo.RepairWorktree(context.Background(), t.TempDir()); !errors.Is(err, ErrUnsupportedGit) {
		t.Fatalf("RepairWorktree err = %v, want ErrUnsupportedGit", err)
	}
}

func TestTimeoutClasses(t *testing.T) {
	fake := &execx.Fake{}
	engine, err := New(fake, Options{
		ProbeDir:       t.TempDir(),
		ReadTimeout:    2 * time.Second,
		MutateTimeout:  3 * time.Second,
		NetworkTimeout: 4 * time.Second,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if got := engine.timeoutFor(ClassObserve); got != 2*time.Second {
		t.Fatalf("observe timeout = %s", got)
	}
	if got := engine.timeoutFor(ClassMutate); got != 3*time.Second {
		t.Fatalf("mutate timeout = %s", got)
	}
	if got := engine.timeoutFor(ClassNetwork); got != 4*time.Second {
		t.Fatalf("network timeout = %s", got)
	}
}

func TestKeyedQueueSerializesAndCancels(t *testing.T) {
	queue := newKeyedQueue()
	var concurrent int32
	var maxConcurrent int32
	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			release, err := queue.acquire(context.Background(), "k")
			if err != nil {
				t.Errorf("acquire: %v", err)
				return
			}
			defer release()
			current := atomic.AddInt32(&concurrent, 1)
			for {
				previous := atomic.LoadInt32(&maxConcurrent)
				if current <= previous || atomic.CompareAndSwapInt32(&maxConcurrent, previous, current) {
					break
				}
			}
			time.Sleep(2 * time.Millisecond)
			atomic.AddInt32(&concurrent, -1)
		}()
	}
	wg.Wait()
	if maxConcurrent != 1 {
		t.Fatalf("max concurrency = %d, want 1", maxConcurrent)
	}

	release, err := queue.acquire(context.Background(), "cancel")
	if err != nil {
		t.Fatalf("acquire: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := queue.acquire(ctx, "cancel"); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled acquire err = %v", err)
	}
	release()
	release2, err := queue.acquire(context.Background(), "cancel")
	if err != nil {
		t.Fatalf("acquire after cancel: %v", err)
	}
	release2()
}
