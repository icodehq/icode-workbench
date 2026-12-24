package api

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const maxWorkerRequestPayload = 64 << 10

// WorkerPendingRequest is the snapshot of a worker's structured permission or
// question request. It is exposed to UI and coordinator CLI.
type WorkerPendingRequest struct {
	RequestID       string          `json:"requestId"`
	TurnID          string          `json:"turnId,omitempty"`
	Kind            string          `json:"kind"`
	Payload         json.RawMessage `json:"payload,omitempty"`
	PersonOnly      bool            `json:"personOnly,omitempty"`
	CoordinatorNote string          `json:"coordinatorNote,omitempty"`
}

type workerRespondInput struct {
	RequestID string   `json:"requestId"`
	Kind      string   `json:"kind,omitempty"`
	Decision  string   `json:"decision,omitempty"`
	Answers   []string `json:"answers,omitempty"`
	Reason    string   `json:"reason,omitempty"`
}

type workerRespondActor struct {
	bot      bool
	chatID   string
	hostID   string
	botID    string
	workerID string
}

type workerReportStats struct {
	files, additions, deletions int
}

func decodeWorkerPendingRequest(raw string) *WorkerPendingRequest {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var value WorkerPendingRequest
	if json.Unmarshal([]byte(raw), &value) != nil || value.RequestID == "" {
		return nil
	}
	return &value
}

