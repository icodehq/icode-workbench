package host

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	maxReviewBodyRunes    = 2000
	maxReviewExcerptRunes = 500
	maxReviewPathBytes    = 4096
)

func (a *Agent) reviewStore() (hostdata.ReviewStore, error) {
	if a.store == nil {
		return hostdata.ReviewStore{}, protocol.Errorf(protocol.ErrInternal, "review notes are unavailable")
	}
	return a.store.Review(), nil
}

func (a *Agent) ensureReviewWorktree(ctx context.Context, worktreeID string) error {
	if a.store == nil {
		return protocol.Errorf(protocol.ErrInternal, "review notes are unavailable")
	}
	if _, err := a.store.Worktrees().Get(ctx, worktreeID); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return protocol.Errorf(protocol.ErrWorktreeNotFound, "worktree not found")
		}
		return err
	}
	return nil
}

func reviewBody(raw string) (string, error) {
	body := strings.TrimSpace(raw)
	if body == "" {
		return "", protocol.InvalidParamsError("review comment is empty")
	}
	if utf8.RuneCountInString(body) > maxReviewBodyRunes {
		return "", protocol.InvalidParamsError("review comment is too long")
	}
	return body, nil
}

func reviewPath(raw string, required bool) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		if required {
			return "", protocol.InvalidParamsError("review file path is empty")
		}
		return "", nil
	}
	if strings.IndexByte(value, 0) >= 0 || len(value) > maxReviewPathBytes {
		return "", protocol.InvalidParamsError("invalid review file path")
	}
	return value, nil
}

func reviewExcerpt(raw string) (string, error) {
	if utf8.RuneCountInString(raw) > maxReviewExcerptRunes {
		return "", protocol.InvalidParamsError("review excerpt is too long")
	}
	if strings.IndexByte(raw, 0) >= 0 {
		return "", protocol.InvalidParamsError("invalid review excerpt")
	}
	return raw, nil
}

func reviewSide(raw string) (hostdata.ReviewSide, error) {
	switch hostdata.ReviewSide(raw) {
	case hostdata.ReviewSideNew, hostdata.ReviewSideOld:
		return hostdata.ReviewSide(raw), nil
	default:
		return "", protocol.InvalidParamsError("invalid review side")
	}
}

func reviewScope(raw string) (hostdata.ReviewScope, error) {
	switch hostdata.ReviewScope(raw) {
	case hostdata.ReviewScopeStaged, hostdata.ReviewScopeUnstaged,
		hostdata.ReviewScopeUntracked, hostdata.ReviewScopeConflict:
		return hostdata.ReviewScope(raw), nil
	default:
		return "", protocol.InvalidParamsError("invalid review scope")
	}
}

func reviewRPCError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, hostdata.ErrNotFound):
		return protocol.Errorf(protocol.ErrReviewNotFound, "review item not found")
	case errors.Is(err, hostdata.ErrReviewCommentSent):
		return protocol.Errorf(protocol.ErrReviewCommentSent, "review comment was already sent")
	case errors.Is(err, hostdata.ErrForeignKey), errors.Is(err, hostdata.ErrConstraint),
		errors.Is(err, hostdata.ErrConflict):
		return protocol.Errorf(protocol.ErrInvalidRequest, "invalid review update")
	default:
		return err
	}
}

func wireMillis(t time.Time) int64 { return t.UnixMilli() }

func wireMillisPtr(t *time.Time) *int64 {
	if t == nil {
		return nil
	}
	value := t.UnixMilli()
	return &value
}

func toWireReviewComment(comment hostdata.ReviewComment) protocol.ReviewCommentSnapshot {
	return protocol.ReviewCommentSnapshot{
		ID:              comment.ID,
		Body:            comment.Body,
		CreatedAt:       wireMillis(comment.CreatedAt),
		UpdatedAt:       wireMillis(comment.UpdatedAt),
		SentAt:          wireMillisPtr(comment.SentAt),
		SentToSessionID: comment.SentToSessionID,
		SentToLabel:     comment.SentToLabel,
	}
}

