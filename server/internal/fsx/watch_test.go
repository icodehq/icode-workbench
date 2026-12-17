package fsx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func waitBatch(t *testing.T, sub *Subscription, timeout time.Duration) ChangeBatch {
	t.Helper()
	select {
	case batch, ok := <-sub.Events():
		if !ok {
			t.Fatalf("events closed; err=%v", sub.Err())
		}
		return batch
	case <-time.After(timeout):
		t.Fatalf("timed out waiting for a batch; err=%v", sub.Err())
		return ChangeBatch{}
	}
}

func waitForPath(t *testing.T, sub *Subscription, want string, timeout time.Duration) ChangeBatch {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case batch, ok := <-sub.Events():
			if !ok {
				t.Fatalf("events closed before %q; err=%v", want, sub.Err())
			}
			if batch.Rescan {
				continue
			}
			for _, path := range batch.Paths {
				if path == want {
					return batch
				}
			}
		case <-deadline:
			t.Fatalf("timed out waiting for %q; err=%v", want, sub.Err())
		}
	}
}

func pollOptions() Options {
	return Options{
		WatchMode:    WatchPoll,
		Debounce:     50 * time.Millisecond,
		PollInterval: 100 * time.Millisecond,
	}
}

func TestWatchInitialRescanAndPollEvents(t *testing.T) {
	workspace, root := newTestWorkspace(t, pollOptions())
	sub, err := workspace.Watch(WatchOptions{Mode: WatchPoll, Debounce: 50 * time.Millisecond, PollInterval: 100 * time.Millisecond})
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	first := waitBatch(t, sub, 2*time.Second)
	if !first.Rescan {
		t.Fatalf("first batch = %+v, want Rescan", first)
	}
	mustWrite(t, root, "new.txt", "x")
	waitForPath(t, sub, "new.txt", 3*time.Second)
	if err := sub.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, ok := <-sub.Events(); ok {
		t.Fatal("events channel should be closed")
	}
	if err := sub.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if _, err := sub.UpdateRoots([]string{""}); !errors.Is(err, ErrSubscriptionClosed) {
		t.Fatalf("UpdateRoots after close = %v", err)
	}
}

