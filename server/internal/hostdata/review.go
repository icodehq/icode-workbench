package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ErrReviewCommentSent means an edit targeted a review comment that already
// went out to an agent.
var ErrReviewCommentSent = errors.New("hostdata: review comment was already sent")

// ReviewSide is the diff side a review thread is anchored to.
type ReviewSide string

const (
	ReviewSideNew ReviewSide = "new"
	ReviewSideOld ReviewSide = "old"
)

// ReviewScope identifies which working-tree diff produced a note.
type ReviewScope string

const (
	ReviewScopeStaged    ReviewScope = "staged"
	ReviewScopeUnstaged  ReviewScope = "unstaged"
	ReviewScopeUntracked ReviewScope = "untracked"
	ReviewScopeConflict  ReviewScope = "conflict"
)

// ReviewComment is one message in a review thread.
type ReviewComment struct {
	ID              string
	Body            string
	CreatedAt       time.Time
	UpdatedAt       time.Time
	SentAt          *time.Time
	SentToSessionID string
	SentToLabel     string
}

// ReviewThread is one line-anchored review thread in a worktree.
type ReviewThread struct {
	ID         string
	WorktreeID string
	FilePath   string
	OldPath    string
	Side       ReviewSide
	Line       int
	Excerpt    string
	Scope      ReviewScope
	Comments   []ReviewComment
	ResolvedAt *time.Time
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

// ReviewFileView records that a reviewer marked one file as viewed for a diff
// hash. The diff hash lets a refreshed file reset its viewed state.
type ReviewFileView struct {
	WorktreeID string
	FilePath   string
	DiffHash   string
	ViewedAt   time.Time
}

// ReviewStore reads and writes worktree review threads.
type ReviewStore struct {
	q dbtx
}

func (s ReviewStore) ListThreads(ctx context.Context, worktreeID string) ([]ReviewThread, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT id, worktree_id, file_path, old_path, side, line, excerpt, scope,
       resolved_at, created_at, updated_at
FROM review_threads
WHERE worktree_id = ?
ORDER BY created_at, id`, worktreeID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	var threads []ReviewThread
	byID := make(map[string]int)
	for rows.Next() {
		thread, err := scanReviewThread(rows)
		if err != nil {
			rows.Close()
			return nil, mapSQLError(err)
		}
		thread.Comments = make([]ReviewComment, 0)
		byID[thread.ID] = len(threads)
		threads = append(threads, thread)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, mapSQLError(err)
	}
	// SQLite runs with one connection; close the thread cursor before reading comments.
	if err := rows.Close(); err != nil {
		return nil, mapSQLError(err)
	}
	if len(threads) == 0 {
		return threads, nil
	}
	crows, err := s.q.QueryContext(ctx, `
SELECT c.id, c.thread_id, c.body, c.created_at, c.updated_at,
       c.sent_at, c.sent_to_session_id, c.sent_to_label
FROM review_comments c
JOIN review_threads t ON t.id = c.thread_id
WHERE t.worktree_id = ?
ORDER BY c.created_at, c.id`, worktreeID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer crows.Close()
	for crows.Next() {
		comment, threadID, err := scanReviewCommentWithThread(crows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		if idx, ok := byID[threadID]; ok {
			threads[idx].Comments = append(threads[idx].Comments, comment)
		}
	}
	if err := crows.Err(); err != nil {
		return nil, mapSQLError(err)
	}
	return threads, nil
}

func (s ReviewStore) getThread(ctx context.Context, worktreeID, threadID string) (ReviewThread, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT id, worktree_id, file_path, old_path, side, line, excerpt, scope,
       resolved_at, created_at, updated_at
FROM review_threads
WHERE id = ? AND worktree_id = ?`, threadID, worktreeID)
	thread, err := scanReviewThread(row)
	if errors.Is(err, sql.ErrNoRows) {
		return ReviewThread{}, notFound("review thread", threadID)
	}
	if err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	thread.Comments = make([]ReviewComment, 0)
	rows, err := s.q.QueryContext(ctx, `
SELECT id, thread_id, body, created_at, updated_at,
       sent_at, sent_to_session_id, sent_to_label
FROM review_comments
WHERE thread_id = ?
ORDER BY created_at, id`, threadID)
	if err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	defer rows.Close()
	for rows.Next() {
		comment, _, err := scanReviewCommentWithThread(rows)
		if err != nil {
			return ReviewThread{}, mapSQLError(err)
		}
		thread.Comments = append(thread.Comments, comment)
	}
	if err := rows.Err(); err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	return thread, nil
}

