package api

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// errGroupWorkerGone marks a worker report whose room, member, or post is no
// longer available. The worker mail is dropped instead of retried forever.
var errGroupWorkerGone = errors.New("group worker report is no longer deliverable")

// enqueueWorkerReportTurn wakes the member in its room post when a worker it
// dispatched reports back. The prompt builder reads the worker's current state
// through turn.DispatchID, and the room snapshot renders the card under the
// turn that started it.
func (g *botGroupService) enqueueWorkerReportTurn(ctx context.Context, link BotGroupWorkerLink) (string, error) {
	g.opMu.Lock()
	defer g.opMu.Unlock()
	group, err := g.s.store.getBotGroup(ctx, link.GroupID)
	if err != nil {
		return "", fmt.Errorf("%w: %v", errGroupWorkerGone, err)
	}
	if group.Stopped {
		return "", fmt.Errorf("%w: the room is stopped", errGroupWorkerGone)
	}
	member, err := g.s.store.getBotGroupMember(ctx, link.MemberID)
	if err != nil || member.RemovedAt != nil || member.GroupID != group.ID {
		return "", fmt.Errorf("%w: the member is no longer in the room", errGroupWorkerGone)
	}
	post, err := g.s.store.getBotGroupPost(ctx, link.PostID)
	if err != nil || post.GroupID != group.ID {
		return "", fmt.Errorf("%w: the post is no longer in the room", errGroupWorkerGone)
	}
	now := g.now().UTC()
	queueSeq, err := g.s.store.maxGroupPostQueueSeq(ctx, post.ID)
	if err != nil {
		return "", err
	}
	turn := BotGroupTurn{
		ID: "gturn_" + randomHex(12), PostID: post.ID, GroupID: group.ID,
		MemberID: member.ID, ParentTurnID: "", Depth: 0, Attempt: 1,
		QueueSeq: queueSeq + 1, Status: groupTurnQueued,
		TriggerKind: groupTriggerWorkerReport, DispatchID: link.DispatchID,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := g.s.store.insertBotGroupTurn(ctx, turn); err != nil {
		return "", err
	}
	g.hub.markAll()
	g.hub.markGroup(group.ID)
	return turn.ID, nil
}

// providerErrorReply recognizes a provider error printed as the assistant's
// only reply. Harnesses occasionally surface an API error as message text; it
// must become a failed turn with actionable copy, never a completed reply.
func providerErrorReply(text string) (string, bool) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" || len(trimmed) > 4000 {
		return "", false
	}
	lines := strings.Split(trimmed, "\n")
	if len(lines) > 2 {
		return "", false
	}
	first := strings.TrimSpace(lines[0])
	lower := strings.ToLower(first)
	if !strings.HasPrefix(lower, "api error:") {
		return "", false
	}
	rest := strings.TrimSpace(first[len("api error:"):])
	status := ""
	if len(rest) >= 3 {
		if code, err := strconv.Atoi(rest[:3]); err == nil && code >= 400 && code <= 599 {
			status = rest[:3]
		}
	}
	if status == "402" || strings.Contains(lower, "insufficient balance") {
		return "The model provider rejected the request: insufficient balance (402). Check the provider in Settings → Providers, then retry.", true
	}
	if status != "" {
		return fmt.Sprintf("The model provider returned an error (HTTP %s). Try again or check the provider in Settings → Providers.", status), true
	}
	return "The model provider returned an error. Try again or check the provider in Settings → Providers.", true
}
