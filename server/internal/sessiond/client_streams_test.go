package sessiond

import (
	"encoding/json"
	"testing"
	"time"
)

func newTestClient() *Client {
	return &Client{
		pending:        make(map[string]chan callResult),
		done:           make(chan struct{}),
		recent:         make(map[eventKey][]Event),
		subs:           make(map[string]map[*eventSub]struct{}),
		closedSessions: make(map[string]map[string]bool),
		pendingAcks:    make(map[string]AckParams),
	}
}

func closeNotification(t *testing.T, client *Client, sessionID, incarnationID string) {
	t.Helper()
	client.handleNotification(NotifyClosed, mustJSON(SessionRef{SessionID: sessionID, IncarnationID: incarnationID}))
}

func nextStreamEvent(t *testing.T, ch <-chan Event, timeout time.Duration) (Event, bool) {
	t.Helper()
	select {
	case ev, ok := <-ch:
		return ev, ok
	case <-time.After(timeout):
		t.Fatal("timed out waiting for stream event")
		return Event{}, false
	}
}

func waitStreamClosed(t *testing.T, ch <-chan Event, timeout time.Duration) {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case _, ok := <-ch:
			if !ok {
				return
			}
		case <-deadline:
			t.Fatal("stream did not close")
		}
	}
}

// A close notification for one incarnation must never close a subscription
// opened for a later incarnation of the same session ID.
func TestClientCloseLatchIsPerIncarnation(t *testing.T) {
	client := newTestClient()
	oldCh, oldUnsub, oldClosed := client.SubscribeRaw("ses_1", "inc_1", 0, nil)
	if oldClosed {
		t.Fatal("fresh incarnation reported closed")
	}
	client.dispatchEvent(Event{SessionID: "ses_1", IncarnationID: "inc_1", Seq: 1, Type: "message.delta"})
	if ev, ok := nextStreamEvent(t, oldCh, time.Second); !ok || ev.Seq != 1 || ev.IncarnationID != "inc_1" {
		t.Fatalf("first event = %+v ok=%v", ev, ok)
	}
	closeNotification(t, client, "ses_1", "inc_1")
	waitStreamClosed(t, oldCh, 2*time.Second)
	oldUnsub()

	newCh, newUnsub, newClosed := client.SubscribeRaw("ses_1", "inc_2", 0, nil)
	defer newUnsub()
	if newClosed {
		t.Fatal("close of inc_1 latched inc_2")
	}
	// A stale close for the old incarnation arriving after the new
	// subscription must not close it, and old events must not reach it.
	closeNotification(t, client, "ses_1", "inc_1")
	client.dispatchEvent(Event{SessionID: "ses_1", IncarnationID: "inc_1", Seq: 2, Type: "message.delta"})
	client.dispatchEvent(Event{SessionID: "ses_1", IncarnationID: "inc_2", Seq: 1, Type: "message.delta"})
	ev, ok := nextStreamEvent(t, newCh, time.Second)
	if !ok || ev.IncarnationID != "inc_2" || ev.Seq != 1 {
		t.Fatalf("event after stale close = %+v ok=%v", ev, ok)
	}
	select {
	case ev, ok := <-newCh:
		t.Fatalf("unexpected event on inc_2 subscription: %+v ok=%v", ev, ok)
	case <-time.After(150 * time.Millisecond):
	}
}

// Closing one session must not affect another session's subscription.
func TestClientCloseDoesNotAffectOtherSession(t *testing.T) {
	client := newTestClient()
	xCh, xUnsub, _ := client.SubscribeRaw("ses_x", "inc_x", 0, nil)
	yCh, yUnsub, _ := client.SubscribeRaw("ses_y", "inc_y", 0, nil)
	defer xUnsub()
	defer yUnsub()
	closeNotification(t, client, "ses_x", "inc_x")
	waitStreamClosed(t, xCh, 2*time.Second)
	client.dispatchEvent(Event{SessionID: "ses_y", IncarnationID: "inc_y", Seq: 1, Type: "message.delta"})
	ev, ok := nextStreamEvent(t, yCh, time.Second)
	if !ok || ev.SessionID != "ses_y" || ev.Seq != 1 {
		t.Fatalf("session Y event = %+v ok=%v", ev, ok)
	}
	select {
	case ev, ok := <-yCh:
		t.Fatalf("unexpected extra event on session Y: %+v ok=%v", ev, ok)
	case <-time.After(150 * time.Millisecond):
	}
}

