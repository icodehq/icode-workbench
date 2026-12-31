package sessiond

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/ptyx"
)

// A stale pty.exit from a replaced incarnation shares the session ID stream
// and must not close the proxy of the new incarnation.
func TestTerminalProxyIgnoresOtherIncarnationEvents(t *testing.T) {
	p := &TerminalProxy{
		sessionID: "ses_1", incarnationID: "inc_new", runtimeID: "rt_new",
		state:       ptyx.StateRunning,
		attachments: make(map[string]*terminalAttachmentState),
		done:        make(chan struct{}),
	}
	raw := make(chan Event, 4)
	go p.pump(raw)
	defer close(raw)

	raw <- Event{
		SessionID: "ses_1", IncarnationID: "inc_old", Seq: 5, Type: "pty.exit",
		Data: json.RawMessage(`{"code":-1,"requested":true,"ok":true}`),
	}
	select {
	case <-p.Done():
		t.Fatal("stale incarnation exit closed the new proxy")
	case <-time.After(150 * time.Millisecond):
	}

	raw <- Event{
		SessionID: "ses_1", IncarnationID: "inc_new", Seq: 6, Type: "pty.exit",
		Data: json.RawMessage(`{"code":0,"requested":false,"ok":true}`),
	}
	select {
	case <-p.Done():
		status, _ := p.ExitStatus()
		if status.Code != 0 {
			t.Fatalf("exit status = %+v, want code 0", status)
		}
	case <-time.After(time.Second):
		t.Fatal("new incarnation exit did not close the proxy")
	}
}
