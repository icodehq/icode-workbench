package hostdata

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// BotStore reads and writes global Bots on this host.
type BotStore struct {
	q dbtx
}

// List returns every Bot ordered by creation time.
func (s BotStore) List(ctx context.Context) ([]Bot, error) {
	rows, err := s.q.QueryContext(ctx, `
SELECT id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent, harness,
       COALESCE(provider_id, '') AS provider_id, permission_mode, model, instructions,
       workspace_path, workspace_path_key, workspace_managed, coordinator_approvals,
       manage_bots_enabled, manage_bots_max_sub_bots, manage_bots_max_depth,
       created_by_host_id, created_by_bot_id, created_at, updated_at
FROM bots ORDER BY created_at, id`)
	if err != nil {
		return nil, mapSQLError(err)
	}
	defer rows.Close()
	var out []Bot
	for rows.Next() {
		bot, err := scanBot(rows)
		if err != nil {
			return nil, mapSQLError(err)
		}
		out = append(out, bot)
	}
	return out, mapSQLError(rows.Err())
}

// Get returns one Bot by ID.
func (s BotStore) Get(ctx context.Context, id string) (Bot, error) {
	row := s.q.QueryRowContext(ctx, `
SELECT id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent, harness,
       COALESCE(provider_id, '') AS provider_id, permission_mode, model, instructions,
       workspace_path, workspace_path_key, workspace_managed, coordinator_approvals,
       manage_bots_enabled, manage_bots_max_sub_bots, manage_bots_max_depth,
       created_by_host_id, created_by_bot_id, created_at, updated_at
FROM bots WHERE id = ?`, id)
	bot, err := scanBot(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Bot{}, notFound("bot", id)
	}
	return bot, mapSQLError(err)
}

// Insert inserts a Bot.
func (s BotStore) Insert(ctx context.Context, bot Bot) error {
	_, err := s.q.ExecContext(ctx, `
INSERT INTO bots (
  id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent, harness, provider_id,
  permission_mode, model, instructions, workspace_path, workspace_path_key,
  workspace_managed, coordinator_approvals, manage_bots_enabled, manage_bots_max_sub_bots,
  manage_bots_max_depth, created_by_host_id, created_by_bot_id, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		bot.ID, bot.Name, bot.Role, bot.AvatarShape, bot.AvatarColor, bot.AvatarSprite, bot.AvatarAccent, bot.Harness,
		nullString(bot.ProviderID), bot.PermissionMode, bot.Model, bot.Instructions,
		bot.WorkspacePath, bot.WorkspacePathKey, boolInt(bot.WorkspaceManaged),
		boolInt(bot.CoordinatorApprovals), boolInt(bot.ManageBotsEnabled), bot.ManageBotsMaxSubBots,
		bot.ManageBotsMaxDepth, bot.CreatedByHostID, bot.CreatedByBotID,
		epochMillis(bot.CreatedAt), epochMillis(bot.UpdatedAt))
	return mapSQLError(err)
}

// Update writes the mutable Bot fields.
func (s BotStore) Update(ctx context.Context, bot Bot) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `
UPDATE bots SET
  name = ?, role = ?, avatar_shape = ?, avatar_color = ?, avatar_sprite = ?, avatar_accent = ?, harness = ?,
  provider_id = ?, permission_mode = ?, model = ?, instructions = ?,
  workspace_path = ?, workspace_path_key = ?, workspace_managed = ?,
  coordinator_approvals = ?, manage_bots_enabled = ?, manage_bots_max_sub_bots = ?,
  manage_bots_max_depth = ?, created_by_host_id = ?, created_by_bot_id = ?, updated_at = ?
WHERE id = ?`,
		bot.Name, bot.Role, bot.AvatarShape, bot.AvatarColor, bot.AvatarSprite, bot.AvatarAccent, bot.Harness,
		nullString(bot.ProviderID), bot.PermissionMode, bot.Model, bot.Instructions,
		bot.WorkspacePath, bot.WorkspacePathKey, boolInt(bot.WorkspaceManaged),
		boolInt(bot.CoordinatorApprovals), boolInt(bot.ManageBotsEnabled), bot.ManageBotsMaxSubBots,
		bot.ManageBotsMaxDepth, bot.CreatedByHostID, bot.CreatedByBotID,
		epochMillis(bot.UpdatedAt), bot.ID))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("bot", bot.ID)
	}
	return nil
}

// Delete removes a Bot row. Sessions must already be removed first.
func (s BotStore) Delete(ctx context.Context, id string) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `DELETE FROM bots WHERE id = ?`, id))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("bot", id)
	}
	return nil
}

// Touch updates updated_at without changing fields.
func (s BotStore) Touch(ctx context.Context, id string, now time.Time) error {
	ok, err := rowsAffected(s.q.ExecContext(ctx, `UPDATE bots SET updated_at = ? WHERE id = ?`, epochMillis(now), id))
	if err != nil {
		return mapSQLError(err)
	}
	if !ok {
		return notFound("bot", id)
	}
	return nil
}

func scanBot(row rowScanner) (Bot, error) {
	var (
		bot           Bot
		managed       int
		approvals     int
		manageEnabled int
		createdAt     int64
		updatedAt     int64
	)
	if err := row.Scan(
		&bot.ID, &bot.Name, &bot.Role, &bot.AvatarShape, &bot.AvatarColor, &bot.AvatarSprite, &bot.AvatarAccent, &bot.Harness,
		&bot.ProviderID, &bot.PermissionMode, &bot.Model, &bot.Instructions,
		&bot.WorkspacePath, &bot.WorkspacePathKey, &managed, &approvals,
		&manageEnabled, &bot.ManageBotsMaxSubBots, &bot.ManageBotsMaxDepth,
		&bot.CreatedByHostID, &bot.CreatedByBotID, &createdAt, &updatedAt,
	); err != nil {
		return Bot{}, err
	}
	bot.WorkspaceManaged = managed != 0
	bot.CoordinatorApprovals = approvals != 0
	bot.ManageBotsEnabled = manageEnabled != 0
	bot.CreatedAt = timeFromMillis(createdAt)
	bot.UpdatedAt = timeFromMillis(updatedAt)
	return bot, nil
}