func encodeWorkerPendingRequest(value *WorkerPendingRequest) string {
	if value == nil {
		return ""
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	return string(raw)
}

func pendingWorkerRequest(history protocol.SessionChatHistoryResult, turnID string) (protocol.ChatRequestSnapshot, bool) {
	for _, request := range history.Requests {
		if request.State != "pending" {
			continue
		}
		if request.TurnID != "" && request.TurnID != turnID {
			continue
		}
		if request.Kind == "permission" || request.Kind == "question" {
			return request, true
		}
	}
	return protocol.ChatRequestSnapshot{}, false
}

func wireWorkerPendingRequest(request protocol.ChatRequestSnapshot) *WorkerPendingRequest {
	payload := request.Payload
	personOnly := false
	if len(payload) > maxWorkerRequestPayload {
		payload = json.RawMessage(`{"truncated":true}`)
	}
	if len(payload) > 0 {
		var meta struct {
			PersonOnly bool `json:"personOnly"`
		}
		if json.Unmarshal(payload, &meta) == nil {
			personOnly = meta.PersonOnly
		}
	}
	return &WorkerPendingRequest{
		RequestID:  request.RequestID,
		TurnID:     request.TurnID,
		Kind:       request.Kind,
		Payload:    payload,
		PersonOnly: personOnly,
	}
}

func (p *WorkerPendingRequest) payloadMap() map[string]any {
	if p == nil || len(p.Payload) == 0 {
		return map[string]any{}
	}
	var out map[string]any
	if json.Unmarshal(p.Payload, &out) != nil || out == nil {
		return map[string]any{}
	}
	return out
}

func payloadText(payload map[string]any, key string) string {
	value, ok := payload[key]
	if !ok {
		return ""
	}
	text, _ := value.(string)
	return strings.TrimSpace(text)
}

func pendingQuestion(p *WorkerPendingRequest) string {
	payload := p.payloadMap()
	for _, key := range []string{"question", "title", "prompt"} {
		if text := payloadText(payload, key); text != "" {
			return text
		}
	}
	return ""
}

func pendingCommand(p *WorkerPendingRequest) string {
	payload := p.payloadMap()
	for _, key := range []string{"command", "path", "title"} {
		if text := payloadText(payload, key); text != "" {
			return text
		}
	}
	return ""
}

func pendingOptionLines(p *WorkerPendingRequest) string {
	payload := p.payloadMap()
	raw, ok := payload["options"].([]any)
	if !ok {
		return ""
	}
	var lines []string
	for _, entry := range raw {
		switch value := entry.(type) {
		case string:
			if strings.TrimSpace(value) != "" {
				lines = append(lines, "- "+strings.TrimSpace(value))
			}
		case map[string]any:
			label, _ := value["label"].(string)
			if strings.TrimSpace(label) == "" {
				continue
			}
			line := "- " + strings.TrimSpace(label)
			if description, _ := value["description"].(string); strings.TrimSpace(description) != "" {
				line += " — " + strings.TrimSpace(description)
			}
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "\n")
}

func formatWorkerDuration(d time.Duration) string {
	if d < 0 {
		d = 0
	}
	total := int(d.Round(time.Second) / time.Second)
	hours := total / 3600
	minutes := (total % 3600) / 60
	seconds := total % 60
	if hours > 0 {
		return fmt.Sprintf("%dh %dm", hours, minutes)
	}
	return fmt.Sprintf("%dm %ds", minutes, seconds)
}

func (d *botDispatchService) coordinatorApprovals(ctx context.Context, rec BotDispatch) bool {
	if rec.BotHostID == "" || rec.BotID == "" {
		return false
	}
	if _, ok := d.s.hosts.Connection(rec.BotHostID); !ok {
		return false
	}
	var bot protocol.BotSnapshot
	if err := d.callHost(ctx, rec.BotHostID, protocol.MethodBotGet,
		protocol.BotIDParams{BotID: rec.BotID}, &bot, 5*time.Second); err != nil {
		return false
	}
	return bot.CoordinatorApprovals
}

func (d *botDispatchService) observeWorkerWaiting(ctx context.Context, rec BotDispatch, history *protocol.SessionChatHistoryResult, snap protocol.SessionSnapshot) {
	request, ok := pendingWorkerRequest(*history, rec.TurnID)
	if !ok {
		// The request may have been answered in the worker session while the
		// host snapshot still briefly reports waiting. Reconcile the receipt and
		// return to running instead of replacing the pending snapshot with a
		// generic input wait.
		if existing := decodeWorkerPendingRequest(rec.PendingRequest); existing != nil {
			for _, candidate := range history.Requests {
				if candidate.RequestID == existing.RequestID && candidate.State == "answered" {
					d.reconcileResolvedWorkerRequest(ctx, rec, history, "you")
					now := d.now().UTC()
					_ = d.s.store.markBotDispatchActive(ctx, rec.ID, now)
					_ = d.s.store.dropPendingBotMailForDispatch(ctx, rec.ID, "worker resumed", now)
					return
				}
			}
		}
		d.markWorkerWaiting(ctx, rec, waitingReason(*history, rec.TurnID, snap), "", nil)
		return
	}
	pending := wireWorkerPendingRequest(request)
	if existing := decodeWorkerPendingRequest(rec.PendingRequest); existing != nil && existing.RequestID == pending.RequestID {
		pending.CoordinatorNote = existing.CoordinatorNote
	}
	raw := encodeWorkerPendingRequest(pending)
	d.markWorkerWaiting(ctx, rec, pending.Kind, raw, pending)
}

func (d *botDispatchService) mailBodyWithPending(ctx context.Context, rec BotDispatch, kind, report, errText, waitReason string, pending *WorkerPendingRequest) string {
	if pending == nil {
		return d.mailBody(rec, kind, report, errText, waitReason)
	}
	approvals := false
	if pending.Kind == "permission" && !pending.PersonOnly {
		approvals = d.coordinatorApprovals(ctx, rec)
	}
	var b strings.Builder
	fmt.Fprintf(&b, "[Worker needs input]\nWorker: %s — %s\n", rec.ID, rec.Title)
	fmt.Fprintf(&b, "Repo: %s/%s · branch %s\n", rec.TargetHostID, rec.RepoName, nonEmpty(rec.Branch, "?"))
	fmt.Fprintf(&b, "Worktree: %s\nStatus: waiting (%s)\n", nonEmpty(rec.WorktreePath, "?"), nonEmpty(pending.Kind, nonEmpty(waitReason, "input")))
	fmt.Fprintf(&b, "Request: %s\n", pending.RequestID)
	fmt.Fprintf(&b, "PersonOnly: %s\n", yesNo(pending.PersonOnly))
	if pending.Kind == "permission" {
		fmt.Fprintf(&b, "Coordinator approvals: %s\n", onOff(approvals))
		payload := pending.payloadMap()
		if title := payloadText(payload, "title"); title != "" {
			fmt.Fprintf(&b, "Title: %s\n", title)
		}
		if description := payloadText(payload, "description"); description != "" {
			fmt.Fprintf(&b, "Description: %s\n", description)
		}
		if action := pendingCommand(pending); action != "" {
			fmt.Fprintf(&b, "Action: %s\n", action)
		}
	} else {
		if question := pendingQuestion(pending); question != "" {
			fmt.Fprintf(&b, "Question: %s\n", question)
		}
		payload := pending.payloadMap()
		if description := payloadText(payload, "description"); description != "" {
			fmt.Fprintf(&b, "Description: %s\n", description)
		}
		if options := pendingOptionLines(pending); options != "" {
			fmt.Fprintf(&b, "Options:\n%s\n", options)
		}
	}
	brief := strings.TrimSpace(rec.Prompt)
	if len(brief) > 4000 {
		cut := brief[:4000]
		for len(cut) > 0 && !utf8.ValidString(cut) {
			cut = cut[:len(cut)-1]
		}
		brief = cut + "…"
	}
	if brief != "" {
		fmt.Fprintf(&b, "\nTask brief:\n%s\n", brief)
	}
	b.WriteString("\nThe request is already pinned in the person's chat; they can answer at any time and the first answer wins. Do not answer a request that requires a person.\n")
	if pending.PersonOnly {
		b.WriteString("This request is person-only. Do not call worker answer/approve/deny; end your turn.\n")
	} else if pending.Kind == "question" {
		fmt.Fprintf(&b, "If the answer is clear from the task brief or the person's messages, run `$ICODE_CLI_COMMAND worker answer %s --request %s --answer \"<answer>\" --reason \"<why>\"`. If not, run `$ICODE_CLI_COMMAND worker defer %s --request %s --reason \"<why>\"`. Do not guess.\n",
			rec.ID, pending.RequestID, rec.ID, pending.RequestID)
	} else if approvals {
		fmt.Fprintf(&b, "You may allow this single action with a reason: `$ICODE_CLI_COMMAND worker approve %s --request %s --reason \"<why>\"`, or deny: `$ICODE_CLI_COMMAND worker deny %s --request %s --reason \"<why>\"`. Never allow for the session; that always requires the person.\n",
			rec.ID, pending.RequestID, rec.ID, pending.RequestID)
	} else {
		fmt.Fprintf(&b, "You cannot allow while coordinator approvals are off. You may deny with a reason: `$ICODE_CLI_COMMAND worker deny %s --request %s --reason \"<why>\"`. Otherwise leave the decision to the person.\n",
			rec.ID, pending.RequestID)
	}
	fmt.Fprintf(&b, "\nUse `$ICODE_CLI_COMMAND worker read %s` for details.\n", rec.ID)
	return b.String()
}

func yesNo(value bool) string {
	if value {
		return "yes"
	}
	return "no"
}

func onOff(value bool) string {
	if value {
		return "on"
	}
	return "off"
}

func (d *botDispatchService) workerStats(ctx context.Context, rec BotDispatch) workerReportStats {
	var out workerReportStats
	if rec.TargetHostID == "" || rec.WorktreeID == "" {
		return out
	}
	if _, ok := d.s.hosts.Connection(rec.TargetHostID); !ok {
		return out
	}
	var result protocol.GitStatusResult
	if err := d.callHost(ctx, rec.TargetHostID, protocol.MethodGitStatus,
		protocol.GitStatusParams{WorktreeID: rec.WorktreeID, IncludeStats: true}, &result, 10*time.Second); err != nil {
		return out
	}
	paths := map[string]bool{}
	addEntries := func(entries []protocol.GitStatusEntry) {
		for _, entry := range entries {
			if entry.Path != "" {
				paths[entry.Path] = true
			}
			if entry.Additions != nil {
				out.additions += *entry.Additions
			}
			if entry.Deletions != nil {
				out.deletions += *entry.Deletions
			}
		}
	}
	addEntries(result.Staged)
	addEntries(result.Unstaged)
	addEntries(result.Untracked)
	addEntries(result.Conflicted)
	out.files = len(paths)
	return out
}

func (d *botDispatchService) enqueueWorkerReceipts(ctx context.Context, rec BotDispatch, requestID string, payload map[string]any, includeWorker bool) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	now := d.now().UTC()
	insert := func(hostID, sessionID string) {
		if hostID == "" || sessionID == "" {
			return
		}
		_, _ = d.s.store.insertBotWorkerReceipt(ctx, BotWorkerReceipt{
			DispatchID: rec.ID, RequestID: requestID, TargetHostID: hostID,
			TargetSessionID: sessionID, Payload: string(raw), State: botMailPending, CreatedAt: now,
		})
	}
	insert(rec.BotHostID, rec.BotChatID)
	if includeWorker {
		insert(rec.TargetHostID, rec.SessionID)
	}
}

func (d *botDispatchService) deliverPendingReceipts(ctx context.Context) {
	receipts, err := d.s.store.listPendingBotWorkerReceipts(ctx, 50)
	if err != nil || len(receipts) == 0 {
		return
	}
	for _, receipt := range receipts {
		if ctx.Err() != nil {
			return
		}
		if _, ok := d.s.hosts.Connection(receipt.TargetHostID); !ok {
			continue
		}
		var result map[string]any
		err := d.callHost(ctx, receipt.TargetHostID, protocol.MethodSessionChatActivity,
			protocol.SessionChatActivityParams{
				SessionID: receipt.TargetSessionID,
				OriginRef: receipt.DispatchID,
				Payload:   json.RawMessage(receipt.Payload),
			}, &result, 15*time.Second)
		now := d.now().UTC()
		if err != nil {
			code := rpcErrorCode(err)
			if code == protocol.ErrSessionNotFound || code == protocol.ErrNotChatSession {
				_ = d.s.store.markBotWorkerReceiptDropped(ctx, receipt.DispatchID, receipt.RequestID,
					receipt.TargetSessionID, "chat is no longer available", now)
			} else {
				d.s.logger.Debug("worker receipt delivery deferred", "worker", receipt.DispatchID, "error", err.Error())
			}
			continue
		}
		_ = d.s.store.markBotWorkerReceiptDelivered(ctx, receipt.DispatchID, receipt.RequestID,
			receipt.TargetSessionID, now)
	}
}

func decisionReceiptLabel(decision string) string {
	switch decision {
	case "allow":
		return "allow_once"
	case "always":
		return "allow_session"
	default:
		return "deny"
	}
}

func (d *botDispatchService) respondWorker(ctx context.Context, rec BotDispatch, pending *WorkerPendingRequest, input workerRespondInput, responder workerRespondActor) (WorkerSnapshot, error) {
	if rec.Status != botDispatchWaiting || pending == nil || pending.RequestID != input.RequestID {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrChatRequestResolved, "this worker request is no longer waiting")
	}
	if responder.bot {
		if responder.chatID != "" && responder.chatID != rec.BotChatID {
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrForbidden, "worker belongs to another Bot chat")
		}
		if pending.PersonOnly {
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrForbidden, "this request requires a person")
		}
	}
	answers := make([]string, 0, len(input.Answers))
	for _, answer := range input.Answers {
		if trimmed := strings.TrimSpace(answer); trimmed != "" {
			answers = append(answers, trimmed)
		}
	}
	reason := strings.TrimSpace(input.Reason)
	decision := strings.TrimSpace(input.Decision)
	switch pending.Kind {
	case "question":
		if len(answers) == 0 {
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "an answer is required")
		}
		if responder.bot && reason != "" && len(reason) > 2000 {
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "reason is too long")
		}
	case "permission":
		switch decision {
		case "allow", "always", "deny":
		default:
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "decision must be allow, always, or deny")
		}
		if responder.bot {
			if decision == "always" {
				return WorkerSnapshot{}, protocol.Errorf(protocol.ErrForbidden, "only a person can allow for the session")
			}
			if reason == "" {
				return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "a reason is required")
			}
			if decision == "allow" && !d.coordinatorApprovals(ctx, rec) {
				return WorkerSnapshot{}, protocol.Errorf(protocol.ErrForbidden, "coordinator approvals are off for this Bot")
			}
		}
	default:
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "unsupported worker request kind")
	}
	if rec.SessionID == "" {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "worker has no active session")
	}
	if _, ok := d.s.hosts.Connection(rec.TargetHostID); !ok {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrHostOffline, "target host is offline")
	}
	opCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	var err error
	if pending.Kind == "question" {
		err = d.callHost(opCtx, rec.TargetHostID, protocol.MethodSessionRespondQuestion,
			protocol.SessionRespondQuestionParams{SessionID: rec.SessionID, RequestID: pending.RequestID, Answers: answers},
			nil, 15*time.Second)
	} else {
		err = d.callHost(opCtx, rec.TargetHostID, protocol.MethodSessionRespondPermission,
			protocol.SessionRespondPermissionParams{SessionID: rec.SessionID, RequestID: pending.RequestID, Decision: decision},
			nil, 15*time.Second)
	}
	if err != nil {
		if rpcErrorCode(err) == protocol.ErrChatRequestResolved {
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrChatRequestResolved, "this worker request was already answered")
		}
		return WorkerSnapshot{}, err
	}
	now := d.now().UTC()
	_ = d.s.store.markBotDispatchActive(ctx, rec.ID, now)
	_ = d.s.store.dropPendingBotMailForDispatch(ctx, rec.ID, "worker request answered", now)
	actor := "you"
	if responder.bot {
		actor = "bot"
	}
	payload := map[string]any{
		"kind": "question_answered", "workerId": rec.ID, "workerTitle": rec.Title,
		"repo": rec.RepoName, "branch": rec.Branch, "requestId": pending.RequestID,
		"question": pendingQuestion(pending), "actor": actor, "reason": reason,
	}
	if pending.Kind == "question" {
		payload["answer"] = strings.Join(answers, "\n")
		if responder.bot {
			payload["source"] = "task"
		}
	} else {
		payload["kind"] = "permission_decided"
		payload["decision"] = decisionReceiptLabel(decision)
		if action := pendingCommand(pending); action != "" {
			payload["command"] = action
		}
	}
	d.enqueueWorkerReceipts(ctx, rec, pending.RequestID, payload, true)
	updated, err := d.s.store.getBotDispatch(ctx, rec.ID)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	return d.snapshot(updated, d.hostMap(ctx)), nil
}

