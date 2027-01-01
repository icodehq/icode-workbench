package session

import (
	"context"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/approval"
)

func processFinished(proc *fakeProcess) bool {
	proc.mu.Lock()
	defer proc.mu.Unlock()
	return proc.finished
}

func waitTerminalRow(t *testing.T, env *testEnv, sessionID string, state State) Snapshot {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		snapshot, err := env.service.Get(context.Background(), sessionID)
		if err == nil && snapshot.State == state {
			return snapshot
		}
		if time.Now().After(deadline) {
			t.Fatalf("session %s did not reach %s: %+v err=%v", sessionID, state, snapshot, err)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// Stopping a terminal clears its runtime and reaps the child process; the
// exited pty remains attachable for scrollback until Remove releases it.
func TestTerminalStopClearsRuntimeAndStopsProcess(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, proc := createTestSession(t, env, spawner)
	if rt := env.service.runtimeFor(snapshot.ID); rt == nil || rt.pty == nil {
		t.Fatalf("runtime after launch = %+v", rt)
	}

	stopped, err := env.service.Stop(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if stopped.State != StateExited || !stopped.ExitRequested {
		t.Fatalf("stopped = %+v", stopped)
	}
	if !processFinished(proc) {
		t.Fatal("terminal process still running after stop")
	}
	if rt := env.service.runtimeFor(snapshot.ID); rt != nil {
		t.Fatalf("runtime still registered after stop: %+v", rt)
	}
	if _, err := env.service.Attach(context.Background(), snapshot.ID, "after-stop"); err != nil {
		t.Fatalf("attach scrollback after stop: %v", err)
	}
	if _, err := env.service.Remove(context.Background(), snapshot.ID); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if sessions := env.service.pty.List(); len(sessions) != 0 {
		t.Fatalf("pty sessions after remove = %+v", sessions)
	}
}

// A terminal that exits on its own finalizes the row and clears the runtime;
// the retained pty session is released on Remove.
func TestTerminalNaturalExitClearsRuntime(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, proc := createTestSession(t, env, spawner)
	proc.exit(0)
	waitTerminalRow(t, env, snapshot.ID, StateExited)
	waitFor(t, "terminal runtime cleared after exit", func() bool {
		return env.service.runtimeFor(snapshot.ID) == nil
	})
	if _, err := env.service.Attach(context.Background(), snapshot.ID, "after-exit"); err != nil {
		t.Fatalf("attach scrollback after exit: %v", err)
	}
	if _, err := env.service.Remove(context.Background(), snapshot.ID); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if sessions := env.service.pty.List(); len(sessions) != 0 {
		t.Fatalf("pty sessions after remove = %+v", sessions)
	}
}

// Restarting a terminal removes the previous exited pty session instead of
// leaking it alongside the new incarnation.
func TestTerminalRelaunchRemovesOldPty(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	snapshot, _ := createTestSession(t, env, spawner)
	if _, err := env.service.Stop(context.Background(), snapshot.ID); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if rt := env.service.runtimeFor(snapshot.ID); rt != nil {
		t.Fatalf("runtime still registered after stop: %+v", rt)
	}
	restarted, err := env.service.Restart(context.Background(), snapshot.ID)
	if err != nil {
		t.Fatalf("Restart: %v", err)
	}
	if restarted.Session.State != StateLive || restarted.Session.IncarnationID == snapshot.IncarnationID {
		t.Fatalf("restarted = %+v", restarted.Session)
	}
	sessions := env.service.pty.List()
	if len(sessions) != 1 || sessions[0].ID != restarted.Session.IncarnationID {
		t.Fatalf("pty sessions after restart = %+v", sessions)
	}
}

// A plain shell goes through the same terminal cleanup.
func TestShellStopClearsRuntimeAndStopsProcess(t *testing.T) {
	spawner := &fakeSpawner{}
	env := newClaudeEnv(t, spawner)
	t.Setenv("SHELL", fakeShellFile(t))
	created, err := env.service.Create(context.Background(), CreateRequest{
		WorktreeID: env.target.ID, Harness: ShellHarness, ApprovalMode: approval.ModeDefault,
	})
	if err != nil {
		t.Fatalf("Create shell: %v", err)
	}
	proc, _ := spawner.last()
	if proc == nil {
		t.Fatal("no fake shell process")
	}
	if rt := env.service.runtimeFor(created.Session.ID); rt == nil {
		t.Fatal("shell runtime missing after launch")
	}
	stopped, err := env.service.Stop(context.Background(), created.Session.ID)
	if err != nil {
		t.Fatalf("Stop shell: %v", err)
	}
	if stopped.State != StateExited || !stopped.ExitRequested {
		t.Fatalf("stopped shell = %+v", stopped)
	}
	if !processFinished(proc) {
		t.Fatal("shell process still running after stop")
	}
	if rt := env.service.runtimeFor(created.Session.ID); rt != nil {
		t.Fatalf("shell runtime still registered after stop: %+v", rt)
	}
	if _, err := env.service.Remove(context.Background(), created.Session.ID); err != nil {
		t.Fatalf("Remove shell: %v", err)
	}
	if sessions := env.service.pty.List(); len(sessions) != 0 {
		t.Fatalf("shell pty sessions after remove = %+v", sessions)
	}
}
