package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

type reviewHostFixture struct {
	mu       sync.Mutex
	methods  []string
	params   map[string]json.RawMessage
	failCode string
}

func (f *reviewHostFixture) handle(method string, params json.RawMessage) (any, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.methods = append(f.methods, method)
	if f.params == nil {
		f.params = make(map[string]json.RawMessage)
	}
	f.params[method] = append(json.RawMessage(nil), params...)
	if f.failCode != "" {
		return nil, protocol.Errorf(f.failCode, "fixture failure")
	}
	thread := protocol.ReviewThreadSnapshot{
		ID: "rvt_1", WorktreeID: "wt_1", FilePath: "src/a.ts",
		Side: "new", Line: 4, Excerpt: "const a = 1", Scope: "unstaged",
		Comments: []protocol.ReviewCommentSnapshot{{
			ID: "rvc_1", Body: "Handle this", CreatedAt: 10, UpdatedAt: 10,
		}},
		CreatedAt: 10, UpdatedAt: 10,
	}
	resolvedAt := int64(20)
	switch method {
	case protocol.MethodReviewList:
		return protocol.ReviewListResult{
			Threads: []protocol.ReviewThreadSnapshot{thread},
			Views: []protocol.ReviewFileViewSnapshot{{
				FilePath: "src/a.ts", DiffHash: "h1", ViewedAt: 30,
			}},
		}, nil
	case protocol.MethodReviewCreateThread, protocol.MethodReviewAddComment, protocol.MethodReviewUpdateComment:
		return protocol.ReviewThreadResult{Thread: thread}, nil
	case protocol.MethodReviewSetResolved:
		thread.ResolvedAt = &resolvedAt
		return protocol.ReviewThreadResult{Thread: thread}, nil
	case protocol.MethodReviewDeleteThread:
		return protocol.ReviewThreadDeleteResult{Deleted: true}, nil
	case protocol.MethodReviewMarkSent:
		return protocol.ReviewMarkSentResult{Threads: []protocol.ReviewThreadSnapshot{thread}}, nil
	case protocol.MethodReviewSetView:
		return protocol.ReviewSetViewResult{Views: []protocol.ReviewFileViewSnapshot{{
			FilePath: "src/a.ts", DiffHash: "h1", ViewedAt: 30,
		}}}, nil
	case protocol.MethodSessionTerminalPrompt:
		return protocol.SessionTerminalPromptResult{
			Status: "sent", Pasted: true, Submitted: true,
		}, nil
	default:
		return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
	}
}

func (f *reviewHostFixture) captured(t *testing.T, method string) json.RawMessage {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	raw, ok := f.params[method]
	if !ok {
		t.Fatalf("no host call recorded for %s (methods=%v)", method, f.methods)
	}
	return raw
}

func (f *reviewHostFixture) setFail(code string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.failCode = code
}

func newReviewAPIServer(t *testing.T, fixture *reviewHostFixture) (*httptest.Server, string) {
	t.Helper()
	_, server, _ := newTestServer(t)
	hostID, hostToken := enrollHost(t, server)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				return fixture.handle(method, params)
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.CloseNow)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	waitMediaHostOnline(t, server, hostID)
	return server, hostID
}

