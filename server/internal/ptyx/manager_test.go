package ptyx

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func testSpec(t *testing.T, id string) Spec {
	t.Helper()
	return Spec{ID: id, Argv: []string{"helper"}, Dir: t.TempDir(), Env: []string{}}
}

func TestManagerCreateGetListRemove(t *testing.T) {
	spawner := &fakeSpawner{}
	manager := NewManager(ManagerOptions{Spawner: spawner})
	t.Cleanup(func() { _ = manager.Close() })

	spec := testSpec(t, "one")
	spec.Cols, spec.Rows = 100, 30
	session, err := manager.Create(spec)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if got, ok := manager.Get("one"); !ok || got != session {
		t.Fatalf("Get = %v, %v; want the created session", got, ok)
	}
	if spawner.started() != 1 {
		t.Fatalf("spawner started %d processes, want 1", spawner.started())
	}

	infos := manager.List()
	if len(infos) != 1 {
		t.Fatalf("List returned %d sessions, want 1", len(infos))
	}
	info := infos[0]
	if info.ID != "one" || info.State != StateRunning || info.PID != 4242 || info.Cols != 100 || info.Rows != 30 {
		t.Fatalf("info = %+v", info)
	}

	if err := manager.Remove("one"); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if _, ok := manager.Get("one"); ok {
		t.Fatal("session is still registered after Remove")
	}
	if session.State() != StateClosed {
		t.Fatalf("State = %v, want StateClosed", session.State())
	}
	if err := manager.Remove("one"); !errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("second Remove = %v, want ErrSessionNotFound", err)
	}
}

func TestManagerDuplicateID(t *testing.T) {
	spawner := &fakeSpawner{}
	manager := NewManager(ManagerOptions{Spawner: spawner})
	t.Cleanup(func() { _ = manager.Close() })

	if _, err := manager.Create(testSpec(t, "dup")); err != nil {
		t.Fatalf("Create: %v", err)
	}
	if _, err := manager.Create(testSpec(t, "dup")); !errors.Is(err, ErrSessionExists) {
		t.Fatalf("duplicate Create = %v, want ErrSessionExists", err)
	}
	if spawner.started() != 1 {
		t.Fatalf("spawner started %d processes, want 1", spawner.started())
	}
}

func TestManagerSessionLimitEvictsExited(t *testing.T) {
	spawner := &fakeSpawner{}
	manager := NewManager(ManagerOptions{Spawner: spawner, MaxSessions: 1})
	t.Cleanup(func() { _ = manager.Close() })

	first, err := manager.Create(testSpec(t, "one"))
	if err != nil {
		t.Fatalf("Create one: %v", err)
	}
	if _, err := manager.Create(testSpec(t, "two")); !errors.Is(err, ErrSessionLimit) {
		t.Fatalf("Create at limit = %v, want ErrSessionLimit", err)
	}

	spawner.procs[0].exit(0)
	select {
	case <-first.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("first session did not exit")
	}

	second, err := manager.Create(testSpec(t, "two"))
	if err != nil {
		t.Fatalf("Create after exit: %v", err)
	}
	if _, ok := manager.Get("one"); ok {
		t.Fatal("exited session was not evicted")
	}
	if first.State() != StateClosed {
		t.Fatalf("evicted state = %v, want StateClosed", first.State())
	}
	if _, ok := manager.Get("two"); !ok || second == nil {
		t.Fatal("new session was not registered")
	}
	if spawner.started() != 2 {
		t.Fatalf("spawner started %d processes, want 2", spawner.started())
	}
}

func TestManagerSpawnErrorLeavesNoSession(t *testing.T) {
	spawner := &fakeSpawner{err: errors.New("boom")}
	manager := NewManager(ManagerOptions{Spawner: spawner})
	t.Cleanup(func() { _ = manager.Close() })

	if _, err := manager.Create(testSpec(t, "one")); err == nil || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("Create err = %v, want boom", err)
	}
	if _, ok := manager.Get("one"); ok {
		t.Fatal("failed create left a session")
	}
	if len(manager.List()) != 0 {
		t.Fatal("failed create left a list entry")
	}
}

func TestManagerClose(t *testing.T) {
	spawner := &fakeSpawner{}
	manager := NewManager(ManagerOptions{Spawner: spawner})
	first, err := manager.Create(testSpec(t, "one"))
	if err != nil {
		t.Fatalf("Create one: %v", err)
	}
	second, err := manager.Create(testSpec(t, "two"))
	if err != nil {
		t.Fatalf("Create two: %v", err)
	}

	if err := manager.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := manager.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if first.State() != StateClosed || second.State() != StateClosed {
		t.Fatalf("states = %v, %v; want closed", first.State(), second.State())
	}
	if len(manager.List()) != 0 {
		t.Fatal("sessions remain after Close")
	}
	if _, err := manager.Create(testSpec(t, "three")); !errors.Is(err, ErrManagerClosed) {
		t.Fatalf("Create after Close = %v, want ErrManagerClosed", err)
	}
}

func TestManagerValidatesSpec(t *testing.T) {
	spawner := &fakeSpawner{}
	manager := NewManager(ManagerOptions{Spawner: spawner})
	t.Cleanup(func() { _ = manager.Close() })
	dir := t.TempDir()

	tests := []struct {
		name string
		spec Spec
	}{
		{"empty id", Spec{Argv: []string{"helper"}, Dir: dir, Env: []string{}}},
		{"long id", Spec{ID: strings.Repeat("x", 129), Argv: []string{"helper"}, Dir: dir, Env: []string{}}},
		{"nul id", Spec{ID: "a\x00b", Argv: []string{"helper"}, Dir: dir, Env: []string{}}},
		{"relative dir", Spec{ID: "ok", Argv: []string{"helper"}, Dir: "relative", Env: []string{}}},
		{"negative scrollback", Spec{ID: "ok", Argv: []string{"helper"}, Dir: dir, Env: []string{}, ScrollbackBytes: -1}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := manager.Create(tc.spec); !errors.Is(err, ErrInvalidConfig) {
				t.Fatalf("Create = %v, want ErrInvalidConfig", err)
			}
		})
	}
	if spawner.started() != 0 {
		t.Fatalf("spawner started %d processes for invalid specs", spawner.started())
	}
}

func TestManagerPassesNormalizedConfigToSpawner(t *testing.T) {
	spawner := &fakeSpawner{}
	manager := NewManager(ManagerOptions{Spawner: spawner, ScrollbackBytes: 1024})
	t.Cleanup(func() { _ = manager.Close() })

	spec := testSpec(t, "one")
	spec.Cols = 120
	if _, err := manager.Create(spec); err != nil {
		t.Fatalf("Create: %v", err)
	}
	cfg := spawner.configs[0]
	if cfg.Cols != 120 || cfg.Rows != defaultRows {
		t.Fatalf("config size = %dx%d, want 120x%d", cfg.Cols, cfg.Rows, defaultRows)
	}
	if len(spawner.configs[0].Argv) != 1 || spawner.configs[0].Argv[0] != "helper" {
		t.Fatalf("config argv = %v", spawner.configs[0].Argv)
	}
	// normalizeConfig adds TERM on Unix; the spawner sees the normalized env.
	if spawner.configs[0].Env == nil {
		t.Fatal("spawner received a nil environment")
	}
}
