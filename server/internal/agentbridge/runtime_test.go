package agentbridge

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/bridgewire"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

func TestChatRuntimeTranslation(t *testing.T) {
	supervisor := New(Options{})
	rt := newChatRuntime(supervisor, nil, "ses_t", "inc_1", session.ChatAdapterInfo{}, "")
	rt.mu.Lock()
	rt.streamingTurn = "trn_1"
	rt.mu.Unlock()
	rt.handleEvent(bridgewire.Event{SessionID: "ses_t", Seq: 1, Type: "session.status",
		Data: json.RawMessage(`{"state":"active","providerHandle":"thread-9"}`)})
	if handle := rt.ProviderHandle(); handle != "thread-9" {
		t.Fatalf("provider handle = %q", handle)
	}
	rt.handleEvent(bridgewire.Event{SessionID: "ses_t", TurnID: "trn_1", Seq: 2,
		Type: "message.delta", Data: json.RawMessage(`{"text":"a"}`)})
	rt.handleEvent(bridgewire.Event{SessionID: "ses_t", TurnID: "trn_1", Seq: 3,
		Type: "message.delta", Data: json.RawMessage(`{"text":"b"}`)})
	if streaming := rt.Streaming(); streaming.TurnID != "trn_1" || streaming.Text != "ab" {
		t.Fatalf("streaming = %+v", streaming)
	}
	rt.handleEvent(bridgewire.Event{SessionID: "ses_t", TurnID: "trn_1", Seq: 4,
		Type: "turn.completed", Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	if streaming := rt.Streaming(); streaming.TurnID != "" || streaming.Text != "" {
		t.Fatalf("streaming after completion = %+v", streaming)
	}
}

func TestSupervisorExitFailsRuntimes(t *testing.T) {
	supervisor := New(Options{})
	rt := newChatRuntime(supervisor, nil, "ses_x", "inc_1", session.ChatAdapterInfo{}, "")
	supervisor.mu.Lock()
	supervisor.runtime["ses_x"] = rt
	supervisor.mu.Unlock()
	supervisor.handleExit(errors.New("crashed"))
	select {
	case <-rt.done:
	case <-time.After(time.Second):
		t.Fatal("runtime was not closed after supervisor exit")
	}
	var exit session.ChatEvent
	for event := range rt.events {
		if event.Type == "session.exited" {
			exit = event
		}
	}
	if exit.Type != "session.exited" {
		t.Fatal("supervisor exit did not deliver an exit event")
	}
}

func waitRuntimeEvent(t *testing.T, rt *chatRuntime) session.ChatEvent {
	t.Helper()
	select {
	case event, ok := <-rt.events:
		if !ok {
			t.Fatal("runtime events closed unexpectedly")
		}
		return event
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for runtime event")
		return session.ChatEvent{}
	}
}

func TestChatRuntimeSequenceValidation(t *testing.T) {
	supervisor := New(Options{})
	rt := newChatRuntime(supervisor, nil, "ses_seq", "inc_1", session.ChatAdapterInfo{}, "")
	rt.handleEvent(bridgewire.Event{SessionID: "ses_seq", Seq: 1, Type: "message.delta"})
	rt.handleEvent(bridgewire.Event{SessionID: "ses_seq", Seq: 1, Type: "message.delta"})
	if event := waitRuntimeEvent(t, rt); event.Type != "message.delta" {
		t.Fatalf("first event = %q", event.Type)
	}
	select {
	case event := <-rt.events:
		t.Fatalf("duplicate event was forwarded: %q", event.Type)
	case <-time.After(50 * time.Millisecond):
	}
	rt.handleEvent(bridgewire.Event{SessionID: "ses_seq", Seq: 3, Type: "message.delta"})
	if event := waitRuntimeEvent(t, rt); event.Type != "session.exited" {
		t.Fatalf("gap produced %q", event.Type)
	}
	select {
	case <-rt.done:
	default:
		t.Fatal("sequence gap did not close the runtime")
	}
}

func TestChatRuntimeSlowConsumerQueuesInsteadOfFailing(t *testing.T) {
	supervisor := New(Options{})
	rt := newChatRuntime(supervisor, nil, "ses_burst", "inc_1", session.ChatAdapterInfo{}, "")
	const burst = 5000
	for index := 1; index <= burst; index++ {
		rt.handleEvent(bridgewire.Event{SessionID: "ses_burst", Seq: uint64(index), Type: "message.delta",
			Data: json.RawMessage(`{"text":"x"}`)})
	}
	rt.handleEvent(bridgewire.Event{SessionID: "ses_burst", Seq: burst + 1, Type: "turn.completed",
		Data: json.RawMessage(`{"stopReason":"end_turn"}`)})
	select {
	case <-rt.done:
		t.Fatal("slow consumer failed the runtime")
	default:
	}
	for index := 1; index <= burst+1; index++ {
		event := waitRuntimeEvent(t, rt)
		want := "message.delta"
		if index == burst+1 {
			want = "turn.completed"
		}
		if event.Type != want {
			t.Fatalf("event %d = %q, want %q", index, event.Type, want)
		}
	}
	select {
	case event := <-rt.events:
		t.Fatalf("unexpected extra event %q", event.Type)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestChatRuntimeFailOnFullBuffer(t *testing.T) {
	supervisor := New(Options{})
	rt := newChatRuntime(supervisor, nil, "ses_1", "inc_1", session.ChatAdapterInfo{}, "")
	rt.events = make(chan session.ChatEvent, 1)
	rt.events <- session.ChatEvent{Type: "message.delta"}

	done := make(chan struct{})
	go func() {
		rt.fail(errors.New("bridge exploded"))
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("fail blocked on a full event buffer")
	}

	var exit session.ChatEvent
	for event := range rt.events {
		if event.Type == "session.exited" {
			exit = event
		}
	}
	if exit.Type != "session.exited" {
		t.Fatal("terminal event was not delivered")
	}
	rt.fail(errors.New("again"))
	select {
	case <-rt.done:
	default:
		t.Fatal("runtime did not close")
	}
}
