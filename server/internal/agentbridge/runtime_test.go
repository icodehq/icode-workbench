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

func TestChatRuntimeSequenceValidation(t *testing.T) {
	supervisor := New(Options{})
	rt := newChatRuntime(supervisor, nil, "ses_seq", "inc_1", session.ChatAdapterInfo{}, "")
	rt.handleEvent(bridgewire.Event{SessionID: "ses_seq", Seq: 1, Type: "message.delta"})
	rt.handleEvent(bridgewire.Event{SessionID: "ses_seq", Seq: 1, Type: "message.delta"})
	if len(rt.events) != 1 {
		t.Fatalf("duplicate event was forwarded: %d", len(rt.events))
	}
	select {
	case event := <-rt.events:
		if event.Type != "message.delta" {
			t.Fatalf("first event = %q", event.Type)
		}
	default:
		t.Fatal("first event was not forwarded")
	}
	rt.handleEvent(bridgewire.Event{SessionID: "ses_seq", Seq: 3, Type: "message.delta"})
	select {
	case event := <-rt.events:
		if event.Type != "session.exited" {
			t.Fatalf("gap produced %q", event.Type)
		}
	default:
		t.Fatal("gap did not fail the runtime")
	}
	select {
	case <-rt.done:
	default:
		t.Fatal("sequence gap did not close the runtime")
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
