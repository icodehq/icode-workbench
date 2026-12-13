package ptyx

import (
	"strings"
	"testing"
	"time"
)

// TestSessionTerminateRetainsScrollback verifies that Terminate reaps the
// child without closing the session.
func TestSessionTerminateRetainsScrollback(t *testing.T) {
	manager := NewManager(ManagerOptions{})
	t.Cleanup(func() { _ = manager.Close() })
	session, err := manager.Create(Spec{
		ID:   "terminate",
		Argv: helperArgv(t, "sleep", "60s"),
		Dir:  t.TempDir(),
		Env:  helperEnv(),
		Cols: 80,
		Rows: 24,
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if err := session.Terminate(); err != nil {
		t.Fatalf("Terminate: %v", err)
	}
	if state := session.State(); state != StateExited {
		t.Fatalf("state = %v, want exited", state)
	}
	status, ok := session.ExitStatus()
	if !ok || !status.Requested {
		t.Fatalf("ExitStatus = %+v, %v; want requested", status, ok)
	}
	attachment, err := session.Attach("after-terminate")
	if err != nil {
		t.Fatalf("Attach after Terminate: %v", err)
	}
	select {
	case _, open := <-attachment.Events:
		if open {
			t.Fatal("events still open after Terminate")
		}
	case <-time.After(time.Second):
		t.Fatal("events did not close")
	}
	// Done may close just after Events; wait instead of assuming it is
	// already closed.
	select {
	case <-attachment.Done:
	case <-time.After(time.Second):
		t.Fatal("Done is not closed")
	}
	if err := session.Close(); err != nil {
		t.Fatalf("Close after Terminate: %v", err)
	}
	if state := session.State(); state != StateClosed {
		t.Fatalf("state after Close = %v, want closed", state)
	}
	if _, err := session.Attach("after-close"); err == nil {
		t.Fatal("Attach after Close succeeded")
	}
}

func TestSessionTerminateIdempotentAfterExit(t *testing.T) {
	manager := NewManager(ManagerOptions{})
	t.Cleanup(func() { _ = manager.Close() })
	session, err := manager.Create(Spec{
		ID:   "terminate-natural",
		Argv: helperArgv(t, "exit", "0"),
		Dir:  t.TempDir(),
		Env:  helperEnv(),
		Cols: 80,
		Rows: 24,
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	select {
	case <-session.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("session did not exit")
	}
	if err := session.Terminate(); err != nil {
		t.Fatalf("Terminate after natural exit: %v", err)
	}
	if err := session.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := session.Terminate(); err != nil {
		t.Fatalf("Terminate after Close: %v", err)
	}
}

// TestSessionRealPTY exercises the session monitor against a real terminal on
// every platform: the snapshot plus events must contain the final output and
// exit status, including the Windows drain/close sequence.
func TestSessionRealPTY(t *testing.T) {
	manager := NewManager(ManagerOptions{})
	t.Cleanup(func() { _ = manager.Close() })

	session, err := manager.Create(Spec{
		ID:   "real",
		Argv: helperArgv(t, "final", "session-marker"),
		Dir:  t.TempDir(),
		Env:  helperEnv(),
		Cols: 80,
		Rows: 24,
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	attachment, err := session.Attach("client")
	if err != nil {
		t.Fatalf("Attach: %v", err)
	}

	var out strings.Builder
	out.Write(attachment.Snapshot)
	deadline := time.After(10 * time.Second)
	for {
		select {
		case event, ok := <-attachment.Events:
			if !ok {
				goto finished
			}
			if event.Kind == EventData {
				out.Write(event.Data)
			}
		case <-deadline:
			t.Fatalf("session did not finish; output=%q", out.String())
		}
	}
finished:
	if !strings.Contains(out.String(), "session-marker") {
		t.Fatalf("output = %q, want session-marker", out.String())
	}
	// Events and Done both close during finish; their close order is not
	// guaranteed, so wait for Done instead of assuming it is already closed.
	select {
	case <-attachment.Done:
	case <-time.After(time.Second):
		t.Fatal("Done is not closed")
	}
	status, ok := session.ExitStatus()
	if !ok || status.Code != 0 {
		t.Fatalf("ExitStatus = %+v, %v; want code 0", status, ok)
	}
	if err := manager.Remove("real"); err != nil {
		t.Fatalf("Remove: %v", err)
	}
}
