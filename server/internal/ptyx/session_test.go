package ptyx

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

func newFakeSession(t *testing.T, opts ManagerOptions) (*Session, *fakeProcess) {
	t.Helper()
	if opts.Spawner == nil {
		opts.Spawner = &fakeSpawner{}
	}
	spawner, ok := opts.Spawner.(*fakeSpawner)
	if !ok {
		t.Fatalf("newFakeSession requires a *fakeSpawner, got %T", opts.Spawner)
	}
	manager := NewManager(opts)
	t.Cleanup(func() { _ = manager.Close() })
	session, err := manager.Create(Spec{
		ID:   "s1",
		Argv: []string{"helper"},
		Dir:  t.TempDir(),
		Env:  []string{},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	return session, spawner.last()
}

func eventData(t *testing.T, ch <-chan Event, want string, timeout time.Duration) string {
	t.Helper()
	var out strings.Builder
	deadline := time.After(timeout)
	for {
		select {
		case event, ok := <-ch:
			if !ok {
				t.Fatalf("events closed before %q; got %q", want, out.String())
			}
			switch event.Kind {
			case EventData:
				out.Write(event.Data)
			case EventLagged:
				t.Fatalf("unexpected lag of %d bytes before %q", event.DroppedBytes, want)
			}
			if strings.Contains(out.String(), want) {
				return out.String()
			}
		case <-deadline:
			t.Fatalf("timed out waiting for %q; got %q", want, out.String())
		}
	}
}

func TestSessionAttachSnapshotAndStream(t *testing.T) {
	session, proc := newFakeSession(t, ManagerOptions{})

	first, err := session.Attach("alice")
	if err != nil {
		t.Fatalf("Attach: %v", err)
	}
	proc.emit("one")
	eventData(t, first.Events, "one", time.Second)
	first.Detach()

	proc.emit("two")
	waitBuffered(t, session, len("onetwo"))

	second, err := session.Attach("bob")
	if err != nil {
		t.Fatalf("Attach after detach: %v", err)
	}
	snapshot := string(second.Snapshot)
	if snapshot != "onetwo" {
		t.Fatalf("snapshot = %q, want onetwo", snapshot)
	}
	if strings.Count(snapshot, "one") != 1 {
		t.Fatalf("snapshot duplicated data: %q", snapshot)
	}

	proc.emit("three")
	eventData(t, second.Events, "three", time.Second)
	second.Detach()

	if _, ok := session.ExitStatus(); ok {
		t.Fatal("ExitStatus reported an exit while the child is running")
	}
}

func TestSessionExitRetention(t *testing.T) {
	session, proc := newFakeSession(t, ManagerOptions{})
	attachment, err := session.Attach("alice")
	if err != nil {
		t.Fatalf("Attach: %v", err)
	}
	proc.emit("bye")
	waitBuffered(t, session, len("bye"))
	proc.exit(3)

	var out strings.Builder
	deadline := time.After(2 * time.Second)
	for {
		select {
		case event, ok := <-attachment.Events:
			if !ok {
				goto drained
			}
			if event.Kind == EventData {
				out.Write(event.Data)
			}
		case <-deadline:
			t.Fatalf("events did not close; got %q", out.String())
		}
	}
drained:
	if out.String() != "bye" {
		t.Fatalf("events = %q, want bye", out.String())
	}
	// Events and Done both close during finish; their close order is not
	// guaranteed, so wait for Done instead of assuming it is already closed.
	select {
	case <-attachment.Done:
	case <-time.After(time.Second):
		t.Fatal("Done is not closed after exit")
	}
	status, ok := session.ExitStatus()
	if !ok || status.Code != 3 {
		t.Fatalf("ExitStatus = %+v, %v; want code 3", status, ok)
	}
	if session.State() != StateExited {
		t.Fatalf("State = %v, want StateExited", session.State())
	}

	after, err := session.Attach("bob")
	if err != nil {
		t.Fatalf("Attach after exit: %v", err)
	}
	if string(after.Snapshot) != "bye" || after.Truncated {
		t.Fatalf("after snapshot = %q, truncated = %v", after.Snapshot, after.Truncated)
	}
	if _, ok := <-after.Events; ok {
		t.Fatal("events after exit should be closed")
	}

	if err := session.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if session.State() != StateClosed {
		t.Fatalf("State = %v, want StateClosed", session.State())
	}
	if _, err := session.Attach("carol"); !errors.Is(err, ErrSessionClosed) {
		t.Fatalf("Attach after close = %v, want ErrSessionClosed", err)
	}
}

func TestSessionInputLease(t *testing.T) {
	session, proc := newFakeSession(t, ManagerOptions{})
	attachment, err := session.Attach("alice")
	if err != nil {
		t.Fatalf("Attach: %v", err)
	}
	defer attachment.Detach()

	if err := session.AcquireInput("alice"); err != nil {
		t.Fatalf("AcquireInput(alice): %v", err)
	}
	if err := session.AcquireInput("alice"); err != nil {
		t.Fatalf("re-acquire by owner: %v", err)
	}
	if err := session.AcquireInput("bob"); !errors.Is(err, ErrInputLeaseHeld) {
		t.Fatalf("AcquireInput(bob) = %v, want ErrInputLeaseHeld", err)
	}
	if _, err := session.Write("bob", []byte("x")); !errors.Is(err, ErrInputLeaseHeld) {
		t.Fatalf("Write(bob) = %v, want ErrInputLeaseHeld", err)
	}
	if _, err := session.Write("alice", []byte("hello")); err != nil {
		t.Fatalf("Write(alice): %v", err)
	}
	select {
	case got := <-proc.writes:
		if string(got) != "hello" {
			t.Fatalf("input = %q, want hello", got)
		}
	case <-time.After(time.Second):
		t.Fatal("input was not delivered")
	}

	if err := session.TakeoverInput("bob"); err != nil {
		t.Fatalf("TakeoverInput(bob): %v", err)
	}
	if _, err := session.Write("alice", []byte("x")); !errors.Is(err, ErrInputLeaseHeld) {
		t.Fatalf("Write after takeover = %v, want ErrInputLeaseHeld", err)
	}
	if _, err := session.Write("bob", []byte("y")); err != nil {
		t.Fatalf("Write(bob) after takeover: %v", err)
	}
	session.ReleaseInput("bob")
	if err := session.AcquireInput("alice"); err != nil {
		t.Fatalf("AcquireInput after release: %v", err)
	}

	attachment.Detach()
	if err := session.AcquireInput("bob"); err != nil {
		t.Fatalf("detach did not release the lease: %v", err)
	}

	proc.exit(0)
	select {
	case <-session.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("session did not exit")
	}
	if err := session.AcquireInput("bob"); !errors.Is(err, ErrSessionExited) {
		t.Fatalf("AcquireInput after exit = %v, want ErrSessionExited", err)
	}
}

// TestSessionAttachDuringOutput attaches while the child is still producing
// data: Snapshot plus Events must reproduce the stream exactly once, with no
// gap and no duplication.
func TestSessionAttachDuringOutput(t *testing.T) {
	// The queue must hold every chunk even if the test goroutine is scheduled
	// after the producer finishes; the test asserts an exact, uncovered stream.
	session, proc := newFakeSession(t, ManagerOptions{SubscriberQueue: 256})

	var expected strings.Builder
	for i := 0; i < 200; i++ {
		expected.WriteString(fmt.Sprintf("chunk-%03d;", i))
	}
	emitted := make(chan struct{})
	go func() {
		defer close(emitted)
		for i := 0; i < 200; i++ {
			proc.emit(fmt.Sprintf("chunk-%03d;", i))
		}
		proc.exit(0)
	}()

	time.Sleep(2 * time.Millisecond)
	attachment, err := session.Attach("client")
	if err != nil {
		t.Fatalf("Attach: %v", err)
	}

	var out strings.Builder
	out.Write(attachment.Snapshot)
	deadline := time.After(5 * time.Second)
	for {
		select {
		case event, ok := <-attachment.Events:
			if !ok {
				goto finished
			}
			if event.Kind == EventLagged {
				t.Fatalf("unexpected lag of %d bytes during attach", event.DroppedBytes)
			}
			if event.Kind == EventData {
				out.Write(event.Data)
			}
		case <-deadline:
			t.Fatalf("session did not finish; output=%q", out.String())
		}
	}
finished:
	<-emitted
	if out.String() != expected.String() {
		t.Fatalf("reconstructed stream differs: got %d bytes, want %d", out.Len(), expected.Len())
	}
}

func TestSessionConcurrentAttachDetach(t *testing.T) {
	session, proc := newFakeSession(t, ManagerOptions{})

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			clientID := fmt.Sprintf("client-%d", id)
			for j := 0; j < 20; j++ {
				attachment, err := session.Attach(clientID)
				if err != nil {
					t.Errorf("Attach: %v", err)
					return
				}
				attachment.Detach()
			}
		}(i)
	}
	go func() {
		for i := 0; i < 50; i++ {
			proc.emit("x")
		}
		proc.exit(0)
	}()
	wg.Wait()
	select {
	case <-session.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("session did not exit")
	}
}