func toWireReviewThread(thread hostdata.ReviewThread) protocol.ReviewThreadSnapshot {
	comments := make([]protocol.ReviewCommentSnapshot, 0, len(thread.Comments))
	for _, comment := range thread.Comments {
		comments = append(comments, toWireReviewComment(comment))
	}
	return protocol.ReviewThreadSnapshot{
		ID:         thread.ID,
		WorktreeID: thread.WorktreeID,
		FilePath:   thread.FilePath,
		OldPath:    thread.OldPath,
		Side:       string(thread.Side),
		Line:       thread.Line,
		Excerpt:    thread.Excerpt,
		Scope:      string(thread.Scope),
		Comments:   comments,
		ResolvedAt: wireMillisPtr(thread.ResolvedAt),
		CreatedAt:  wireMillis(thread.CreatedAt),
		UpdatedAt:  wireMillis(thread.UpdatedAt),
	}
}

func toWireReviewThreads(threads []hostdata.ReviewThread) []protocol.ReviewThreadSnapshot {
	out := make([]protocol.ReviewThreadSnapshot, 0, len(threads))
	for _, thread := range threads {
		out = append(out, toWireReviewThread(thread))
	}
	return out
}

func toWireReviewViews(views []hostdata.ReviewFileView) []protocol.ReviewFileViewSnapshot {
	out := make([]protocol.ReviewFileViewSnapshot, 0, len(views))
	for _, view := range views {
		out = append(out, protocol.ReviewFileViewSnapshot{
			FilePath: view.FilePath,
			DiffHash: view.DiffHash,
			ViewedAt: wireMillis(view.ViewedAt),
		})
	}
	return out
}

func (a *Agent) handleReviewList(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.ReviewListParams
	if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
		return nil, protocol.InvalidParamsError("invalid review list request")
	}
	store, err := a.reviewStore()
	if err != nil {
		return nil, err
	}
	threads, err := store.ListThreads(ctx, request.WorktreeID)
	if err != nil {
		return nil, reviewRPCError(err)
	}
	views, err := store.ListViews(ctx, request.WorktreeID)
	if err != nil {
		return nil, reviewRPCError(err)
	}
	return protocol.ReviewListResult{
		Threads: toWireReviewThreads(threads),
		Views:   toWireReviewViews(views),
	}, nil
}

func (a *Agent) handleReviewCreateThread(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.ReviewCreateThreadParams
	if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
		return nil, protocol.InvalidParamsError("invalid review thread request")
	}
	filePath, err := reviewPath(request.FilePath, true)
	if err != nil {
		return nil, err
	}
	oldPath, err := reviewPath(request.OldPath, false)
	if err != nil {
		return nil, err
	}
	side, err := reviewSide(request.Side)
	if err != nil {
		return nil, err
	}
	scope, err := reviewScope(request.Scope)
	if err != nil {
		return nil, err
	}
	excerpt, err := reviewExcerpt(request.Excerpt)
	if err != nil {
		return nil, err
	}
	body, err := reviewBody(request.Body)
	if err != nil {
		return nil, err
	}
	if request.Line <= 0 || request.Line > 10_000_000 {
		return nil, protocol.InvalidParamsError("invalid review line")
	}
	if err := a.ensureReviewWorktree(ctx, request.WorktreeID); err != nil {
		return nil, err
	}
	store, err := a.reviewStore()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	thread, err := store.CreateThread(ctx, hostdata.ReviewThread{
		ID:         protocol.NewID("rvt_"),
		WorktreeID: request.WorktreeID,
		FilePath:   filePath,
		OldPath:    oldPath,
		Side:       side,
		Line:       request.Line,
		Excerpt:    excerpt,
		Scope:      scope,
		CreatedAt:  now,
		UpdatedAt:  now,
	}, hostdata.ReviewComment{
		ID:        protocol.NewID("rvc_"),
		Body:      body,
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		return nil, reviewRPCError(err)
	}
	return protocol.ReviewThreadResult{Thread: toWireReviewThread(thread)}, nil
}