func (d *botDispatchService) deferWorker(ctx context.Context, rec BotDispatch, pending *WorkerPendingRequest, reason string) (WorkerSnapshot, error) {
	if rec.Status != botDispatchWaiting || pending == nil || pending.RequestID == "" {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrChatRequestResolved, "this worker request is no longer waiting")
	}
	note := strings.TrimSpace(reason)
	if len(note) > 2000 {
		note = clipText(note, 2000)
	}
	pending.CoordinatorNote = note
	if err := d.s.store.setBotDispatchPendingRequest(ctx, rec.ID, encodeWorkerPendingRequest(pending), d.now().UTC()); err != nil {
		return WorkerSnapshot{}, err
	}
	updated, err := d.s.store.getBotDispatch(ctx, rec.ID)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	return d.snapshot(updated, d.hostMap(ctx)), nil
}

func (d *botDispatchService) reconcileResolvedWorkerRequest(ctx context.Context, rec BotDispatch, history *protocol.SessionChatHistoryResult, actor string) {
	pending := decodeWorkerPendingRequest(rec.PendingRequest)
	if pending == nil {
		return
	}
	var resolved *protocol.ChatRequestSnapshot
	for i := range history.Requests {
		if history.Requests[i].RequestID == pending.RequestID {
			resolved = &history.Requests[i]
			break
		}
	}
	if resolved == nil || resolved.State != "answered" {
		return
	}
	var response map[string]any
	if len(resolved.Response) > 0 {
		_ = json.Unmarshal(resolved.Response, &response)
	}
	payload := map[string]any{
		"workerId": rec.ID, "workerTitle": rec.Title, "repo": rec.RepoName,
		"branch": rec.Branch, "requestId": pending.RequestID, "actor": actor,
		"question": pendingQuestion(pending),
	}
	if pending.Kind == "question" {
		var answers []string
		switch raw := response["answers"].(type) {
		case []any:
			for _, entry := range raw {
				if text, ok := entry.(string); ok && strings.TrimSpace(text) != "" {
					answers = append(answers, text)
				}
			}
		case []string:
			answers = raw
		case string:
			if strings.TrimSpace(raw) != "" {
				answers = []string{raw}
			}
		}
		payload["kind"] = "question_answered"
		payload["answer"] = strings.Join(answers, "\n")
	} else {
		decision, _ := response["decision"].(string)
		payload["kind"] = "permission_decided"
		payload["decision"] = decisionReceiptLabel(decision)
		if action := pendingCommand(pending); action != "" {
			payload["command"] = action
		}
	}
	d.enqueueWorkerReceipts(ctx, rec, pending.RequestID, payload, true)
}