func TestSessionLagBeforeData(t *testing.T) {
	session, proc := newFakeSession(t, ManagerOptions{SubscriberQueue: 2})
	attachment, err := session.Attach("alice")
	if err != nil {
		t.Fatalf("Attach: %v", err)
	}
	defer attachment.Detach()

	proc.emit("a")
	waitBuffered(t, session, 1)
	proc.emit("bb")
	waitBuffered(t, session, 3)
	proc.emit("c")
	waitBuffered(t, session, 4)

	first, ok := nextEvent(t, attachment.Events, time.Second)
	if !ok || first.Kind != EventData || string(first.Data) != "a" {
		t.Fatalf("first event = %+v, %v; want data a", first, ok)
	}
	second, ok := nextEvent(t, attachment.Events, time.Second)
	if !ok || second.Kind != EventData || string(second.Data) != "bb" {
		t.Fatalf("second event = %+v, %v; want data bb", second, ok)
	}

	proc.emit("d")
	waitBuffered(t, session, 5)

	lag, ok := nextEvent(t, attachment.Events, time.Second)
	if !ok || lag.Kind != EventLagged || lag.DroppedBytes != 1 {
		t.Fatalf("lag event = %+v, %v; want 1 dropped byte", lag, ok)
	}
	data, ok := nextEvent(t, attachment.Events, time.Second)
	if !ok || data.Kind != EventData || string(data.Data) != "d" {
		t.Fatalf("data event = %+v, %v; want d", data, ok)
	}
}