// CreateThread inserts one thread and its first comment.
func (s ReviewStore) CreateThread(ctx context.Context, thread ReviewThread, comment ReviewComment) (ReviewThread, error) {
	if _, err := s.q.ExecContext(ctx, `
INSERT INTO review_threads (
  id, worktree_id, file_path, old_path, side, line, excerpt, scope,
  resolved_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
		thread.ID, thread.WorktreeID, thread.FilePath, thread.OldPath,
		string(thread.Side), thread.Line, thread.Excerpt, string(thread.Scope),
		epochMillis(thread.CreatedAt), epochMillis(thread.UpdatedAt)); err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	if _, err := s.q.ExecContext(ctx, `
INSERT INTO review_comments (
  id, thread_id, body, created_at, updated_at,
  sent_at, sent_to_session_id, sent_to_label
) VALUES (?, ?, ?, ?, ?, NULL, '', '')`,
		comment.ID, thread.ID, comment.Body,
		epochMillis(comment.CreatedAt), epochMillis(comment.UpdatedAt)); err != nil {
		_, _ = s.q.ExecContext(ctx, `DELETE FROM review_threads WHERE id = ?`, thread.ID)
		return ReviewThread{}, mapSQLError(err)
	}
	return s.getThread(ctx, thread.WorktreeID, thread.ID)
}

// AddComment appends a comment to an existing thread.
func (s ReviewStore) AddComment(ctx context.Context, worktreeID, threadID string, comment ReviewComment) (ReviewThread, error) {
	if _, err := s.getThread(ctx, worktreeID, threadID); err != nil {
		return ReviewThread{}, err
	}
	if _, err := s.q.ExecContext(ctx, `
INSERT INTO review_comments (
  id, thread_id, body, created_at, updated_at,
  sent_at, sent_to_session_id, sent_to_label
) VALUES (?, ?, ?, ?, ?, NULL, '', '')`,
		comment.ID, threadID, comment.Body,
		epochMillis(comment.CreatedAt), epochMillis(comment.UpdatedAt)); err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	// A reply is new feedback, so it reopens a resolved thread.
	if _, err := s.q.ExecContext(ctx,
		`UPDATE review_threads SET resolved_at = NULL, updated_at = ? WHERE id = ? AND worktree_id = ?`,
		epochMillis(comment.UpdatedAt), threadID, worktreeID); err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	return s.getThread(ctx, worktreeID, threadID)
}

// UpdateCommentBody edits an unsent comment. Sent comments are immutable.
func (s ReviewStore) UpdateCommentBody(ctx context.Context, worktreeID, threadID, commentID, body string, now time.Time) (ReviewThread, error) {
	if _, err := s.getThread(ctx, worktreeID, threadID); err != nil {
		return ReviewThread{}, err
	}
	var sentAt sql.NullInt64
	err := s.q.QueryRowContext(ctx, `
SELECT c.sent_at
FROM review_comments c
JOIN review_threads t ON t.id = c.thread_id
WHERE c.id = ? AND c.thread_id = ? AND t.worktree_id = ?`, commentID, threadID, worktreeID).Scan(&sentAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ReviewThread{}, notFound("review comment", commentID)
	}
	if err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	if sentAt.Valid {
		return ReviewThread{}, ErrReviewCommentSent
	}
	if _, err := s.q.ExecContext(ctx,
		`UPDATE review_comments SET body = ?, updated_at = ? WHERE id = ? AND thread_id = ? AND sent_at IS NULL`,
		body, epochMillis(now), commentID, threadID); err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	if _, err := s.q.ExecContext(ctx,
		`UPDATE review_threads SET updated_at = ? WHERE id = ? AND worktree_id = ?`,
		epochMillis(now), threadID, worktreeID); err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	return s.getThread(ctx, worktreeID, threadID)
}

// DeleteThread removes a thread and (by cascade) its comments.
func (s ReviewStore) DeleteThread(ctx context.Context, worktreeID, threadID string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx,
		`DELETE FROM review_threads WHERE id = ? AND worktree_id = ?`, threadID, worktreeID))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("review thread", threadID)
	}
	return nil
}

// SetThreadResolved resolves or reopens a thread.
func (s ReviewStore) SetThreadResolved(ctx context.Context, worktreeID, threadID string, resolved bool, now time.Time) (ReviewThread, error) {
	var resolvedAt any
	if resolved {
		resolvedAt = epochMillis(now)
	}
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE review_threads SET resolved_at = ?, updated_at = ?
WHERE id = ? AND worktree_id = ?`, resolvedAt, epochMillis(now), threadID, worktreeID))
	if err != nil {
		return ReviewThread{}, mapSQLError(err)
	}
	if !ok {
		return ReviewThread{}, notFound("review thread", threadID)
	}
	return s.getThread(ctx, worktreeID, threadID)
}

