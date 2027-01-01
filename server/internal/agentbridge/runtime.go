package agentbridge

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/bridgewire"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

// chatRuntimeCloseTimeout bounds the bridge session.close call made by
// chatRuntime.Close.
var chatRuntimeCloseTimeout = 5 * time.Second

type chatRuntime struct {
	supervisor  *Supervisor
	client      *bridgewire.Client
	sessionID   string
	incarnation string
	info        session.ChatAdapterInfo

	mu              sync.Mutex
	providerHandle  string
	events          chan session.ChatEvent
	queue           []session.ChatEvent
	wake            chan struct{}
	done            chan struct{}
	pending         map[string]chan session.ChatResponse
	lastSeq         uint64
	streamingTurn   string
	streamingText   string
	closed          bool
	failing         bool
	bridgeClosing   bool
	bridgeClosed    bool
	bridgeCloseDone chan struct{}
}

func newChatRuntime(
	supervisor *Supervisor,
	client *bridgewire.Client,
	sessionID, incarnation string,
	info session.ChatAdapterInfo,
	providerHandle string,
) *chatRuntime {
	rt := &chatRuntime{
		supervisor:     supervisor,
		client:         client,
		sessionID:      sessionID,
		incarnation:    incarnation,
		info:           info,
		providerHandle: providerHandle,
		events:         make(chan session.ChatEvent, 1024),
		wake:           make(chan struct{}, 1),
		done:           make(chan struct{}),
		pending:        make(map[string]chan session.ChatResponse),
	}
	go rt.pump()
	return rt
}

// pump forwards queued bridge events to the consumer. Streaming deltas can
// burst far faster than the consumer persists them; queueing decouples the
// shared bridge read loop from that consumer instead of failing the session.
func (r *chatRuntime) pump() {
	for range r.wake {
		for {
			r.mu.Lock()
			if len(r.queue) == 0 {
				closed := r.closed
				r.mu.Unlock()
				if closed {
					close(r.events)
					return
				}
				break
			}
			event := r.queue[0]
			r.queue[0] = session.ChatEvent{}
			r.queue = r.queue[1:]
			r.mu.Unlock()
			r.events <- event
		}
	}
}

func (r *chatRuntime) ProviderHandle() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.providerHandle
}

func (r *chatRuntime) Prompt(ctx context.Context, turn session.ChatTurn) error {
	r.mu.Lock()
	r.streamingTurn = turn.TurnID
	r.streamingText = ""
	r.mu.Unlock()
	return r.client.Call(ctx, "session.prompt", bridgewire.SessionPromptParams{
		SessionID: r.sessionID,
		TurnID:    turn.TurnID,
		Input:     bridgewire.PromptInput{Text: turn.Prompt, Attachments: turn.Attachments},
	}, nil)
}

func (r *chatRuntime) Steer(ctx context.Context, turnID, text string) error {
	return r.client.Call(ctx, "turn.steer", bridgewire.TurnSteerParams{
		SessionID: r.sessionID,
		TurnID:    turnID,
		Input:     bridgewire.PromptInput{Text: text},
	}, nil)
}

func (r *chatRuntime) Commands(ctx context.Context) ([]session.ChatCommand, error) {
	var result bridgewire.CommandsListResult
	if err := r.client.Call(ctx, "commands.list", bridgewire.CommandsListParams{
		Harness: r.info.Harness, SessionID: r.sessionID,
	}, &result); err != nil {
		return nil, err
	}
	commands := make([]session.ChatCommand, 0, len(result.Commands))
	for _, command := range result.Commands {
		commands = append(commands, session.ChatCommand{
			Name:         command.Name,
			Description:  command.Description,
			Kind:         command.Kind,
			ArgumentHint: command.ArgumentHint,
			Aliases:      command.Aliases,
			Builtin:      command.Builtin,
			Path:         command.Path,
			Scope:        command.Scope,
		})
	}
	return commands, nil
}

func (r *chatRuntime) Cancel(ctx context.Context, turnID string) error {
	return r.client.Call(ctx, "turn.cancel", bridgewire.TurnCancelParams{
		SessionID: r.sessionID,
		TurnID:    turnID,
	}, nil)
}

func (r *chatRuntime) StopBackgroundTask(ctx context.Context, taskID string) error {
	return r.client.Call(ctx, "session.stopBackgroundTask", bridgewire.SessionStopBackgroundTaskParams{
		SessionID: r.sessionID,
		TaskID:    taskID,
	}, nil)
}

func (r *chatRuntime) Respond(ctx context.Context, response session.ChatResponse) error {
	r.mu.Lock()
	pending := r.pending[response.RequestID]
	r.mu.Unlock()
	if pending == nil {
		return session.ErrChatRequestNotFound
	}
	select {
	case pending <- response:
		return nil
	case <-r.done:
		return session.ErrChatRequestNotFound
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (r *chatRuntime) SetPermissionMode(ctx context.Context, mode session.ChatPermissionMode) (session.PermissionModeResult, error) {
	switch r.info.PermissionModeControl {
	case session.ChatPermissionAdapter:
		var result bridgewire.PermissionModeResult
		if err := r.client.Call(ctx, "session.setPermissionMode", bridgewire.SetPermissionModeParams{
			SessionID: r.sessionID,
			Mode:      bridgewire.PermissionMode(mode),
		}, &result); err != nil {
			return session.PermissionModeResult{}, err
		}
		return session.PermissionModeResult{
			Mode:    session.ChatPermissionMode(result.Mode),
			Applied: result.Applied,
		}, nil
	case session.ChatPermissionHost:
		return session.PermissionModeResult{Mode: mode, Applied: true}, nil
	default:
		return session.PermissionModeResult{}, session.ErrUnsupportedPermissionMode
	}
}

func (r *chatRuntime) Close(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	r.mu.Lock()
	if r.bridgeClosed {
		r.mu.Unlock()
		return r.closeLocal()
	}
	if r.bridgeClosing {
		done := r.bridgeCloseDone
		r.mu.Unlock()
		select {
		case <-done:
		case <-ctx.Done():
		}
		return r.closeLocal()
	}
	r.bridgeClosing = true
	r.bridgeCloseDone = make(chan struct{})
	done := r.bridgeCloseDone
	client := r.client
	r.mu.Unlock()
	if client != nil {
		closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), chatRuntimeCloseTimeout)
		_ = client.Call(closeCtx, "session.close", bridgewire.SessionCloseParams{SessionID: r.sessionID}, nil)
		cancel()
	}
	r.mu.Lock()
	r.bridgeClosing = false
	r.bridgeClosed = true
	close(done)
	r.mu.Unlock()
	return r.closeLocal()
}