func TestReviewRoutesForwardAndMapErrors(t *testing.T) {
	fixture := &reviewHostFixture{}
	server, hostID := newReviewAPIServer(t, fixture)
	base := "/v1/hosts/" + hostID + "/worktrees/wt_1/review"

	status, body := adminDo(t, server, http.MethodGet, base, nil)
	if status != http.StatusOK {
		t.Fatalf("list = %d %s", status, body)
	}
	var listed protocol.ReviewListResult
	if err := json.Unmarshal(body, &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Threads) != 1 || listed.Threads[0].ID != "rvt_1" ||
		len(listed.Views) != 1 || listed.Views[0].DiffHash != "h1" {
		t.Fatalf("listed = %+v", listed)
	}

	status, body = adminDo(t, server, http.MethodPost, base+"/threads", map[string]any{
		"filePath": "src/a.ts", "oldPath": "src/old.ts", "side": "new", "line": 4,
		"excerpt": "const a = 1", "scope": "unstaged", "body": "Handle this",
	})
	if status != http.StatusOK {
		t.Fatalf("create thread = %d %s", status, body)
	}
	var create protocol.ReviewCreateThreadParams
	if err := json.Unmarshal(fixture.captured(t, protocol.MethodReviewCreateThread), &create); err != nil {
		t.Fatal(err)
	}
	if create.WorktreeID != "wt_1" || create.FilePath != "src/a.ts" || create.OldPath != "src/old.ts" ||
		create.Side != "new" || create.Line != 4 || create.Scope != "unstaged" || create.Body != "Handle this" {
		t.Fatalf("create params = %+v", create)
	}

	status, _ = adminDo(t, server, http.MethodPatch, base+"/threads/rvt_1", map[string]any{"resolved": true})
	if status != http.StatusOK {
		t.Fatalf("resolve = %d", status)
	}
	var resolve protocol.ReviewSetResolvedParams
	if err := json.Unmarshal(fixture.captured(t, protocol.MethodReviewSetResolved), &resolve); err != nil {
		t.Fatal(err)
	}
	if resolve.WorktreeID != "wt_1" || resolve.ThreadID != "rvt_1" || !resolve.Resolved {
		t.Fatalf("resolve params = %+v", resolve)
	}

	status, _ = adminDo(t, server, http.MethodPatch, base+"/threads/rvt_1", map[string]any{})
	if status != http.StatusBadRequest {
		t.Fatalf("missing resolved status = %d, want 400", status)
	}

	status, _ = adminDo(t, server, http.MethodPost, base+"/threads/rvt_1/comments", map[string]any{"body": "Reply"})
	if status != http.StatusOK {
		t.Fatalf("add comment = %d", status)
	}
	var add protocol.ReviewAddCommentParams
	if err := json.Unmarshal(fixture.captured(t, protocol.MethodReviewAddComment), &add); err != nil {
		t.Fatal(err)
	}
	if add.ThreadID != "rvt_1" || add.Body != "Reply" {
		t.Fatalf("add params = %+v", add)
	}

	status, _ = adminDo(t, server, http.MethodPatch, base+"/threads/rvt_1/comments/rvc_1", map[string]any{"body": "Edit"})
	if status != http.StatusOK {
		t.Fatalf("update comment = %d", status)
	}
	var update protocol.ReviewUpdateCommentParams
	if err := json.Unmarshal(fixture.captured(t, protocol.MethodReviewUpdateComment), &update); err != nil {
		t.Fatal(err)
	}
	if update.ThreadID != "rvt_1" || update.CommentID != "rvc_1" || update.Body != "Edit" {
		t.Fatalf("update params = %+v", update)
	}

	status, _ = adminDo(t, server, http.MethodPost, base+"/mark-sent", map[string]any{
		"commentIds": []string{"rvc_1"}, "sessionId": "ses_1", "label": "Claude Code",
	})
	if status != http.StatusOK {
		t.Fatalf("mark sent = %d", status)
	}
	var sent protocol.ReviewMarkSentParams
	if err := json.Unmarshal(fixture.captured(t, protocol.MethodReviewMarkSent), &sent); err != nil {
		t.Fatal(err)
	}
	if len(sent.CommentIDs) != 1 || sent.CommentIDs[0] != "rvc_1" || sent.SessionID != "ses_1" || sent.Label != "Claude Code" {
		t.Fatalf("sent params = %+v", sent)
	}

	status, _ = adminDo(t, server, http.MethodPost, base+"/views", map[string]any{
		"filePath": "src/a.ts", "diffHash": "h1", "viewed": true,
	})
	if status != http.StatusOK {
		t.Fatalf("set view = %d", status)
	}
	var view protocol.ReviewSetViewParams
	if err := json.Unmarshal(fixture.captured(t, protocol.MethodReviewSetView), &view); err != nil {
		t.Fatal(err)
	}
	if view.FilePath != "src/a.ts" || view.DiffHash != "h1" || !view.Viewed {
		t.Fatalf("view params = %+v", view)
	}

	status, _ = adminDo(t, server, http.MethodDelete, base+"/threads/rvt_1", nil)
	if status != http.StatusOK {
		t.Fatalf("delete thread = %d", status)
	}
	var del protocol.ReviewThreadParams
	if err := json.Unmarshal(fixture.captured(t, protocol.MethodReviewDeleteThread), &del); err != nil {
		t.Fatal(err)
	}
	if del.ThreadID != "rvt_1" {
		t.Fatalf("delete params = %+v", del)
	}

	// Application errors map to HTTP statuses.
	fixture.setFail(protocol.ErrReviewCommentSent)
	status, _ = adminDo(t, server, http.MethodPatch, base+"/threads/rvt_1/comments/rvc_1", map[string]any{"body": "Late"})
	if status != http.StatusConflict {
		t.Fatalf("sent comment status = %d, want 409", status)
	}
	fixture.setFail(protocol.ErrReviewNotFound)
	status, _ = adminDo(t, server, http.MethodDelete, base+"/threads/missing", nil)
	if status != http.StatusNotFound {
		t.Fatalf("missing thread status = %d, want 404", status)
	}
	fixture.setFail(protocol.ErrAgentNeedsInput)
	status, _ = adminDo(t, server, http.MethodPost, "/v1/hosts/"+hostID+"/sessions/ses_1/terminal/prompt", map[string]any{"text": "hi"})
	if status != http.StatusConflict {
		t.Fatalf("needs-input status = %d, want 409", status)
	}
}

func TestTerminalPromptRouteForwardsSubmitFlag(t *testing.T) {
	fixture := &reviewHostFixture{}
	server, hostID := newReviewAPIServer(t, fixture)
	endpoint := "/v1/hosts/" + hostID + "/sessions/ses_1/terminal/prompt"

	status, body := adminDo(t, server, http.MethodPost, endpoint, map[string]any{"text": "Review this"})
	if status != http.StatusOK {
		t.Fatalf("prompt = %d %s", status, body)
	}
	var result protocol.SessionTerminalPromptResult
	if err := json.Unmarshal(body, &result); err != nil {
		t.Fatal(err)
	}
	if result.Status != "sent" || !result.Pasted || !result.Submitted {
		t.Fatalf("result = %+v", result)
	}
	var params protocol.SessionTerminalPromptParams
	if err := json.Unmarshal(fixture.captured(t, protocol.MethodSessionTerminalPrompt), &params); err != nil {
		t.Fatal(err)
	}
	if params.SessionID != "ses_1" || params.Text != "Review this" || params.Submit != nil {
		t.Fatalf("default submit params = %+v", params)
	}

	status, _ = adminDo(t, server, http.MethodPost, endpoint, map[string]any{
		"text": "Paste only", "submit": false,
	})
	if status != http.StatusOK {
		t.Fatalf("paste-only = %d", status)
	}
	if err := json.Unmarshal(fixture.captured(t, protocol.MethodSessionTerminalPrompt), &params); err != nil {
		t.Fatal(err)
	}
	if params.Submit == nil || *params.Submit {
		t.Fatalf("submit flag = %v, want false", params.Submit)
	}

	status, _ = adminDo(t, server, http.MethodPost, endpoint, map[string]any{"text": 5})
	if status != http.StatusBadRequest {
		t.Fatalf("invalid body = %d, want 400", status)
	}
}