func TestWatchUpdateRoots(t *testing.T) {
	workspace, root := newTestWorkspace(t, pollOptions())
	if err := os.Mkdir(filepath.Join(root, "src"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	sub, err := workspace.Watch(WatchOptions{Mode: WatchPoll, Debounce: 50 * time.Millisecond, PollInterval: 100 * time.Millisecond})
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	waitBatch(t, sub, 2*time.Second)
	update, err := sub.UpdateRoots([]string{"", "src"})
	if err != nil {
		t.Fatalf("UpdateRoots: %v", err)
	}
	if update.Bound != 2 {
		t.Fatalf("RootUpdate = %+v", update)
	}
	batch := waitBatch(t, sub, 2*time.Second)
	if !batch.Rescan {
		t.Fatalf("update batch = %+v, want Rescan", batch)
	}
	mustWrite(t, root, "src/a.txt", "x")
	waitForPath(t, sub, "src/a.txt", 3*time.Second)
}

func TestWatchIgnoresSkipDirs(t *testing.T) {
	workspace, root := newTestWorkspace(t, pollOptions())
	sub, err := workspace.Watch(WatchOptions{Mode: WatchPoll, Debounce: 50 * time.Millisecond, PollInterval: 100 * time.Millisecond})
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	waitBatch(t, sub, 2*time.Second)
	mustWrite(t, root, "node_modules/a.js", "x")
	select {
	case batch := <-sub.Events():
		if !batch.Rescan {
			t.Fatalf("unexpected non-skip event: %+v", batch)
		}
	case <-time.After(600 * time.Millisecond):
	}
}

func TestWatchSharedRoots(t *testing.T) {
	workspace, root := newTestWorkspace(t, pollOptions())
	first, err := workspace.Watch(WatchOptions{Mode: WatchPoll, Debounce: 50 * time.Millisecond, PollInterval: 100 * time.Millisecond})
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	second, err := workspace.Watch(WatchOptions{Mode: WatchPoll, Debounce: 50 * time.Millisecond, PollInterval: 100 * time.Millisecond})
	if err != nil {
		t.Fatalf("second Watch: %v", err)
	}
	waitBatch(t, first, 2*time.Second)
	waitBatch(t, second, 2*time.Second)
	mustWrite(t, root, "shared.txt", "x")
	waitForPath(t, first, "shared.txt", 3*time.Second)
	waitForPath(t, second, "shared.txt", 3*time.Second)
	if err := first.Close(); err != nil {
		t.Fatalf("first Close: %v", err)
	}
	mustWrite(t, root, "after.txt", "x")
	waitForPath(t, second, "after.txt", 3*time.Second)
}

func TestWatchUpdateRootsDroppedAndMissing(t *testing.T) {
	workspace, root := newTestWorkspace(t, pollOptions())
	if err := os.Mkdir(filepath.Join(root, "node_modules"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	sub, err := workspace.Watch(WatchOptions{Mode: WatchPoll, Debounce: 50 * time.Millisecond, PollInterval: 100 * time.Millisecond})
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	waitBatch(t, sub, 2*time.Second)
	update, err := sub.UpdateRoots([]string{"node_modules", "missing"})
	if err != nil {
		t.Fatalf("UpdateRoots: %v", err)
	}
	if update.Bound != 0 || !containsName(update.Dropped, "node_modules") || !containsName(update.Missing, "missing") {
		t.Fatalf("RootUpdate = %+v", update)
	}
	if err := sub.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
}

func TestWatchGitignoreInvalidation(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{
		WatchMode:    WatchPoll,
		Debounce:     50 * time.Millisecond,
		PollInterval: 100 * time.Millisecond,
		Ignore:       IgnoreConfig{RespectGitignore: true},
	})
	mustWrite(t, root, ".gitignore", "*.log\n")
	mustWrite(t, root, "a.log", "x")
	sub, err := workspace.Watch(WatchOptions{Mode: WatchPoll, Debounce: 50 * time.Millisecond, PollInterval: 100 * time.Millisecond})
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	waitBatch(t, sub, 2*time.Second)

	if _, err := workspace.Write(context.Background(), ".gitignore", []byte("*.txt\n"), WriteOptions{}); err != nil {
		t.Fatalf("rewrite .gitignore: %v", err)
	}
	deadline := time.After(3 * time.Second)
	for {
		select {
		case batch, ok := <-sub.Events():
			if !ok {
				t.Fatalf("events closed; err=%v", sub.Err())
			}
			if batch.Rescan {
				goto rescan
			}
		case <-deadline:
			t.Fatal("timed out waiting for the ignore-change rescan")
		}
	}
rescan:
	mustWrite(t, root, "b.log", "x")
	waitForPath(t, sub, "b.log", 3*time.Second)
}

func TestWatchNative(t *testing.T) {
	if runtime.GOOS == "darwin" {
		t.Skip("Auto polls on macOS; native is budgeted")
	}
	workspace, root := newTestWorkspace(t, Options{WatchMode: WatchNative, Debounce: 50 * time.Millisecond})
	sub, err := workspace.Watch(WatchOptions{Mode: WatchNative, Debounce: 50 * time.Millisecond})
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	if sub.Mode() != WatchNative {
		t.Fatalf("Mode = %v", sub.Mode())
	}
	first := waitBatch(t, sub, 2*time.Second)
	if !first.Rescan {
		t.Fatalf("first batch = %+v", first)
	}
	mustWrite(t, root, "native.txt", "x")
	waitForPath(t, sub, "native.txt", 5*time.Second)
	if err := workspace.Remove(context.Background(), "native.txt", RemoveOptions{}); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	waitForPath(t, sub, "native.txt", 5*time.Second)
}

func TestWatchExplicitIgnoredRootStaysLive(t *testing.T) {
	workspace, root := newTestWorkspace(t, Options{
		WatchMode:    WatchPoll,
		Debounce:     50 * time.Millisecond,
		PollInterval: 100 * time.Millisecond,
		Ignore:       IgnoreConfig{RespectGitignore: true},
	})
	if err := os.WriteFile(filepath.Join(root, ".gitignore"), []byte("coverage/\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "coverage"), 0o755); err != nil {
		t.Fatal(err)
	}
	sub, err := workspace.Watch(WatchOptions{Mode: WatchPoll, Debounce: 50 * time.Millisecond, PollInterval: 100 * time.Millisecond})
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	first := waitBatch(t, sub, 2*time.Second)
	if !first.Rescan {
		t.Fatalf("first batch = %+v, want Rescan", first)
	}
	// The default root still hides ignored paths.
	mustWrite(t, root, "coverage/hidden.txt", "x")
	select {
	case batch := <-sub.Events():
		if !batch.Rescan {
			t.Fatalf("ignored path under root should be filtered: %+v", batch)
		}
	case <-time.After(600 * time.Millisecond):
	}
	// An explicitly expanded ignored directory must stay live.
	update, err := sub.UpdateRoots([]string{"", "coverage"})
	if err != nil {
		t.Fatalf("UpdateRoots: %v", err)
	}
	if update.Bound != 2 || containsName(update.Dropped, "coverage") {
		t.Fatalf("RootUpdate = %+v", update)
	}
	rescan := waitBatch(t, sub, 2*time.Second)
	if !rescan.Rescan {
		t.Fatalf("update batch = %+v, want Rescan", rescan)
	}
	mustWrite(t, root, "coverage/live.txt", "x")
	waitForPath(t, sub, "coverage/live.txt", 3*time.Second)
}