// A close notification without an incarnation cannot be attributed to a
// generation, so it is ignored for the latch and for subscription closing.
func TestClientEmptyIncarnationCloseDoesNotLatch(t *testing.T) {
	client := newTestClient()
	ch, unsub, closed := client.SubscribeRaw("ses_1", "inc_1", 0, nil)
	defer unsub()
	if closed {
		t.Fatal("fresh incarnation reported closed")
	}
	closeNotification(t, client, "ses_1", "")
	client.dispatchEvent(Event{SessionID: "ses_1", IncarnationID: "inc_1", Seq: 1, Type: "message.delta"})
	if ev, ok := nextStreamEvent(t, ch, time.Second); !ok || ev.Seq != 1 {
		t.Fatalf("event after empty-incarnation close = %+v ok=%v", ev, ok)
	}
	client.mu.Lock()
	latched := client.closedSessions["ses_1"]["inc_1"]
	client.mu.Unlock()
	if latched {
		t.Fatal("empty-incarnation close set a latch")
	}
	_, unsub2, closed2 := client.SubscribeRaw("ses_1", "inc_1", 0, nil)
	defer unsub2()
	if closed2 {
		t.Fatal("empty-incarnation close latched a real incarnation")
	}
}

// Subscribing to a new incarnation prunes older latch entries, but never the
// current incarnation's own latch.
func TestClientNewIncarnationPrunesOlderLatch(t *testing.T) {
	client := newTestClient()
	closeNotification(t, client, "ses_1", "inc_1")
	chOld, unsubOld, closedOld := client.SubscribeRaw("ses_1", "inc_1", 0, nil)
	unsubOld()
	if !closedOld {
		t.Fatal("same-incarnation latch was dropped")
	}
	waitStreamClosed(t, chOld, 2*time.Second)

	chNew, unsubNew, closedNew := client.SubscribeRaw("ses_1", "inc_2", 0, nil)
	defer unsubNew()
	if closedNew {
		t.Fatal("new incarnation inherited the old latch")
	}
	client.mu.Lock()
	_, oldLatched := client.closedSessions["ses_1"]["inc_1"]
	_, anyLatched := client.closedSessions["ses_1"]
	client.mu.Unlock()
	if oldLatched || anyLatched {
		t.Fatalf("older incarnation latch was not pruned: %v %v", oldLatched, anyLatched)
	}

	closeNotification(t, client, "ses_1", "inc_2")
	waitStreamClosed(t, chNew, 2*time.Second)
	chAgain, unsubAgain, closedAgain := client.SubscribeRaw("ses_1", "inc_2", 0, nil)
	defer unsubAgain()
	if !closedAgain {
		t.Fatal("current incarnation latch was pruned")
	}
	waitStreamClosed(t, chAgain, 2*time.Second)
	client.mu.Lock()
	currentLatched := client.closedSessions["ses_1"]["inc_2"]
	client.mu.Unlock()
	if !currentLatched {
		t.Fatal("current incarnation latch missing")
	}
}