// MarkCommentsSent records delivery for the given unsent comments and returns
// the affected threads. Already-sent comments are left untouched.
func (s ReviewStore) MarkCommentsSent(ctx context.Context, worktreeID string, commentIDs []string, sessionID, label string, now time.Time) ([]ReviewThread, error) {
	if len(commentIDs) == 0 {
		return []ReviewThread{}, nil
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(commentIDs)), ",")
	args := make([]any, 0, len(commentIDs)+2)
	args = append(args, worktreeID)
	for _, id := range commentIDs {
		args = append(args, id)
	}
	threadRows, err := s.q.QueryContext(ctx, fmt.Sprintf(`
SELECT DISTINCT thread_id
FROM review_comments
WHERE thread_id IN (SELECT id FROM review_threads WHERE worktree_id = ?)
  AND id IN (%s)`, placeholders), args...)
	if err != nil {
		return nil, mapSQLError(err)
	}
	var threadIDs []string
	for threadRows.Next() {
		var threadID string
		if err := threadRows.Scan(&threadID); err != nil {
			threadRows.Close()
			return nil, mapSQLError(err)
		}
		threadIDs = append(threadIDs, threadID)
	}
	if err := threadRows.Err(); err != nil {
		threadRows.Close()
		return nil, mapSQLError(err)
	}
	threadRows.Close()
	if len(threadIDs) == 0 {
		return []ReviewThread{}, nil
	}
	updateArgs := make([]any, 0, len(commentIDs)+5)
	updateArgs = append(updateArgs, epochMillis(now), sessionID, label, worktreeID)
	for _, id := range commentIDs {
		updateArgs = append(updateArgs, id)
	}
	if _, err := s.q.ExecContext(ctx, fmt.Sprintf(`
UPDATE review_comments
SET sent_at = ?, sent_to_session_id = ?, sent_to_label = ?
WHERE sent_at IS NULL
  AND thread_id IN (SELECT id FROM review_threads WHERE worktree_id = ?)
  AND id IN (%s)`, placeholders), updateArgs...); err != nil {
		return nil, mapSQLError(err)
	}
	threadPlaceholders := strings.TrimSuffix(strings.Repeat("?,", len(threadIDs)), ",")
	threadArgs := make([]any, 0, len(threadIDs)+2)
	threadArgs = append(threadArgs, epochMillis(now), worktreeID)
	for _, id := range threadIDs {
		threadArgs = append(threadArgs, id)
	}
	if _, err := s.q.ExecContext(ctx, fmt.Sprintf(`
UPDATE review_threads SET updated_at = ?
WHERE worktree_id = ? AND id IN (%s)`, threadPlaceholders), threadArgs...); err != nil {
		return nil, mapSQLError(err)
	}
	out := make([]ReviewThread, 0, len(threadIDs))
	for _, threadID := range threadIDs {
		thread, err := s.getThread(ctx, worktreeID, threadID)
		if err != nil {
			return nil, err
		}
		out = append(out, thread)
	}
	return out, nil
}