func (r *chatRuntime) Events() <-chan session.ChatEvent { return r.events }

func (r *chatRuntime) Streaming() session.ChatStreaming {
	r.mu.Lock()
	defer r.mu.Unlock()
	return session.ChatStreaming{TurnID: r.streamingTurn, Text: r.streamingText}
}

func (r *chatRuntime) handleEvent(event bridgewire.Event) {
	if event.Seq != 0 {
		r.mu.Lock()
		if event.Seq <= r.lastSeq {
			r.mu.Unlock()
			return
		}
		if r.lastSeq != 0 && event.Seq != r.lastSeq+1 {
			r.mu.Unlock()
			r.fail(fmt.Errorf("bridge sequence gap: %d after %d", event.Seq, r.lastSeq))
			return
		}
		r.lastSeq = event.Seq
		if event.Type == "session.status" {
			var data struct {
				ProviderHandle string `json:"providerHandle"`
			}
			if json.Unmarshal(event.Data, &data) == nil && data.ProviderHandle != "" {
				r.providerHandle = data.ProviderHandle
			}
		}
		r.mu.Unlock()
	}
	if event.Type == "message.delta" {
		var data struct {
			Text    string `json:"text"`
			AgentID string `json:"agentId"`
		}
		if json.Unmarshal(event.Data, &data) == nil && data.AgentID == "" {
			r.mu.Lock()
			if event.TurnID == r.streamingTurn {
				r.streamingText += data.Text
			}
			r.mu.Unlock()
		}
	}
	if event.Type == "turn.completed" || event.Type == "turn.failed" || event.Type == "turn.cancelled" {
		r.mu.Lock()
		r.streamingTurn = ""
		r.streamingText = ""
		r.mu.Unlock()
	}
	r.send(session.ChatEvent{
		Type:   event.Type,
		TurnID: event.TurnID,
		Seq:    event.Seq,
		Data:   event.Data,
	})
}

func (r *chatRuntime) handleRequest(method string, raw json.RawMessage) (any, error) {
	switch method {
	case "permission.request":
		var params bridgewire.PermissionRequestParams
		if err := json.Unmarshal(raw, &params); err != nil {
			return nil, fmt.Errorf("invalid permission request")
		}
		response, err := r.await(params.RequestID, session.ChatEvent{
			Type: "permission.requested", TurnID: params.TurnID, Data: raw,
		})
		if err != nil {
			return nil, err
		}
		return bridgewire.PermissionDecision{Decision: response.Decision}, nil
	case "question.request":
		var params bridgewire.QuestionRequestParams
		if err := json.Unmarshal(raw, &params); err != nil {
			return nil, fmt.Errorf("invalid question request")
		}
		response, err := r.await(params.RequestID, session.ChatEvent{
			Type: "question.requested", TurnID: params.TurnID, Data: raw,
		})
		if err != nil {
			return nil, err
		}
		return bridgewire.QuestionAnswer{Answers: response.Answers}, nil
	case "auth.required":
		var params struct {
			SessionID string `json:"sessionId"`
			Message   string `json:"message"`
		}
		_ = json.Unmarshal(raw, &params)
		r.send(session.ChatEvent{Type: "auth.required", Data: raw})
		return map[string]any{}, nil
	default:
		return nil, notSupported(method)
	}
}

func (r *chatRuntime) await(requestID string, event session.ChatEvent) (session.ChatResponse, error) {
	pending := make(chan session.ChatResponse, 1)
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return session.ChatResponse{}, session.ErrChatUnavailable
	}
	r.pending[requestID] = pending
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		delete(r.pending, requestID)
		r.mu.Unlock()
	}()
	r.send(event)
	select {
	case response := <-pending:
		return response, nil
	case <-r.done:
		return session.ChatResponse{}, session.ErrChatUnavailable
	}
}

func (r *chatRuntime) send(event session.ChatEvent) {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.queue = append(r.queue, event)
	r.mu.Unlock()
	r.poke()
}

func (r *chatRuntime) poke() {
	select {
	case r.wake <- struct{}{}:
	default:
	}
}

func (r *chatRuntime) fail(reason error) {
	data, _ := json.Marshal(map[string]any{"reason": reason.Error()})
	exit := session.ChatEvent{Type: "session.exited", Data: data}
	r.mu.Lock()
	if !r.closed && !r.failing {
		r.failing = true
		r.queue = append(r.queue, exit)
	}
	r.mu.Unlock()
	r.closeLocal()
}

func (r *chatRuntime) closeLocal() error {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil
	}
	r.closed = true
	close(r.done)
	for requestID := range r.pending {
		delete(r.pending, requestID)
	}
	r.mu.Unlock()
	r.poke()
	r.supervisor.remove(r.sessionID)
	return nil
}