func (a *Agent) handleReviewAddComment(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.ReviewAddCommentParams
	if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.ThreadID == "" {
		return nil, protocol.InvalidParamsError("invalid review comment request")
	}
	body, err := reviewBody(request.Body)
	if err != nil {
		return nil, err
	}
	store, err := a.reviewStore()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	thread, err := store.AddComment(ctx, request.WorktreeID, request.ThreadID, hostdata.ReviewComment{
		ID:        protocol.NewID("rvc_"),
		Body:      body,
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		return nil, reviewRPCError(err)
	}
	return protocol.ReviewThreadResult{Thread: toWireReviewThread(thread)}, nil
}

func (a *Agent) handleReviewUpdateComment(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.ReviewUpdateCommentParams
	if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" ||
		request.ThreadID == "" || request.CommentID == "" {
		return nil, protocol.InvalidParamsError("invalid review comment update request")
	}
	body, err := reviewBody(request.Body)
	if err != nil {
		return nil, err
	}
	store, err := a.reviewStore()
	if err != nil {
		return nil, err
	}
	thread, err := store.UpdateCommentBody(ctx, request.WorktreeID, request.ThreadID, request.CommentID, body, time.Now().UTC())
	if err != nil {
		return nil, reviewRPCError(err)
	}
	return protocol.ReviewThreadResult{Thread: toWireReviewThread(thread)}, nil
}

func (a *Agent) handleReviewDeleteThread(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.ReviewThreadParams
	if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.ThreadID == "" {
		return nil, protocol.InvalidParamsError("invalid review thread request")
	}
	store, err := a.reviewStore()
	if err != nil {
		return nil, err
	}
	if err := store.DeleteThread(ctx, request.WorktreeID, request.ThreadID); err != nil {
		return nil, reviewRPCError(err)
	}
	return protocol.ReviewThreadDeleteResult{Deleted: true}, nil
}

func (a *Agent) handleReviewSetResolved(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.ReviewSetResolvedParams
	if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" || request.ThreadID == "" {
		return nil, protocol.InvalidParamsError("invalid review resolve request")
	}
	store, err := a.reviewStore()
	if err != nil {
		return nil, err
	}
	thread, err := store.SetThreadResolved(ctx, request.WorktreeID, request.ThreadID, request.Resolved, time.Now().UTC())
	if err != nil {
		return nil, reviewRPCError(err)
	}
	return protocol.ReviewThreadResult{Thread: toWireReviewThread(thread)}, nil
}

func (a *Agent) handleReviewMarkSent(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.ReviewMarkSentParams
	if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
		return nil, protocol.InvalidParamsError("invalid review send request")
	}
	if len(request.CommentIDs) == 0 {
		return protocol.ReviewMarkSentResult{Threads: []protocol.ReviewThreadSnapshot{}}, nil
	}
	if len(request.CommentIDs) > 1000 {
		return nil, protocol.InvalidParamsError("too many review comments")
	}
	store, err := a.reviewStore()
	if err != nil {
		return nil, err
	}
	threads, err := store.MarkCommentsSent(ctx, request.WorktreeID, request.CommentIDs, request.SessionID, request.Label, time.Now().UTC())
	if err != nil {
		return nil, reviewRPCError(err)
	}
	return protocol.ReviewMarkSentResult{Threads: toWireReviewThreads(threads)}, nil
}

func (a *Agent) handleReviewSetView(ctx context.Context, params json.RawMessage) (any, error) {
	var request protocol.ReviewSetViewParams
	if err := protocol.Decode(params, &request); err != nil || request.WorktreeID == "" {
		return nil, protocol.InvalidParamsError("invalid review view request")
	}
	filePath, err := reviewPath(request.FilePath, true)
	if err != nil {
		return nil, err
	}
	if len(request.DiffHash) > 256 {
		return nil, protocol.InvalidParamsError("invalid review diff hash")
	}
	if err := a.ensureReviewWorktree(ctx, request.WorktreeID); err != nil {
		return nil, err
	}
	store, err := a.reviewStore()
	if err != nil {
		return nil, err
	}
	if err := store.SetFileViewed(ctx, request.WorktreeID, filePath, request.DiffHash, request.Viewed, time.Now().UTC()); err != nil {
		return nil, reviewRPCError(err)
	}
	views, err := store.ListViews(ctx, request.WorktreeID)
	if err != nil {
		return nil, reviewRPCError(err)
	}
	return protocol.ReviewSetViewResult{Views: toWireReviewViews(views)}, nil
}
