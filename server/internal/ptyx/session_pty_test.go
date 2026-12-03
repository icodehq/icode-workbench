package ptyx

import (
	"strings"
	"testing"
	"time"
)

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