func TestSessionReaderErrorKillsTheProcess(t *testing.T) {
	session, proc := newFakeSession(t, ManagerOptions{})
	proc.fail(errors.New("pty broke"))
	waitFor(t, 2*time.Second, func() bool { return session.State() == StateExited })

	status, ok := session.ExitStatus()
	if !ok || status.Err == nil || !strings.Contains(status.Err.Error(), "pty broke") {
		t.Fatalf("ExitStatus = %+v, %v; want the read error", status, ok)
	}
	if proc.closeCount() != 1 {
		t.Fatalf("process Close calls = %d, want 1", proc.closeCount())
	}
}

func TestSessionCloseIsIdempotent(t *testing.T) {
	session, proc := newFakeSession(t, ManagerOptions{})
	if err := session.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := session.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if session.State() != StateClosed {
		t.Fatalf("State = %v, want StateClosed", session.State())
	}
	if proc.closeCount() != 1 {
		t.Fatalf("process Close calls = %d, want 1", proc.closeCount())
	}
}

func TestSessionResize(t *testing.T) {
	session, proc := newFakeSession(t, ManagerOptions{})
	if err := session.Resize(120, 40); err != nil {
		t.Fatalf("Resize: %v", err)
	}
	if cols, rows := proc.size(); cols != 120 || rows != 40 {
		t.Fatalf("process size = %dx%d, want 120x40", cols, rows)
	}
	if cols, rows := session.Size(); cols != 120 || rows != 40 {
		t.Fatalf("session size = %dx%d, want 120x40", cols, rows)
	}
	if err := session.Resize(0, 40); !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("Resize(0,40) = %v, want ErrInvalidConfig", err)
	}

	proc.exit(0)
	select {
	case <-session.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("session did not exit")
	}
	if err := session.Resize(80, 24); !errors.Is(err, ErrSessionExited) {
		t.Fatalf("Resize after exit = %v, want ErrSessionExited", err)
	}
}