// ListViews returns the files marked viewed in a worktree.
func (s ReviewStore) ListViews(ctx context.Context, worktreeID string) ([]ReviewFileView, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT worktree_id, file_path, diff_hash, viewed_at
FROM review_file_views
WHERE worktree_id = ?
ORDER BY file_path`, worktreeID)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []ReviewFileView
	for rows.Next() {
		var view ReviewFileView
		var viewedAt int64
		if err := rows.Scan(&view.WorktreeID, &view.FilePath, &view.DiffHash, &viewedAt); err != nil {
			return nil, mapSQLError(err)
		}
		view.ViewedAt = timeFromMillis(viewedAt)
		out = append(out, view)
	}
	if err := rows.Err(); err != nil {
		return nil, mapSQLError(err)
	}
	return out, nil
}

// SetFileViewed marks one file viewed for a diff hash, or clears the marker.
func (s ReviewStore) SetFileViewed(ctx context.Context, worktreeID, filePath, diffHash string, viewed bool, now time.Time) error {
	if !viewed {
		_, err := s.q.ExecContext(ctx,
			`DELETE FROM review_file_views WHERE worktree_id = ? AND file_path = ?`, worktreeID, filePath)
		return mapSQLError(err)
	}
	_, err := s.q.ExecContext(ctx, `
INSERT INTO review_file_views (worktree_id, file_path, diff_hash, viewed_at)
VALUES (?, ?, ?, ?)
ON CONFLICT(worktree_id, file_path) DO UPDATE SET
  diff_hash = excluded.diff_hash,
  viewed_at = excluded.viewed_at`,
		worktreeID, filePath, diffHash, epochMillis(now))
	return mapSQLError(err)
}

func scanReviewThread(row rowScanner) (ReviewThread, error) {
	var (
		thread     ReviewThread
		side       string
		scope      string
		resolvedAt sql.NullInt64
		createdAt  int64
		updatedAt  int64
	)
	if err := row.Scan(&thread.ID, &thread.WorktreeID, &thread.FilePath, &thread.OldPath,
		&side, &thread.Line, &thread.Excerpt, &scope, &resolvedAt, &createdAt, &updatedAt); err != nil {
		return ReviewThread{}, err
	}
	thread.Side = ReviewSide(side)
	thread.Scope = ReviewScope(scope)
	if resolvedAt.Valid {
		at := timeFromMillis(resolvedAt.Int64)
		thread.ResolvedAt = &at
	}
	thread.CreatedAt = timeFromMillis(createdAt)
	thread.UpdatedAt = timeFromMillis(updatedAt)
	return thread, nil
}

func scanReviewCommentWithThread(row interface{ Scan(...any) error }) (ReviewComment, string, error) {
	var (
		comment   ReviewComment
		threadID  string
		sentAt    sql.NullInt64
		createdAt int64
		updatedAt int64
	)
	if err := row.Scan(&comment.ID, &threadID, &comment.Body,
		&createdAt, &updatedAt,
		&sentAt, &comment.SentToSessionID, &comment.SentToLabel); err != nil {
		return ReviewComment{}, "", err
	}
	comment.CreatedAt = timeFromMillis(createdAt)
	comment.UpdatedAt = timeFromMillis(updatedAt)
	if sentAt.Valid {
		at := timeFromMillis(sentAt.Int64)
		comment.SentAt = &at
	}
	return comment, threadID, nil
}