func (d *botDispatchService) recordWorkerStoppedReceipt(ctx context.Context, rec BotDispatch, pending *WorkerPendingRequest, actor string) {
	if pending == nil || pending.RequestID == "" {
		return
	}
	payload := map[string]any{
		"kind": "worker_stopped", "workerId": rec.ID, "workerTitle": rec.Title,
		"repo": rec.RepoName, "branch": rec.Branch, "requestId": pending.RequestID,
		"requestKind": pending.Kind, "question": pendingQuestion(pending), "actor": actor,
	}
	d.enqueueWorkerReceipts(ctx, rec, pending.RequestID, payload, false)
}

// respondUser handles a user decision on a waiting worker request.
func (d *botDispatchService) respondUser(ctx context.Context, hostID, botID, workerID string, input workerRespondInput) (WorkerSnapshot, error) {
	d.opMu.Lock()
	defer d.opMu.Unlock()
	rec, _, err := d.getScoped(ctx, hostID, botID, workerID)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	pending := decodeWorkerPendingRequest(rec.PendingRequest)
	if pending == nil || input.RequestID == "" || pending.RequestID != input.RequestID {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrChatRequestResolved, "this worker request is no longer waiting")
	}
	return d.respondWorker(ctx, rec, pending, input, workerRespondActor{hostID: hostID, botID: botID, workerID: workerID})
}