// Event dedupe and buffered replay are scoped to one incarnation: daemon
// sequence numbers restart per incarnation.
func TestClientRecentEventsDoNotCollideAcrossIncarnations(t *testing.T) {
	client := newTestClient()
	client.dispatchEvent(Event{SessionID: "ses_1", IncarnationID: "inc_1", Seq: 1, Type: "message.delta",
		Data: json.RawMessage(`{"text":"old"}`)})
	client.dispatchEvent(Event{SessionID: "ses_1", IncarnationID: "inc_1", Seq: 2, Type: "message.completed"})

	replay := []Event{{SessionID: "ses_1", IncarnationID: "inc_2", Seq: 1, Type: "message.delta",
		Data: json.RawMessage(`{"text":"new-replay"}`)}}
	ch, unsub, closed := client.SubscribeRaw("ses_1", "inc_2", 0, replay)
	defer unsub()
	if closed {
		t.Fatal("inc_2 reported closed")
	}
	// A live event reusing the old incarnation's sequence number must not be
	// deduped away by the older incarnation's buffered event.
	client.dispatchEvent(Event{SessionID: "ses_1", IncarnationID: "inc_2", Seq: 2, Type: "turn.completed"})
	ev, ok := nextStreamEvent(t, ch, time.Second)
	if !ok || ev.IncarnationID != "inc_2" || ev.Seq != 1 || string(ev.Data) != `{"text":"new-replay"}` {
		t.Fatalf("replay event = %+v ok=%v", ev, ok)
	}
	ev, ok = nextStreamEvent(t, ch, time.Second)
	if !ok || ev.IncarnationID != "inc_2" || ev.Seq != 2 || ev.Type != "turn.completed" {
		t.Fatalf("live event = %+v ok=%v", ev, ok)
	}
	select {
	case ev, ok := <-ch:
		t.Fatalf("old incarnation event leaked into inc_2 subscription: %+v ok=%v", ev, ok)
	case <-time.After(150 * time.Millisecond):
	}
	// A new subscription for inc_2 must not see old-incarnation history.
	ch2, unsub2, _ := client.SubscribeRaw("ses_1", "inc_2", 0, nil)
	defer unsub2()
	if ev, ok := nextStreamEvent(t, ch2, time.Second); !ok || ev.IncarnationID != "inc_2" || ev.Seq != 2 {
		t.Fatalf("first buffered event for inc_2 = %+v ok=%v", ev, ok)
	}
}

// Events after an incarnation's closed marker are dropped for that incarnation
// except session.exited, which stays replayable.
func TestClientClosedIncarnationKeepsSessionExited(t *testing.T) {
	client := newTestClient()
	closeNotification(t, client, "ses_1", "inc_1")
	client.dispatchEvent(Event{SessionID: "ses_1", IncarnationID: "inc_1", Seq: 1, Type: "message.delta"})
	client.dispatchEvent(Event{SessionID: "ses_1", IncarnationID: "inc_1", Seq: 2, Type: "session.exited",
		Data: json.RawMessage(`{"reason":"bridge exited"}`)})
	client.mu.Lock()
	recent := append([]Event(nil), client.recent[eventKey{sessionID: "ses_1", incarnationID: "inc_1"}]...)
	client.mu.Unlock()
	if len(recent) != 1 || recent[0].Type != "session.exited" {
		t.Fatalf("recent events after close = %+v", recent)
	}
	ch, unsub, closed := client.SubscribeRaw("ses_1", "inc_1", 0, nil)
	defer unsub()
	if !closed {
		t.Fatal("closed incarnation was not reported closed")
	}
	ev, ok := nextStreamEvent(t, ch, time.Second)
	if !ok || ev.Type != "session.exited" {
		t.Fatalf("replayed event = %+v ok=%v", ev, ok)
	}
	waitStreamClosed(t, ch, 2*time.Second)
}

// ChatSessionProxy exposes whether its stream was already dead at attach so
// launch can fail deterministically instead of racing the watcher fallback.
func TestChatProxyStreamClosedReflectsAttachAndLatch(t *testing.T) {
	closedProxy := newChatProxy(nil, "ses_1", "inc_1", "rt_1", AttachResult{Closed: true}, "")
	if !closedProxy.StreamClosed() {
		t.Fatal("attach.Closed proxy reported an open stream")
	}
	waitChatProxyClosed(t, closedProxy)

	client := newTestClient()
	openProxy := newChatProxy(client, "ses_1", "inc_2", "rt_2", AttachResult{NextSeq: 0}, "")
	if openProxy.StreamClosed() {
		t.Fatal("live proxy reported a closed stream")
	}
	closeNotification(t, client, "ses_1", "inc_2")
	waitChatProxyClosed(t, openProxy)
	latchedProxy := newChatProxy(client, "ses_1", "inc_2", "rt_3", AttachResult{NextSeq: 0}, "")
	if !latchedProxy.StreamClosed() {
		t.Fatal("proxy for a latched incarnation reported an open stream")
	}
	waitChatProxyClosed(t, latchedProxy)
}

func waitChatProxyClosed(t *testing.T, proxy *ChatSessionProxy) {
	t.Helper()
	deadline := time.After(2 * time.Second)
	for {
		select {
		case _, ok := <-proxy.Events():
			if !ok {
				return
			}
		case <-deadline:
			t.Fatal("chat proxy stream did not close")
		}
	}
}
