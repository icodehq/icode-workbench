package ptyx

import (
	"strings"
	"sync"
	"testing"
	"time"
)

type testObserver struct {
	mu      sync.Mutex
	chunks  []string
	pending string
	replies [][]byte
	panics  bool
}

func (o *testObserver) Observe(chunk []byte) [][]byte {
	if o.panics {
		panic("observer")
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	o.chunks = append(o.chunks, string(chunk))
	o.pending += string(chunk)
	if strings.Contains(o.pending, "query") {
		o.pending = ""
		reply := []byte("answer")
		o.replies = append(o.replies, reply)
		return [][]byte{reply}
	}
	return nil
}

func (o *testObserver) snapshot() (chunks []string, replies [][]byte) {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]string(nil), o.chunks...), append([][]byte(nil), o.replies...)
}

func newObservedSession(t *testing.T, observer OutputObserver) (*Session, *fakeProcess, *fakeSpawner) {
	t.Helper()
	spawner := &fakeSpawner{}
	manager := NewManager(ManagerOptions{Spawner: spawner})
	t.Cleanup(func() { _ = manager.Close() })
	session, err := manager.Create(Spec{
		ID:       "observer",
		Argv:     []string{"helper"},
		Dir:      t.TempDir(),
		Env:      []string{},
		Observer: observer,
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	return session, spawner.last(), spawner
}

func TestObserverSeesRawOutputAndReplies(t *testing.T) {
	observer := &testObserver{}
	session, proc, _ := newObservedSession(t, observer)
	attachment, err := session.Attach("client")
	if err != nil {
		t.Fatal(err)
	}
	defer attachment.Detach()

	proc.emit("hello query world")
	got := eventData(t, attachment.Events, "hello query world", time.Second)
	if got != "hello query world" {
		t.Fatalf("raw output = %q", got)
	}
	select {
	case reply := <-proc.writes:
		if string(reply) != "answer" {
			t.Fatalf("reply = %q", reply)
		}
	case <-time.After(time.Second):
		t.Fatal("observer reply was not written")
	}
	chunks, replies := observer.snapshot()
	if len(chunks) != 1 || chunks[0] != "hello query world" || len(replies) != 1 {
		t.Fatalf("observer chunks=%q replies=%v", chunks, replies)
	}
}

func TestObserverRepliesWithClientHoldingLease(t *testing.T) {
	observer := &testObserver{}
	session, proc, _ := newObservedSession(t, observer)
	if err := session.AcquireInput("human"); err != nil {
		t.Fatal(err)
	}
	proc.emit("query")
	select {
	case reply := <-proc.writes:
		if string(reply) != "answer" {
			t.Fatalf("reply = %q", reply)
		}
	case <-time.After(time.Second):
		t.Fatal("observer reply was blocked by the input lease")
	}
}

func TestObserverPanicDoesNotStopOutput(t *testing.T) {
	observer := &testObserver{panics: true}
	session, proc, _ := newObservedSession(t, observer)
	attachment, err := session.Attach("client")
	if err != nil {
		t.Fatal(err)
	}
	defer attachment.Detach()
	proc.emit("still here")
	if got := eventData(t, attachment.Events, "still here", time.Second); got != "still here" {
		t.Fatalf("output = %q", got)
	}
}
