package host

import (
	"context"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func TestOperationRegistryLifecycle(t *testing.T) {
	registry := newOperationRegistry()
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	registry.now = func() time.Time { return now }
	streamID := protocol.NewStreamID()

	op, err := registry.add(streamID, "init", "repo_1")
	if err != nil {
		t.Fatal(err)
	}
	if op.operation != "init" || op.state != repoOperationRunning {
		t.Fatalf("op=%+v", op)
	}
	if _, err := registry.add(streamID, "init", "repo_1"); err == nil {
		t.Fatal("duplicate stream ID was accepted")
	}
	if _, err := registry.add(protocol.NewStreamID(), "bad", "repo_1"); err != nil {
		t.Fatal(err)
	}

	cancelled := false
	registry.setCancel(streamID, func() { cancelled = true })
	registry.cancelMonitor(streamID)
	if !cancelled {
		t.Fatal("cancel monitor did not run")
	}

	status := &protocol.RepoOperationStatus{
		StreamID: streamID, Operation: "init", State: repoOperationDone,
	}
	if !registry.finish(streamID, status) {
		t.Fatal("first finish was rejected")
	}
	if registry.finish(streamID, status) {
		t.Fatal("second finish was accepted")
	}
	got, ok := registry.get(streamID)
	if !ok || got.status == nil || got.status.State != repoOperationDone {
		t.Fatalf("status=%+v ok=%v", got, ok)
	}

	now = now.Add(repoOperationTTL + time.Minute)
	registry.sweepLocked()
	if _, ok := registry.get(streamID); ok {
		t.Fatal("terminal operation was not swept")
	}
}

func TestOperationRegistryLimitsConcurrentInits(t *testing.T) {
	registry := newOperationRegistry()
	for i := 0; i < maxRepoOperations; i++ {
		if _, err := registry.add(protocol.NewStreamID(), "init", "repo"); err != nil {
			t.Fatalf("add %d: %v", i, err)
		}
	}
	if _, err := registry.add(protocol.NewStreamID(), "init", "repo"); err == nil {
		t.Fatal("concurrency limit was not enforced")
	}
	first := registry.ops
	for id := range first {
		registry.finish(id, &protocol.RepoOperationStatus{State: repoOperationDone, StreamID: id})
	}
	if _, err := registry.add(protocol.NewStreamID(), "init", "repo"); err != nil {
		t.Fatalf("add after finishing: %v", err)
	}
}

func TestOperationRegistryCancelAll(t *testing.T) {
	registry := newOperationRegistry()
	var count int
	for i := 0; i < 2; i++ {
		id := protocol.NewStreamID()
		if _, err := registry.add(id, "init", "repo"); err != nil {
			t.Fatal(err)
		}
		registry.setCancel(id, func() { count++ })
	}
	registry.cancelAll()
	if count != 2 {
		t.Fatalf("cancelled %d monitors", count)
	}
	_ = context.Background()
}
