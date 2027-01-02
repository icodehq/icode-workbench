package api

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// BotGroup is one API-owned group chat room. The room's shared workspace and
// member seat sessions live on hosts; this row is the coordinator record.
type BotGroup struct {
	ID            string
	HostID        string
	Name          string
	Folder        string
	WorkspacePath string
	Stopped       bool
	StoppedAt     *time.Time
	ReplyMode     BotGroupReplyMode
	Revision      int
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// BotGroupMember is one Bot's membership snapshot in a room. Removed rows are
// kept so replies and receipts retain their attribution.
type BotGroupMember struct {
	ID                string
	GroupID           string
	BotHostID         string
	BotID             string
	Name              string
	Role              string
	AvatarShape       string
	AvatarColor       string
	AvatarSprite      string
	AvatarAccent      string
	SessionID         string
	StoppedThroughSeq int64
	JoinedAt          time.Time
	RemovedAt         *time.Time
}

// BotGroupPost is one post in a room. AuthorKind is empty for owner posts and
// "bot" for supervisor-authored posts.
type BotGroupPost struct {
	ID           string
	GroupID      string
	Seq          int64
	Text         string
	AuthorKind   string
	AuthorHostID string
	AuthorBotID  string
	AuthorName   string
	Command      *BotGroupCommand
	CreatedAt    time.Time
}

// BotGroupAttachment is one staged or sent pasted image for a room.
type BotGroupAttachment struct {
	ID        string
	GroupID   string
	PostID    string
	Name      string
	Mime      string
	Size      int64
	Path      string
	State     string
	CreatedAt time.Time
	SentAt    *time.Time
}

var errGroupAttachmentUnavailable = errors.New("api: group attachment is not available")

// BotGroupTurn is one member turn queued under a post.
type BotGroupTurn struct {
	ID                string
	PostID            string
	GroupID           string
	MemberID          string
	ParentTurnID      string
	Depth             int
	Attempt           int
	QueueSeq          int64
	Status            string
	TriggerKind       string
	DispatchID        string
	SessionID         string
	HostTurnID        string
	ReplyText         string
	Error             string
	PendingRequest    string
	ResolvedRequestID string
	RecreateAttempts  int
	Outcome           string
	DurationMs        int64
	FrozenJSON        string
	QueueText         string
	SteeredInto       string
	QueueRemoved      bool
	HandedOffJSON     string
	CreatedAt         time.Time
	StartedAt         *time.Time
	EndedAt           *time.Time
	UpdatedAt         time.Time
}

// BotGroupReceipt is one durable approval/answer receipt in a room.
type BotGroupReceipt struct {
	ID         string
	GroupID    string
	PostID     string
	TurnID     string
	RequestID  string
	Kind       string
	MemberName string
	Detail     string
	Decision   string
	Actor      string
	CreatedAt  time.Time
}

// BotGroupFileEntry is one workspace file attributed to a room member.
type BotGroupFileEntry struct {
	GroupID       string
	MemberID      string
	WorkspaceKind string
	HostID        string
	BotID         string
	Path          string
	Change        string
	UpdatedAt     time.Time
}

// BotGroupCleanup is a deferred host-side cleanup after a room is deleted.
type BotGroupCleanup struct {
	ID          string
	GroupID     string
	HostID      string
	BotID       string
	Kind        string
	Folder      string
	MembersJSON string
	KeepHistory bool
	Attempts    int
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

const (
	groupTurnQueued      = "queued"
	groupTurnWaitingHost = "waiting_host"
	groupTurnDelivering  = "delivering"
	groupTurnRunning     = "running"
	groupTurnWaiting     = "waiting"
	groupTurnCompleted   = "completed"
	groupTurnFailed      = "failed"
	groupTurnCancelled   = "cancelled"
)

const botGroupColumns = `id, host_id, name, folder, workspace_path, stopped, stopped_at, reply_mode, revision, created_at, updated_at`

func scanBotGroup(row interface{ Scan(...any) error }) (BotGroup, error) {
	var (
		rec                  BotGroup
		stopped              int
		stoppedAt            sql.NullInt64
		replyMode            string
		createdAt, updatedAt int64
	)
	if err := row.Scan(&rec.ID, &rec.HostID, &rec.Name, &rec.Folder, &rec.WorkspacePath,
		&stopped, &stoppedAt, &replyMode, &rec.Revision, &createdAt, &updatedAt); err != nil {
		return BotGroup{}, err
	}
	rec.Stopped = stopped != 0
	rec.StoppedAt = msTime(stoppedAt)
	rec.ReplyMode = decodeGroupReplyMode(replyMode)
	if rec.Revision <= 0 {
		rec.Revision = 1
	}
	rec.CreatedAt = timeFromMS(createdAt)
	rec.UpdatedAt = timeFromMS(updatedAt)
	return rec, nil
}

func (s *store) insertBotGroup(ctx context.Context, rec BotGroup) error {
	revision := rec.Revision
	if revision <= 0 {
		revision = 1
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_groups (`+botGroupColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.HostID, rec.Name, rec.Folder, rec.WorkspacePath,
		boolInt(rec.Stopped), msTimePtr(rec.StoppedAt), encodeGroupReplyMode(rec.ReplyMode),
		revision, ms(rec.CreatedAt), ms(rec.UpdatedAt))
	return err
}

func (s *store) getBotGroup(ctx context.Context, id string) (BotGroup, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+botGroupColumns+` FROM bot_groups WHERE id = ?`, id)
	rec, err := scanBotGroup(row)
	if errors.Is(err, sql.ErrNoRows) {
		return BotGroup{}, ErrNotFound
	}
	return rec, err
}

func (s *store) listBotGroups(ctx context.Context) ([]BotGroup, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupColumns+` FROM bot_groups
ORDER BY created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroup
	for rows.Next() {
		rec, err := scanBotGroup(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupsByHost(ctx context.Context, hostID string) ([]BotGroup, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupColumns+` FROM bot_groups
WHERE host_id = ? ORDER BY created_at, id`, hostID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroup
	for rows.Next() {
		rec, err := scanBotGroup(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) updateBotGroupName(ctx context.Context, id, name string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_groups SET name = ?, revision = revision + 1, updated_at = ? WHERE id = ?`,
		name, ms(now), id)
	return err
}

func (s *store) updateBotGroupReplyMode(ctx context.Context, id string, mode BotGroupReplyMode, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_groups SET reply_mode = ?, revision = revision + 1, updated_at = ? WHERE id = ?`,
		encodeGroupReplyMode(mode), ms(now), id)
	return err
}

func (s *store) setBotGroupStopped(ctx context.Context, id string, stopped bool, now time.Time) error {
	var stoppedAt any
	if stopped {
		stoppedAt = ms(now)
	}
	_, err := s.db.ExecContext(ctx, `UPDATE bot_groups
SET stopped = ?, stopped_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?`,
		boolInt(stopped), stoppedAt, ms(now), id)
	return err
}

func (s *store) bumpBotGroupRevision(ctx context.Context, id string, now time.Time) (int, error) {
	if _, err := s.db.ExecContext(ctx, `UPDATE bot_groups
SET revision = revision + 1, updated_at = ? WHERE id = ?`, ms(now), id); err != nil {
		return 0, err
	}
	var revision int
	if err := s.db.QueryRowContext(ctx, `SELECT revision FROM bot_groups WHERE id = ?`, id).Scan(&revision); err != nil {
		return 0, err
	}
	return revision, nil
}

func (s *store) setBotGroupMemberStoppedThrough(ctx context.Context, memberID string, seq int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_members SET stopped_through_seq = ? WHERE id = ?`, seq, memberID)
	return err
}

func (s *store) clearBotGroupMemberStoppedThrough(ctx context.Context, memberID string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_members SET stopped_through_seq = 0 WHERE id = ?`, memberID)
	return err
}

func (s *store) deleteBotGroup(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM bot_groups WHERE id = ?`, id)
	return err
}

const botGroupMemberColumns = `id, group_id, bot_host_id, bot_id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent,
 session_id, stopped_through_seq, joined_at, removed_at`

func scanBotGroupMember(row interface{ Scan(...any) error }) (BotGroupMember, error) {
	var (
		rec       BotGroupMember
		joinedAt  int64
		removedAt sql.NullInt64
	)
	if err := row.Scan(&rec.ID, &rec.GroupID, &rec.BotHostID, &rec.BotID, &rec.Name, &rec.Role,
		&rec.AvatarShape, &rec.AvatarColor, &rec.AvatarSprite, &rec.AvatarAccent, &rec.SessionID, &rec.StoppedThroughSeq, &joinedAt, &removedAt); err != nil {
		return BotGroupMember{}, err
	}
	rec.JoinedAt = timeFromMS(joinedAt)
	rec.RemovedAt = msTime(removedAt)
	return rec, nil
}

func (s *store) insertBotGroupMember(ctx context.Context, rec BotGroupMember) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_group_members (`+botGroupMemberColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.GroupID, rec.BotHostID, rec.BotID, rec.Name, rec.Role,
		rec.AvatarShape, rec.AvatarColor, rec.AvatarSprite, rec.AvatarAccent, rec.SessionID, rec.StoppedThroughSeq,
		ms(rec.JoinedAt), msTimePtr(rec.RemovedAt))
	return err
}

func (s *store) updateBotGroupMemberSession(ctx context.Context, id, sessionID string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_members SET session_id = ? WHERE id = ?`, sessionID, id)
	return err
}

func (s *store) getBotGroupMember(ctx context.Context, id string) (BotGroupMember, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+botGroupMemberColumns+` FROM bot_group_members WHERE id = ?`, id)
	rec, err := scanBotGroupMember(row)
	if errors.Is(err, sql.ErrNoRows) {
		return BotGroupMember{}, ErrNotFound
	}
	return rec, err
}

func (s *store) listBotGroupMembers(ctx context.Context, groupID string, includeRemoved bool) ([]BotGroupMember, error) {
	query := `SELECT ` + botGroupMemberColumns + ` FROM bot_group_members WHERE group_id = ?`
	if !includeRemoved {
		query += ` AND removed_at IS NULL`
	}
	query += ` ORDER BY joined_at, id`
	rows, err := s.db.QueryContext(ctx, query, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupMember
	for rows.Next() {
		rec, err := scanBotGroupMember(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupMembershipsForBot(ctx context.Context, hostID, botID string) ([]BotGroupMember, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupMemberColumns+`
FROM bot_group_members WHERE bot_host_id = ? AND bot_id = ? AND removed_at IS NULL
ORDER BY joined_at, id`, hostID, botID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupMember
	for rows.Next() {
		rec, err := scanBotGroupMember(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupMembershipsForHost(ctx context.Context, hostID string) ([]BotGroupMember, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupMemberColumns+`
FROM bot_group_members WHERE bot_host_id = ? AND removed_at IS NULL ORDER BY joined_at, id`, hostID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupMember
	for rows.Next() {
		rec, err := scanBotGroupMember(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) markBotGroupMemberRemoved(ctx context.Context, id string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_members SET removed_at = ? WHERE id = ? AND removed_at IS NULL`,
		ms(now), id)
	return err
}

func (s *store) deleteBotGroupMember(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM bot_group_members WHERE id = ?`, id)
	return err
}

const botGroupPostColumns = `id, group_id, seq, text, command_json,
 author_kind, author_host_id, author_bot_id, author_name, created_at`

func scanBotGroupPost(row interface{ Scan(...any) error }) (BotGroupPost, error) {
	var (
		rec         BotGroupPost
		commandJSON string
		createdAt   int64
	)
	if err := row.Scan(&rec.ID, &rec.GroupID, &rec.Seq, &rec.Text, &commandJSON,
		&rec.AuthorKind, &rec.AuthorHostID, &rec.AuthorBotID, &rec.AuthorName, &createdAt); err != nil {
		return BotGroupPost{}, err
	}
	rec.Command = decodeBotGroupCommand(commandJSON)
	rec.CreatedAt = timeFromMS(createdAt)
	return rec, nil
}

func (s *store) insertBotGroupPost(ctx context.Context, rec BotGroupPost) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_group_posts (`+botGroupPostColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.GroupID, rec.Seq, rec.Text, encodeBotGroupCommand(rec.Command),
		rec.AuthorKind, rec.AuthorHostID, rec.AuthorBotID, rec.AuthorName, ms(rec.CreatedAt))
	return err
}

// insertBotGroupPostWithAttachments inserts the post and marks every staged
// attachment as sent in one transaction. When any attachment is no longer
// staged for the group, nothing is written.
func (s *store) insertBotGroupPostWithAttachments(ctx context.Context, rec BotGroupPost, attachmentIDs []string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `INSERT INTO bot_group_posts (`+botGroupPostColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.GroupID, rec.Seq, rec.Text, encodeBotGroupCommand(rec.Command),
		rec.AuthorKind, rec.AuthorHostID, rec.AuthorBotID, rec.AuthorName, ms(rec.CreatedAt)); err != nil {
		return err
	}
	for _, attachmentID := range attachmentIDs {
		result, err := tx.ExecContext(ctx, `UPDATE bot_group_attachments
SET state = 'sent', post_id = ?, sent_at = ?
WHERE id = ? AND group_id = ? AND state = 'staged'`, rec.ID, ms(rec.CreatedAt), attachmentID, rec.GroupID)
		if err != nil {
			return err
		}
		changed, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if changed != 1 {
			return errGroupAttachmentUnavailable
		}
	}
	return tx.Commit()
}

const botGroupAttachmentColumns = `id, group_id, post_id, name, mime, size, path, state, created_at, sent_at`

func scanBotGroupAttachment(row interface{ Scan(...any) error }) (BotGroupAttachment, error) {
	var (
		rec       BotGroupAttachment
		createdAt int64
		sentAt    sql.NullInt64
	)
	if err := row.Scan(&rec.ID, &rec.GroupID, &rec.PostID, &rec.Name, &rec.Mime,
		&rec.Size, &rec.Path, &rec.State, &createdAt, &sentAt); err != nil {
		return BotGroupAttachment{}, err
	}
	rec.CreatedAt = timeFromMS(createdAt)
	rec.SentAt = msTime(sentAt)
	return rec, nil
}

func (s *store) insertBotGroupAttachment(ctx context.Context, rec BotGroupAttachment) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_group_attachments (`+botGroupAttachmentColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.GroupID, rec.PostID, rec.Name, rec.Mime, rec.Size, rec.Path, rec.State,
		ms(rec.CreatedAt), msTimePtr(rec.SentAt))
	return err
}

func (s *store) getBotGroupAttachment(ctx context.Context, groupID, id string) (BotGroupAttachment, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+botGroupAttachmentColumns+`
FROM bot_group_attachments WHERE group_id = ? AND id = ?`, groupID, id)
	rec, err := scanBotGroupAttachment(row)
	if errors.Is(err, sql.ErrNoRows) {
		return BotGroupAttachment{}, ErrNotFound
	}
	return rec, err
}

func (s *store) listBotGroupAttachmentsForGroup(ctx context.Context, groupID string) ([]BotGroupAttachment, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupAttachmentColumns+`
FROM bot_group_attachments WHERE group_id = ? ORDER BY created_at, id`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupAttachment
	for rows.Next() {
		rec, err := scanBotGroupAttachment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupAttachmentsForPost(ctx context.Context, postID string) ([]BotGroupAttachment, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupAttachmentColumns+`
FROM bot_group_attachments WHERE post_id = ? AND state = 'sent' ORDER BY created_at, id`, postID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupAttachment
	for rows.Next() {
		rec, err := scanBotGroupAttachment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupAttachmentsForPostIDs(ctx context.Context, postIDs []string) ([]BotGroupAttachment, error) {
	if len(postIDs) == 0 {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupAttachmentColumns+`
FROM bot_group_attachments WHERE post_id IN (`+sqlPlaceholders(len(postIDs))+`) AND state = 'sent'
ORDER BY created_at, id`, stringArgs(postIDs)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupAttachment
	for rows.Next() {
		rec, err := scanBotGroupAttachment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) countStagedBotGroupAttachments(ctx context.Context, groupID string) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM bot_group_attachments
WHERE group_id = ? AND state = 'staged'`, groupID).Scan(&count)
	return count, err
}

func (s *store) listStagedBotGroupAttachments(ctx context.Context, groupID string) ([]BotGroupAttachment, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupAttachmentColumns+`
FROM bot_group_attachments WHERE group_id = ? AND state = 'staged'
ORDER BY created_at, id`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupAttachment
	for rows.Next() {
		rec, err := scanBotGroupAttachment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// countStagedBotGroupAttachmentsAfter counts staged rows newer than cutoff.
// Expired rows are ignored even when their host cleanup is still pending.
func (s *store) countStagedBotGroupAttachmentsAfter(ctx context.Context, groupID string, cutoff time.Time) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM bot_group_attachments
WHERE group_id = ? AND state = 'staged' AND created_at > ?`, groupID, ms(cutoff)).Scan(&count)
	return count, err
}

func (s *store) deleteStagedBotGroupAttachment(ctx context.Context, groupID, id string) (bool, error) {
	result, err := s.db.ExecContext(ctx, `DELETE FROM bot_group_attachments
WHERE group_id = ? AND id = ? AND state = 'staged'`, groupID, id)
	if err != nil {
		return false, err
	}
	changed, err := result.RowsAffected()
	return changed > 0, err
}

func (s *store) getBotGroupPost(ctx context.Context, id string) (BotGroupPost, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+botGroupPostColumns+` FROM bot_group_posts WHERE id = ?`, id)
	rec, err := scanBotGroupPost(row)
	if errors.Is(err, sql.ErrNoRows) {
		return BotGroupPost{}, ErrNotFound
	}
	return rec, err
}

func (s *store) listBotGroupPosts(ctx context.Context, groupID string) ([]BotGroupPost, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupPostColumns+` FROM bot_group_posts
WHERE group_id = ? ORDER BY seq, id`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupPost
	for rows.Next() {
		rec, err := scanBotGroupPost(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// listBotGroupPostsPage reads up to limit posts older than beforeSequence
// (when > 0), newest first, then returns them in ascending seq order.
func (s *store) listBotGroupPostsPage(ctx context.Context, groupID string, beforeSequence int64, limit int) ([]BotGroupPost, error) {
	if limit <= 0 {
		return nil, nil
	}
	query := `SELECT ` + botGroupPostColumns + ` FROM bot_group_posts WHERE group_id = ?`
	args := []any{groupID}
	if beforeSequence > 0 {
		query += ` AND seq < ?`
		args = append(args, beforeSequence)
	}
	query += ` ORDER BY seq DESC, id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupPost
	for rows.Next() {
		rec, err := scanBotGroupPost(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for left, right := 0, len(out)-1; left < right; left, right = left+1, right-1 {
		out[left], out[right] = out[right], out[left]
	}
	return out, nil
}

func (s *store) hasEarlierBotGroupPost(ctx context.Context, groupID string, beforeSequence int64) (bool, error) {
	if beforeSequence <= 0 {
		return false, nil
	}
	var exists int
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM bot_group_posts
WHERE group_id = ? AND seq < ?)`, groupID, beforeSequence).Scan(&exists)
	return exists != 0, err
}

func sqlPlaceholders(count int) string {
	if count <= 0 {
		return ""
	}
	buf := make([]byte, 0, count*2)
	for index := 0; index < count; index++ {
		if index > 0 {
			buf = append(buf, ',')
		}
		buf = append(buf, '?')
	}
	return string(buf)
}

func stringArgs(values []string) []any {
	out := make([]any, len(values))
	for index, value := range values {
		out[index] = value
	}
	return out
}

func (s *store) listBotGroupPostsByIDs(ctx context.Context, ids []string) ([]BotGroupPost, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupPostColumns+` FROM bot_group_posts
WHERE id IN (`+sqlPlaceholders(len(ids))+`) ORDER BY seq, id`, stringArgs(ids)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupPost
	for rows.Next() {
		rec, err := scanBotGroupPost(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) maxBotGroupPostSeq(ctx context.Context, groupID string) (int64, error) {
	var seq sql.NullInt64
	err := s.db.QueryRowContext(ctx, `SELECT MAX(seq) FROM bot_group_posts WHERE group_id = ?`, groupID).Scan(&seq)
	if err != nil {
		return 0, err
	}
	if !seq.Valid {
		return 0, nil
	}
	return seq.Int64, nil
}

const botGroupTurnColumns = `id, post_id, group_id, member_id, parent_turn_id, depth, attempt,
 queue_seq, status, trigger_kind, dispatch_id, session_id, host_turn_id, reply_text, error,
 pending_request_json, resolved_request_id, recreate_attempts, outcome, duration_ms, frozen_json,
 queue_text, steered_into_turn_id, queue_removed, handed_off_json, created_at, started_at,
 ended_at, updated_at`

// botGroupTurnPageColumns omits frozen_json. Pages never embed frozen journals,
// and frozen rows can be megabytes of tool output; reading them for status,
// queue, or page queries would load the whole room's history just to discard it.
const botGroupTurnPageColumns = `id, post_id, group_id, member_id, parent_turn_id, depth, attempt,
 queue_seq, status, trigger_kind, dispatch_id, session_id, host_turn_id, reply_text, error,
 pending_request_json, resolved_request_id, recreate_attempts, outcome, duration_ms, '' AS frozen_json,
 queue_text, steered_into_turn_id, queue_removed, handed_off_json, created_at, started_at,
 ended_at, updated_at`

func scanBotGroupTurn(row interface{ Scan(...any) error }) (BotGroupTurn, error) {
	var (
		rec                  BotGroupTurn
		queueRemoved         int
		handedOff            string
		createdAt, updatedAt int64
		startedAt, endedAt   sql.NullInt64
	)
	if err := row.Scan(&rec.ID, &rec.PostID, &rec.GroupID, &rec.MemberID, &rec.ParentTurnID,
		&rec.Depth, &rec.Attempt, &rec.QueueSeq, &rec.Status, &rec.TriggerKind, &rec.DispatchID,
		&rec.SessionID, &rec.HostTurnID, &rec.ReplyText, &rec.Error, &rec.PendingRequest,
		&rec.ResolvedRequestID, &rec.RecreateAttempts, &rec.Outcome, &rec.DurationMs, &rec.FrozenJSON,
		&rec.QueueText, &rec.SteeredInto, &queueRemoved, &handedOff,
		&createdAt, &startedAt, &endedAt, &updatedAt); err != nil {
		return BotGroupTurn{}, err
	}
	rec.QueueRemoved = queueRemoved != 0
	rec.HandedOffJSON = handedOff
	if rec.HandedOffJSON == "" {
		rec.HandedOffJSON = "[]"
	}
	rec.CreatedAt = timeFromMS(createdAt)
	rec.StartedAt = msTime(startedAt)
	rec.EndedAt = msTime(endedAt)
	rec.UpdatedAt = timeFromMS(updatedAt)
	return rec, nil
}

func (s *store) insertBotGroupTurn(ctx context.Context, rec BotGroupTurn) error {
	handedOff := rec.HandedOffJSON
	if handedOff == "" {
		handedOff = "[]"
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_group_turns (`+botGroupTurnColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.PostID, rec.GroupID, rec.MemberID, rec.ParentTurnID, rec.Depth, rec.Attempt,
		rec.QueueSeq, rec.Status, rec.TriggerKind, rec.DispatchID, rec.SessionID, rec.HostTurnID,
		rec.ReplyText, rec.Error, rec.PendingRequest, rec.ResolvedRequestID, rec.RecreateAttempts,
		rec.Outcome, rec.DurationMs, rec.FrozenJSON, rec.QueueText, rec.SteeredInto,
		boolInt(rec.QueueRemoved), handedOff,
		ms(rec.CreatedAt), msTimePtr(rec.StartedAt), msTimePtr(rec.EndedAt), ms(rec.UpdatedAt))
	return err
}

func (s *store) getBotGroupTurn(ctx context.Context, id string) (BotGroupTurn, error) {
	row := s.db.QueryRowContext(ctx, `SELECT `+botGroupTurnColumns+` FROM bot_group_turns WHERE id = ?`, id)
	rec, err := scanBotGroupTurn(row)
	if errors.Is(err, sql.ErrNoRows) {
		return BotGroupTurn{}, ErrNotFound
	}
	return rec, err
}

func (s *store) listBotGroupTurnsForGroup(ctx context.Context, groupID string) ([]BotGroupTurn, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupTurnPageColumns+`
FROM bot_group_turns WHERE group_id = ? ORDER BY created_at, queue_seq, id`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupTurn
	for rows.Next() {
		rec, err := scanBotGroupTurn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupTurnsForPost(ctx context.Context, postID string) ([]BotGroupTurn, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupTurnPageColumns+`
FROM bot_group_turns WHERE post_id = ? ORDER BY queue_seq, id`, postID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupTurn
	for rows.Next() {
		rec, err := scanBotGroupTurn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupTurnsByPostIDs(ctx context.Context, postIDs []string) ([]BotGroupTurn, error) {
	if len(postIDs) == 0 {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupTurnPageColumns+`
FROM bot_group_turns WHERE post_id IN (`+sqlPlaceholders(len(postIDs))+`)
ORDER BY created_at, queue_seq, id`, stringArgs(postIDs)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupTurn
	for rows.Next() {
		rec, err := scanBotGroupTurn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupTurnsByIDs(ctx context.Context, ids []string) ([]BotGroupTurn, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupTurnPageColumns+`
FROM bot_group_turns WHERE id IN (`+sqlPlaceholders(len(ids))+`)`, stringArgs(ids)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupTurn
	for rows.Next() {
		rec, err := scanBotGroupTurn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupActiveTurnsForGroup(ctx context.Context, groupID string) ([]BotGroupTurn, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupTurnPageColumns+`
FROM bot_group_turns WHERE group_id = ? AND status IN ('delivering','running','waiting')
ORDER BY created_at, queue_seq, id`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupTurn
	for rows.Next() {
		rec, err := scanBotGroupTurn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupQueuedTurnsForGroup(ctx context.Context, groupID string) ([]BotGroupTurn, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupTurnPageColumns+`
FROM bot_group_turns WHERE group_id = ? AND status IN ('queued','waiting_host')
ORDER BY created_at, queue_seq, id`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupTurn
	for rows.Next() {
		rec, err := scanBotGroupTurn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// botGroupTranscriptVersion returns a cheap marker that changes whenever a
// room post, turn, receipt, attachment or worker link changes. It reads only
// scalar aggregates and never touches frozen_json payloads.
func (s *store) botGroupTranscriptVersion(ctx context.Context, groupID string) (string, int64, error) {
	var (
		latestSeq, postCount, turnCount, turnUpdated int64
		receiptCount, receiptCreated                 int64
		attachmentCount, attachmentSent              int64
		linkCount, linkUpdated                       int64
	)
	err := s.db.QueryRowContext(ctx, `SELECT
  COALESCE((SELECT MAX(seq) FROM bot_group_posts WHERE group_id = ?), 0),
  (SELECT COUNT(*) FROM bot_group_posts WHERE group_id = ?),
  (SELECT COUNT(*) FROM bot_group_turns WHERE group_id = ?),
  COALESCE((SELECT MAX(updated_at) FROM bot_group_turns WHERE group_id = ?), 0),
  (SELECT COUNT(*) FROM bot_group_receipts WHERE group_id = ?),
  COALESCE((SELECT MAX(created_at) FROM bot_group_receipts WHERE group_id = ?), 0),
  (SELECT COUNT(*) FROM bot_group_attachments WHERE group_id = ?),
  COALESCE((SELECT MAX(sent_at) FROM bot_group_attachments WHERE group_id = ?), 0),
  (SELECT COUNT(*) FROM bot_group_worker_links WHERE group_id = ?),
  COALESCE((SELECT MAX(updated_at) FROM bot_group_worker_links WHERE group_id = ?), 0)`,
		groupID, groupID, groupID, groupID, groupID, groupID, groupID, groupID, groupID, groupID,
	).Scan(&latestSeq, &postCount, &turnCount, &turnUpdated, &receiptCount, &receiptCreated,
		&attachmentCount, &attachmentSent, &linkCount, &linkUpdated)
	if err != nil {
		return "", 0, err
	}
	version := fmt.Sprintf("%d:%d:%d:%d:%d:%d:%d:%d:%d:%d",
		latestSeq, postCount, turnCount, turnUpdated, receiptCount, receiptCreated,
		attachmentCount, attachmentSent, linkCount, linkUpdated)
	return version, latestSeq, nil
}

func (s *store) listBotGroupRecentTurnsForGroup(ctx context.Context, groupID, memberID string, limit int) ([]BotGroupTurn, error) {
	if limit <= 0 {
		return nil, nil
	}
	query := `SELECT ` + botGroupTurnPageColumns + `
FROM bot_group_turns WHERE group_id = ? AND status IN ('completed','failed','cancelled')`
	args := []any{groupID}
	if memberID != "" {
		query += ` AND member_id = ?`
		args = append(args, memberID)
	}
	query += ` ORDER BY COALESCE(ended_at, updated_at) DESC, id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupTurn
	for rows.Next() {
		rec, err := scanBotGroupTurn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listActiveGroupTurnsForPoll(ctx context.Context) ([]BotGroupTurn, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupTurnPageColumns+`
FROM bot_group_turns WHERE status IN ('running','waiting') ORDER BY updated_at, created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupTurn
	for rows.Next() {
		rec, err := scanBotGroupTurn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listDeliverableGroupTurns(ctx context.Context) ([]BotGroupTurn, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT t.id, t.post_id, t.group_id, t.member_id,
 t.parent_turn_id, t.depth, t.attempt, t.queue_seq, t.status, t.trigger_kind, t.dispatch_id,
 t.session_id, t.host_turn_id, t.reply_text, t.error, t.pending_request_json, t.resolved_request_id,
 t.recreate_attempts, t.outcome, t.duration_ms, '' AS frozen_json, t.queue_text, t.steered_into_turn_id,
 t.queue_removed, t.handed_off_json, t.created_at, t.started_at, t.ended_at, t.updated_at
FROM bot_group_turns t JOIN bot_group_posts p ON p.id = t.post_id
WHERE t.status IN ('queued','waiting_host') ORDER BY p.created_at, p.seq, t.queue_seq, t.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupTurn
	for rows.Next() {
		rec, err := scanBotGroupTurn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) activeGroupMemberIDs(ctx context.Context) (map[string]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT DISTINCT member_id FROM bot_group_turns
WHERE status IN ('delivering','running','waiting')`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]bool)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

func (s *store) claimBotGroupTurn(ctx context.Context, id string, now time.Time) (bool, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'delivering', updated_at = ? WHERE id = ? AND status IN ('queued','waiting_host')`,
		ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

func (s *store) markBotGroupTurnWaitingHost(ctx context.Context, id string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'waiting_host', updated_at = ? WHERE id = ? AND status IN ('queued','waiting_host','delivering')`,
		ms(now), id)
	return err
}

func (s *store) markBotGroupTurnQueued(ctx context.Context, id string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'queued', updated_at = ? WHERE id = ? AND status = 'delivering'`,
		ms(now), id)
	return err
}

func (s *store) markBotGroupTurnRunning(ctx context.Context, id, sessionID, hostTurnID string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'running',
    session_id = CASE WHEN ? <> '' THEN ? ELSE session_id END,
    host_turn_id = ?, started_at = COALESCE(started_at, ?),
    error = '', pending_request_json = '', outcome = '', steered_into_turn_id = '',
    queue_removed = 0, updated_at = ?
WHERE id = ? AND status IN ('delivering','running','waiting','queued')`,
		sessionID, sessionID, hostTurnID, ms(now), ms(now), id)
	return err
}

func (s *store) markBotGroupTurnWaiting(ctx context.Context, id, pendingJSON string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'waiting', pending_request_json = ?, updated_at = ?
WHERE id = ? AND status IN ('running','waiting')`, pendingJSON, ms(now), id)
	return err
}

func (s *store) clearBotGroupTurnPending(ctx context.Context, id, resolvedRequestID string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'running', pending_request_json = '', resolved_request_id = ?, updated_at = ?
WHERE id = ? AND status IN ('running','waiting')`, resolvedRequestID, ms(now), id)
	return err
}

func (s *store) finishBotGroupTurn(
	ctx context.Context, id, status, reply, errText, outcome string,
	durationMs int64, frozenJSON string, now time.Time,
) (bool, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = ?, reply_text = ?, error = ?, pending_request_json = '', outcome = ?,
    duration_ms = ?, frozen_json = ?, ended_at = ?, updated_at = ?
WHERE id = ? AND status IN ('delivering','running','waiting')`,
		status, reply, errText, outcome, durationMs, frozenJSON, ms(now), ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

func (s *store) cancelBotGroupTurn(
	ctx context.Context, id, errText, outcome, frozenJSON string, durationMs int64, now time.Time,
) (bool, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'cancelled', error = ?, pending_request_json = '', outcome = ?,
    frozen_json = CASE WHEN ? <> '' THEN ? ELSE frozen_json END,
    duration_ms = CASE WHEN ? > 0 THEN ? ELSE duration_ms END,
    ended_at = ?, updated_at = ?
WHERE id = ? AND status IN ('queued','waiting_host','delivering','running','waiting')`,
		errText, outcome, frozenJSON, frozenJSON, durationMs, durationMs, ms(now), ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

func (s *store) requeueGroupTurnForRecreate(ctx context.Context, id string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'queued', session_id = '', host_turn_id = '', pending_request_json = '',
    resolved_request_id = '', outcome = '', frozen_json = '',
    started_at = NULL, ended_at = NULL, error = '', recreate_attempts = recreate_attempts + 1,
    updated_at = ?
WHERE id = ? AND status IN ('running','waiting')`, ms(now), id)
	return err
}

func (s *store) setBotGroupTurnQueueText(ctx context.Context, id, text string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET queue_text = ?, updated_at = ? WHERE id = ? AND status = 'queued'`, text, ms(now), id)
	return err
}

func (s *store) markBotGroupTurnSteered(ctx context.Context, id, activeHostTurnID string, now time.Time) (bool, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'completed', outcome = 'steered', steered_into_turn_id = ?, reply_text = '',
    error = '', pending_request_json = '', ended_at = ?, updated_at = ?
WHERE id = ? AND status = 'queued'`, activeHostTurnID, ms(now), ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

func (s *store) markBotGroupTurnQueueRemoved(ctx context.Context, id string, now time.Time) (bool, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET status = 'cancelled', outcome = 'removed_queue', queue_removed = 1,
    error = 'Removed from queue', pending_request_json = '', ended_at = ?, updated_at = ?
WHERE id = ? AND status = 'queued'`, ms(now), ms(now), id)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

func (s *store) setBotGroupHandedOff(ctx context.Context, id, handedOffJSON string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET handed_off_json = ?, updated_at = ? WHERE id = ?`, handedOffJSON, ms(now), id)
	return err
}

func (s *store) setBotGroupTurnResolvedRequest(ctx context.Context, id string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_turns
SET pending_request_json = '', status = 'running', updated_at = ? WHERE id = ?`, ms(now), id)
	return err
}

func (s *store) countGroupPostTurns(ctx context.Context, postID string) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM bot_group_turns
WHERE post_id = ? AND attempt = 1`, postID).Scan(&count)
	return count, err
}

func (s *store) countGroupMemberPostTurns(ctx context.Context, postID, memberID string) (int, error) {
	var count int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM bot_group_turns
WHERE post_id = ? AND member_id = ? AND attempt = 1`, postID, memberID).Scan(&count)
	return count, err
}

func (s *store) maxGroupPostQueueSeq(ctx context.Context, postID string) (int64, error) {
	var seq sql.NullInt64
	err := s.db.QueryRowContext(ctx, `SELECT MAX(queue_seq) FROM bot_group_turns WHERE post_id = ?`, postID).Scan(&seq)
	if err != nil {
		return 0, err
	}
	if !seq.Valid {
		return 0, nil
	}
	return seq.Int64, nil
}

func (s *store) maxGroupTurnAttempt(ctx context.Context, postID, memberID, parentTurnID string) (int, error) {
	var attempt sql.NullInt64
	err := s.db.QueryRowContext(ctx, `SELECT MAX(attempt) FROM bot_group_turns
WHERE post_id = ? AND member_id = ? AND parent_turn_id = ?`, postID, memberID, parentTurnID).Scan(&attempt)
	if err != nil {
		return 0, err
	}
	if !attempt.Valid {
		return 0, nil
	}
	return int(attempt.Int64), nil
}

func (s *store) insertBotGroupReceipt(ctx context.Context, rec BotGroupReceipt) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_group_receipts
(id, group_id, post_id, turn_id, request_id, kind, member_name, detail, decision, actor, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(turn_id, request_id) DO NOTHING`,
		rec.ID, rec.GroupID, rec.PostID, rec.TurnID, rec.RequestID, rec.Kind,
		rec.MemberName, rec.Detail, rec.Decision, rec.Actor, ms(rec.CreatedAt))
	return err
}

func (s *store) listBotGroupReceipts(ctx context.Context, groupID string) ([]BotGroupReceipt, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, group_id, post_id, turn_id, request_id, kind,
 member_name, detail, decision, actor, created_at
FROM bot_group_receipts WHERE group_id = ? ORDER BY created_at, id`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupReceipt
	for rows.Next() {
		var rec BotGroupReceipt
		var createdAt int64
		if err := rows.Scan(&rec.ID, &rec.GroupID, &rec.PostID, &rec.TurnID, &rec.RequestID,
			&rec.Kind, &rec.MemberName, &rec.Detail, &rec.Decision, &rec.Actor, &createdAt); err != nil {
			return nil, err
		}
		rec.CreatedAt = timeFromMS(createdAt)
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) listBotGroupReceiptsForPostIDs(ctx context.Context, postIDs []string) ([]BotGroupReceipt, error) {
	if len(postIDs) == 0 {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, group_id, post_id, turn_id, request_id, kind,
 member_name, detail, decision, actor, created_at
FROM bot_group_receipts WHERE post_id IN (`+sqlPlaceholders(len(postIDs))+`)
ORDER BY created_at, id`, stringArgs(postIDs)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupReceipt
	for rows.Next() {
		var rec BotGroupReceipt
		var createdAt int64
		if err := rows.Scan(&rec.ID, &rec.GroupID, &rec.PostID, &rec.TurnID, &rec.RequestID,
			&rec.Kind, &rec.MemberName, &rec.Detail, &rec.Decision, &rec.Actor, &createdAt); err != nil {
			return nil, err
		}
		rec.CreatedAt = timeFromMS(createdAt)
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) upsertBotGroupFileIndex(ctx context.Context, rec BotGroupFileEntry) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_group_file_index
(group_id, member_id, workspace_kind, host_id, bot_id, path, change, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(group_id, member_id, path) DO UPDATE SET
  workspace_kind = excluded.workspace_kind,
  host_id = excluded.host_id,
  bot_id = excluded.bot_id,
  change = excluded.change,
  updated_at = excluded.updated_at`,
		rec.GroupID, rec.MemberID, rec.WorkspaceKind, rec.HostID, rec.BotID, rec.Path, rec.Change, ms(rec.UpdatedAt))
	return err
}

// listBotGroupFileIndexPage reads one file-index page. Bot-workspace entries
// for removed members stay excluded from the index (they no longer have a live
// seat), and the filter runs in SQL so large indexes are not loaded whole.
func (s *store) listBotGroupFileIndexPage(
	ctx context.Context, groupID string, offset, limit int,
) ([]BotGroupFileEntry, bool, error) {
	if limit <= 0 {
		return nil, false, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT f.group_id, f.member_id, f.workspace_kind, f.host_id, f.bot_id,
 f.path, f.change, f.updated_at FROM bot_group_file_index f
 LEFT JOIN bot_group_members m ON m.id = f.member_id AND m.group_id = f.group_id
 WHERE f.group_id = ? AND (f.workspace_kind <> 'bot' OR (m.id IS NOT NULL AND m.removed_at IS NULL))
 ORDER BY f.path, f.updated_at, f.member_id LIMIT ? OFFSET ?`, groupID, limit+1, offset)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	out := make([]BotGroupFileEntry, 0, limit)
	for rows.Next() {
		var rec BotGroupFileEntry
		var updatedAt int64
		if err := rows.Scan(&rec.GroupID, &rec.MemberID, &rec.WorkspaceKind, &rec.HostID,
			&rec.BotID, &rec.Path, &rec.Change, &updatedAt); err != nil {
			return nil, false, err
		}
		rec.UpdatedAt = timeFromMS(updatedAt)
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	hasMore := len(out) > limit
	if hasMore {
		out = out[:limit]
	}
	return out, hasMore, nil
}

const botGroupCleanupColumns = `id, group_id, host_id, bot_id, kind, folder, members_json, keep_history, attempts, created_at, updated_at`

func scanBotGroupCleanup(row interface{ Scan(...any) error }) (BotGroupCleanup, error) {
	var (
		rec                  BotGroupCleanup
		keepHistory          int
		createdAt, updatedAt int64
	)
	if err := row.Scan(&rec.ID, &rec.GroupID, &rec.HostID, &rec.BotID, &rec.Kind, &rec.Folder,
		&rec.MembersJSON, &keepHistory, &rec.Attempts, &createdAt, &updatedAt); err != nil {
		return BotGroupCleanup{}, err
	}
	rec.KeepHistory = keepHistory != 0
	rec.CreatedAt = timeFromMS(createdAt)
	rec.UpdatedAt = timeFromMS(updatedAt)
	return rec, nil
}

func (s *store) insertBotGroupCleanup(ctx context.Context, rec BotGroupCleanup) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO bot_group_cleanups (`+botGroupCleanupColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.GroupID, rec.HostID, rec.BotID, rec.Kind, rec.Folder, rec.MembersJSON,
		boolInt(rec.KeepHistory), rec.Attempts, ms(rec.CreatedAt), ms(rec.UpdatedAt))
	return err
}

func (s *store) listBotGroupCleanups(ctx context.Context, limit int) ([]BotGroupCleanup, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+botGroupCleanupColumns+`
FROM bot_group_cleanups ORDER BY created_at, id LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []BotGroupCleanup
	for rows.Next() {
		rec, err := scanBotGroupCleanup(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *store) deleteBotGroupCleanup(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM bot_group_cleanups WHERE id = ?`, id)
	return err
}

func (s *store) markBotGroupCleanupAttempt(ctx context.Context, id string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE bot_group_cleanups
SET attempts = attempts + 1, updated_at = ? WHERE id = ?`, ms(now), id)
	return err
}

// updateBotGroupMemberProfile refreshes active room-member snapshots after a
// Bot edits its identity, so group marks and reply heads follow the new
// sprite/accent/name without rejoining.
func (s *store) updateBotGroupMemberProfile(ctx context.Context, hostID, botID, name, role, shape, color, sprite, accent string) error {
	_, err := s.db.ExecContext(ctx, `
UPDATE bot_group_members SET
  name = ?, role = ?, avatar_shape = ?, avatar_color = ?, avatar_sprite = ?, avatar_accent = ?
WHERE bot_host_id = ? AND bot_id = ? AND removed_at IS NULL`,
		name, role, shape, color, sprite, accent, hostID, botID)
	return err
}