// respondBotCLI applies coordinator actions from the Bot chat token. The token
// chat must own the worker.
func (d *botDispatchService) respondBotCLI(ctx context.Context, auth botCLIAuth, workerID, action, requestID, answer, decision, reason string) (WorkerSnapshot, error) {
	d.opMu.Lock()
	defer d.opMu.Unlock()
	rec, _, err := d.getScoped(ctx, auth.HostID, auth.BotID, workerID)
	if err != nil {
		return WorkerSnapshot{}, err
	}
	if auth.ChatID != rec.BotChatID {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrForbidden, "worker belongs to another Bot chat")
	}
	pending := decodeWorkerPendingRequest(rec.PendingRequest)
	if pending == nil || requestID == "" || pending.RequestID != requestID {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrChatRequestResolved, "this worker request is no longer waiting")
	}
	if action == "defer" {
		return d.deferWorker(ctx, rec, pending, reason)
	}
	if pending.PersonOnly {
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrForbidden, "this request requires a person")
	}
	input := workerRespondInput{RequestID: requestID, Reason: reason}
	switch action {
	case "answer":
		if pending.Kind != "question" {
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "this worker is not asking a question")
		}
		input.Answers = []string{answer}
	case "approve":
		if pending.Kind != "permission" {
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "this worker is not asking for permission")
		}
		input.Decision = "allow"
	case "deny":
		if pending.Kind != "permission" {
			return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "this worker is not asking for permission")
		}
		input.Decision = "deny"
	default:
		return WorkerSnapshot{}, protocol.Errorf(protocol.ErrInvalidRequest, "unknown worker action")
	}
	return d.respondWorker(ctx, rec, pending, input, workerRespondActor{
		bot: true, chatID: auth.ChatID, hostID: auth.HostID, botID: auth.BotID, workerID: workerID,
	})
}
