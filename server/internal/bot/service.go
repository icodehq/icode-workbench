// Package bot owns global Bot identities and their private workspaces on a
// host. Bot chat sessions are regular chat sessions linked by sessions.bot_id.
package bot

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/botavatar"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

var (
	ErrInvalidRequest            = errors.New("bot: invalid request")
	ErrNotFound                  = errors.New("bot: not found")
	ErrConflict                  = errors.New("bot: conflict")
	ErrWorkspaceInUse            = errors.New("bot: workspace path is already used")
	ErrWorkspaceChange           = errors.New("bot: workspace path cannot change after chats exist")
	ErrSessionsUnavailable       = errors.New("bot: session service is unavailable")
	ErrHarnessSwitchConfirmation = errors.New("bot: switching the agent requires confirmation while this bot has an active chat")
	ErrChatStarting              = errors.New("bot: a chat is still starting")
	ErrProviderInvalid           = errors.New("bot: provider is invalid")
)

var avatarShapes = map[string]bool{
	"orb": true, "squircle": true, "hex": true, "drop": true,
	"cloud": true, "capsule": true, "ghost": true, "bloom": true,
}

var avatarColors = map[string]bool{
	"ink": true, "graphite": true, "slate": true, "cobalt": true, "teal": true,
	"moss": true, "amber": true, "clay": true, "rose": true, "plum": true,
}

var permissionModes = map[string]bool{
	"ask": true, "accept-edits": true, "auto": true, "full-access": true,
}

const (
	maxNameRunes                = 80
	maxRoleRunes                = 160
	maxInstructionsBytes        = 32 * 1024
	maxModelRunes               = 120
	DefaultManageBotsMaxSubBots = 5
	DefaultManageBotsMaxDepth   = 1
	MaxManageBotsSubBots        = 20
	MaxManageBotsDepth          = 1
)

// ManageBotsInput is the owner-granted capability for a supervisor Bot.
type ManageBotsInput struct {
	Enabled    bool
	MaxSubBots int
	MaxDepth   int
}

// LineageInput names the supervisor Bot that created another Bot.
type LineageInput struct {
	HostID string
	BotID  string
}

// DefaultManageBots is the capability applied to a new Bot without one.
func DefaultManageBots() ManageBotsInput {
	return ManageBotsInput{MaxSubBots: DefaultManageBotsMaxSubBots, MaxDepth: DefaultManageBotsMaxDepth}
}

func validateManageBots(value ManageBotsInput) error {
	if value.MaxSubBots < 0 || value.MaxSubBots > MaxManageBotsSubBots {
		return fmt.Errorf("%w: maxSubBots must be between 0 and %d", ErrInvalidRequest, MaxManageBotsSubBots)
	}
	if value.MaxDepth < 0 || value.MaxDepth > MaxManageBotsDepth {
		return fmt.Errorf("%w: maxDepth must be between 0 and %d", ErrInvalidRequest, MaxManageBotsDepth)
	}
	return nil
}

// CreateInput describes one new Bot. Empty WorkspacePath selects the managed
// default directory.
type CreateInput struct {
	Name                 string
	Role                 string
	AvatarShape          string
	AvatarColor          string
	AvatarSprite         string
	AvatarAccent         string
	Harness              string
	ProviderID           string
	PermissionMode       string
	Model                string
	Instructions         string
	WorkspacePath        string
	CoordinatorApprovals bool
	ManageBots           *ManageBotsInput
	CreatedBy            *LineageInput
}

// UpdateInput is a partial Bot update. Nil leaves the field unchanged.
type UpdateInput struct {
	Name                 *string
	Role                 *string
	AvatarShape          *string
	AvatarColor          *string
	AvatarSprite         *string
	AvatarAccent         *string
	Harness              *string
	ProviderID           *string
	PermissionMode       *string
	Model                *string
	Instructions         *string
	WorkspacePath        *string
	CoordinatorApprovals *bool
	ManageBots           *ManageBotsInput
	// ConfirmHarnessSwitch acknowledges archiving active Bot chats and starting
	// a new Home chat when the harness changes.
	ConfirmHarnessSwitch bool
}

// UpdateResult is one applied Bot update. Session is set only when a
// confirmed harness switch replaced active chats with a new Home chat.
type UpdateResult struct {
	Bot     hostdata.Bot
	Session *session.Snapshot
}

// SessionControl is the session service subset the Bot service needs.
type SessionControl interface {
	Create(ctx context.Context, req session.CreateRequest) (session.LaunchResult, error)
	ListByBot(ctx context.Context, botID string) ([]session.Snapshot, error)
	ListAllByBot(ctx context.Context, botID string) ([]session.Snapshot, error)
	Stop(ctx context.Context, id string) (session.Snapshot, error)
	Resume(ctx context.Context, id string) (session.LaunchResult, error)
	Remove(ctx context.Context, id string) (session.RemoveResult, error)
	Archive(ctx context.Context, id string) (session.Snapshot, error)
	Unarchive(ctx context.Context, id string) (session.Snapshot, error)
	UpdateChatPermissionMode(ctx context.Context, id string, mode session.ChatPermissionMode) (session.ChatPermissionMode, error)
}

type Options struct {
	Store *hostdata.Store
	// DataDir is the host data directory. Default workspace root is
	// <DataDir>/bots.
	DataDir       string
	WorkspaceRoot string
	Now           func() time.Time
	// NewID is optional; tests can make IDs deterministic.
	NewID func(prefix string) string
	// AssignAvatar is optional; tests can inject the default avatar picked
	// for a new Bot that did not choose one.
	AssignAvatar func(name, role, id string) (sprite, accent string)
	// ProviderHarness resolves an explicit provider ID to the harness it belongs
	// to so updates and chat replacement reject stale providers before any
	// change. Nil skips provider validation.
	ProviderHarness func(ctx context.Context, providerID string) (string, error)
}

type Service struct {
	opts Options

	mu       sync.Mutex
	sessions SessionControl

	// removeAll and retrySleep are seams for the group workspace delete retry
	// tests. Production uses os.RemoveAll and time.Sleep.
	removeAll  func(string) error
	retrySleep func(time.Duration)
}

func New(opts Options) (*Service, error) {
	if opts.Store == nil {
		return nil, fmt.Errorf("%w: store is required", ErrInvalidRequest)
	}
	if opts.DataDir == "" && opts.WorkspaceRoot == "" {
		return nil, fmt.Errorf("%w: data dir or workspace root is required", ErrInvalidRequest)
	}
	if opts.WorkspaceRoot == "" {
		opts.WorkspaceRoot = filepath.Join(opts.DataDir, "bots")
	}
	if !filepath.IsAbs(opts.WorkspaceRoot) {
		return nil, fmt.Errorf("%w: workspace root must be absolute", ErrInvalidRequest)
	}
	opts.WorkspaceRoot = filepath.Clean(opts.WorkspaceRoot)
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.NewID == nil {
		opts.NewID = randomID
	}
	return &Service{opts: opts, removeAll: os.RemoveAll, retrySleep: time.Sleep}, nil
}

// AttachSessions connects the session service after construction (the session
// service resolves Bot workspaces through this service).
func (s *Service) AttachSessions(sessions SessionControl) {
	s.mu.Lock()
	s.sessions = sessions
	s.mu.Unlock()
}

func (s *Service) WorkspaceRoot() string { return s.opts.WorkspaceRoot }

// ResolveBotWorkspace implements session.BotWorkspaceResolver.
func (s *Service) ResolveBotWorkspace(ctx context.Context, botID string) (session.BotWorkspaceTarget, error) {
	rec, err := s.opts.Store.Bots().Get(ctx, botID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return session.BotWorkspaceTarget{}, session.ErrBotNotFound
		}
		return session.BotWorkspaceTarget{}, err
	}
	return session.BotWorkspaceTarget{
		Path: rec.WorkspacePath, Instructions: rec.Instructions, ManageBots: rec.ManageBotsEnabled,
	}, nil
}

// List returns every Bot on this host with its resolved avatar identity.
func (s *Service) List(ctx context.Context) ([]hostdata.Bot, error) {
	bots, err := s.opts.Store.Bots().List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]hostdata.Bot, len(bots))
	for index, rec := range bots {
		out[index] = resolveBotAvatar(rec)
	}
	return out, nil
}

func (s *Service) Get(ctx context.Context, id string) (hostdata.Bot, error) {
	rec, err := s.opts.Store.Bots().Get(ctx, id)
	if errors.Is(err, hostdata.ErrNotFound) {
		return hostdata.Bot{}, ErrNotFound
	}
	if err != nil {
		return hostdata.Bot{}, err
	}
	return resolveBotAvatar(rec), nil
}

// resolveBotAvatar returns a copy whose AvatarSprite/AvatarAccent are always
// valid. Bots created before Prompt Sprites store empty columns and resolve
// deterministically from legacy shape/color, name and id.
func resolveBotAvatar(rec hostdata.Bot) hostdata.Bot {
	identity := botavatar.Resolve(rec.AvatarSprite, rec.AvatarAccent, rec.AvatarShape, rec.AvatarColor, rec.Name, rec.Role, rec.ID)
	rec.AvatarSprite = identity.Sprite
	rec.AvatarAccent = identity.Accent
	return rec
}

// createAvatarIdentity validates explicit Prompt Sprite fields, maps legacy
// shape/color deterministically, or picks the injected/default identity for a
// new Bot. mirrorLegacy is true when legacy fields should be overwritten so
// old clients still see a coherent shape/color.
func (s *Service) createAvatarIdentity(rawSprite, rawAccent, shape, color, name, role, id string, legacyProvided bool) (botavatar.Identity, bool, error) {
	sprite := strings.TrimSpace(rawSprite)
	accent := strings.TrimSpace(rawAccent)
	if sprite != "" && !botavatar.IsSprite(sprite) {
		return botavatar.Identity{}, false, fmt.Errorf("%w: unknown avatar sprite", ErrInvalidRequest)
	}
	if accent != "" && !botavatar.IsAccent(accent) {
		return botavatar.Identity{}, false, fmt.Errorf("%w: unknown avatar accent", ErrInvalidRequest)
	}
	if sprite != "" || accent != "" {
		if sprite == "" {
			sprite = s.injectedAvatar(name, role, id).Sprite
		}
		if accent == "" {
			accent = botavatar.DefaultAccent(sprite)
		}
		return botavatar.Identity{Sprite: sprite, Accent: accent}, true, nil
	}
	if s.opts.AssignAvatar != nil {
		if assigned := s.injectedAvatar(name, role, id); botavatar.IsSprite(assigned.Sprite) && botavatar.IsAccent(assigned.Accent) {
			return assigned, true, nil
		}
	}
	if legacyProvided {
		// An old client chose legacy shape/color; derive one stable Prompt
		// Sprite identity while keeping its legacy fields intact.
		return botavatar.Resolve("", "", shape, color, name, role, id), false, nil
	}
	return botavatar.Default(name, role, id), true, nil
}

func (s *Service) injectedAvatar(name, role, id string) botavatar.Identity {
	if s.opts.AssignAvatar != nil {
		if sprite, accent := s.opts.AssignAvatar(name, role, id); botavatar.IsSprite(sprite) && botavatar.IsAccent(accent) {
			return botavatar.Identity{Sprite: sprite, Accent: accent}
		}
	}
	return botavatar.Default(name, role, id)
}

// Create validates inputs, prepares the workspace directory, and inserts the
// Bot row.
func (s *Service) Create(ctx context.Context, input CreateInput) (hostdata.Bot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.opts.Now().UTC()
	name := strings.TrimSpace(input.Name)
	role := strings.TrimSpace(input.Role)
	if name == "" || utf8.RuneCountInString(name) > maxNameRunes {
		return hostdata.Bot{}, fmt.Errorf("%w: name must be 1-%d characters", ErrInvalidRequest, maxNameRunes)
	}
	if utf8.RuneCountInString(role) > maxRoleRunes {
		return hostdata.Bot{}, fmt.Errorf("%w: role is too long", ErrInvalidRequest)
	}
	shape := strings.TrimSpace(input.AvatarShape)
	if shape == "" {
		shape = "orb"
	}
	color := strings.TrimSpace(input.AvatarColor)
	if color == "" {
		color = "ink"
	}
	if !avatarShapes[shape] || !avatarColors[color] {
		return hostdata.Bot{}, fmt.Errorf("%w: unknown avatar", ErrInvalidRequest)
	}
	harness := strings.TrimSpace(input.Harness)
	if harness == "" {
		return hostdata.Bot{}, fmt.Errorf("%w: harness is required", ErrInvalidRequest)
	}
	mode := strings.TrimSpace(input.PermissionMode)
	if mode == "" {
		mode = "ask"
	}
	if !permissionModes[mode] {
		return hostdata.Bot{}, fmt.Errorf("%w: unknown permission mode", ErrInvalidRequest)
	}
	model := strings.TrimSpace(input.Model)
	if utf8.RuneCountInString(model) > maxModelRunes {
		return hostdata.Bot{}, fmt.Errorf("%w: model is too long", ErrInvalidRequest)
	}
	if len(input.Instructions) > maxInstructionsBytes {
		return hostdata.Bot{}, fmt.Errorf("%w: instructions are too long", ErrInvalidRequest)
	}
	manageBots := DefaultManageBots()
	if input.ManageBots != nil {
		manageBots = *input.ManageBots
	}
	if err := validateManageBots(manageBots); err != nil {
		return hostdata.Bot{}, err
	}
	createdByHost, createdByBot := "", ""
	if input.CreatedBy != nil {
		createdByHost = strings.TrimSpace(input.CreatedBy.HostID)
		createdByBot = strings.TrimSpace(input.CreatedBy.BotID)
		if createdByHost == "" || createdByBot == "" {
			return hostdata.Bot{}, fmt.Errorf("%w: createdBy hostId and botId are required", ErrInvalidRequest)
		}
		if manageBots.Enabled {
			return hostdata.Bot{}, fmt.Errorf("%w: a bot-created bot cannot manage bots", ErrInvalidRequest)
		}
	}
	botID, err := s.uniqueBotID(ctx, name)
	if err != nil {
		return hostdata.Bot{}, err
	}
	legacyProvided := strings.TrimSpace(input.AvatarShape) != "" || strings.TrimSpace(input.AvatarColor) != ""
	identity, mirrorLegacy, err := s.createAvatarIdentity(
		input.AvatarSprite, input.AvatarAccent, shape, color, name, role, botID, legacyProvided,
	)
	if err != nil {
		return hostdata.Bot{}, err
	}
	if mirrorLegacy {
		shape, color = botavatar.LegacyFor(identity.Sprite, identity.Accent)
	}
	workspacePath, managed, createdDir, err := s.prepareWorkspace(ctx, botID, input.WorkspacePath)
	if err != nil {
		return hostdata.Bot{}, err
	}
	rec := hostdata.Bot{
		ID: botID, Name: name, Role: role, AvatarShape: shape, AvatarColor: color,
		AvatarSprite: identity.Sprite, AvatarAccent: identity.Accent,
		Harness: harness, ProviderID: strings.TrimSpace(input.ProviderID),
		PermissionMode: mode, Model: model, Instructions: input.Instructions,
		WorkspacePath: workspacePath, WorkspacePathKey: hostdata.PathKey(workspacePath),
		WorkspaceManaged: managed, CoordinatorApprovals: input.CoordinatorApprovals,
		ManageBotsEnabled: manageBots.Enabled, ManageBotsMaxSubBots: manageBots.MaxSubBots,
		ManageBotsMaxDepth: manageBots.MaxDepth,
		CreatedByHostID:    createdByHost, CreatedByBotID: createdByBot,
		CreatedAt: now, UpdatedAt: now,
	}
	if err := s.opts.Store.Bots().Insert(ctx, rec); err != nil {
		if createdDir {
			_ = os.RemoveAll(workspacePath)
		}
		if errors.Is(err, hostdata.ErrConflict) {
			return hostdata.Bot{}, ErrWorkspaceInUse
		}
		return hostdata.Bot{}, err
	}
	return rec, nil
}

// Update applies a partial Bot update and returns the stored record. Changing
// the harness while active non-group chats exist requires ConfirmHarnessSwitch:
// the current chats are archived (keeping their transcripts) and a new Home
// chat is launched with the new configuration. Any failure restores the old
// Bot configuration and chats.
func (s *Service) Update(ctx context.Context, id string, input UpdateInput) (UpdateResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, err := s.opts.Store.Bots().Get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return UpdateResult{}, ErrNotFound
		}
		return UpdateResult{}, err
	}
	oldRec := rec
	if input.Name != nil {
		name := strings.TrimSpace(*input.Name)
		if name == "" || utf8.RuneCountInString(name) > maxNameRunes {
			return UpdateResult{}, fmt.Errorf("%w: name must be 1-%d characters", ErrInvalidRequest, maxNameRunes)
		}
		rec.Name = name
	}
	if input.Role != nil {
		role := strings.TrimSpace(*input.Role)
		if utf8.RuneCountInString(role) > maxRoleRunes {
			return UpdateResult{}, fmt.Errorf("%w: role is too long", ErrInvalidRequest)
		}
		rec.Role = role
	}
	legacyAvatarTouched := false
	if input.AvatarShape != nil {
		shape := strings.TrimSpace(*input.AvatarShape)
		if !avatarShapes[shape] {
			return UpdateResult{}, fmt.Errorf("%w: unknown avatar shape", ErrInvalidRequest)
		}
		rec.AvatarShape = shape
		legacyAvatarTouched = true
	}
	if input.AvatarColor != nil {
		color := strings.TrimSpace(*input.AvatarColor)
		if !avatarColors[color] {
			return UpdateResult{}, fmt.Errorf("%w: unknown avatar color", ErrInvalidRequest)
		}
		rec.AvatarColor = color
		legacyAvatarTouched = true
	}
	if input.AvatarSprite != nil || input.AvatarAccent != nil {
		current := botavatar.Resolve(rec.AvatarSprite, rec.AvatarAccent, rec.AvatarShape, rec.AvatarColor, rec.Name, rec.Role, rec.ID)
		if input.AvatarSprite != nil {
			sprite := strings.TrimSpace(*input.AvatarSprite)
			if !botavatar.IsSprite(sprite) {
				return UpdateResult{}, fmt.Errorf("%w: unknown avatar sprite", ErrInvalidRequest)
			}
			current.Sprite = sprite
		}
		if input.AvatarAccent != nil {
			accent := strings.TrimSpace(*input.AvatarAccent)
			if !botavatar.IsAccent(accent) {
				return UpdateResult{}, fmt.Errorf("%w: unknown avatar accent", ErrInvalidRequest)
			}
			current.Accent = accent
		}
		rec.AvatarSprite = current.Sprite
		rec.AvatarAccent = current.Accent
		rec.AvatarShape, rec.AvatarColor = botavatar.LegacyFor(current.Sprite, current.Accent)
	} else if legacyAvatarTouched {
		// Old clients still send shape/color; derive and store one stable
		// Prompt Sprite identity from the new legacy values.
		resolved := botavatar.Resolve("", "", rec.AvatarShape, rec.AvatarColor, rec.Name, rec.Role, rec.ID)
		rec.AvatarSprite = resolved.Sprite
		rec.AvatarAccent = resolved.Accent
	}
	if input.Harness != nil {
		harness := strings.TrimSpace(*input.Harness)
		if harness == "" {
			return UpdateResult{}, fmt.Errorf("%w: harness is required", ErrInvalidRequest)
		}
		rec.Harness = harness
	}
	if input.ProviderID != nil {
		rec.ProviderID = strings.TrimSpace(*input.ProviderID)
	}
	if input.PermissionMode != nil {
		mode := strings.TrimSpace(*input.PermissionMode)
		if !permissionModes[mode] {
			return UpdateResult{}, fmt.Errorf("%w: unknown permission mode", ErrInvalidRequest)
		}
		rec.PermissionMode = mode
	}
	if input.Model != nil {
		model := strings.TrimSpace(*input.Model)
		if utf8.RuneCountInString(model) > maxModelRunes {
			return UpdateResult{}, fmt.Errorf("%w: model is too long", ErrInvalidRequest)
		}
		rec.Model = model
	}
	if input.Instructions != nil {
		if len(*input.Instructions) > maxInstructionsBytes {
			return UpdateResult{}, fmt.Errorf("%w: instructions are too long", ErrInvalidRequest)
		}
		rec.Instructions = *input.Instructions
	}
	if input.CoordinatorApprovals != nil {
		rec.CoordinatorApprovals = *input.CoordinatorApprovals
	}
	if input.ManageBots != nil {
		if err := validateManageBots(*input.ManageBots); err != nil {
			return UpdateResult{}, err
		}
		rec.ManageBotsEnabled = input.ManageBots.Enabled
		rec.ManageBotsMaxSubBots = input.ManageBots.MaxSubBots
		rec.ManageBotsMaxDepth = input.ManageBots.MaxDepth
	}
	harnessChanged := rec.Harness != oldRec.Harness
	if harnessChanged || rec.ProviderID != oldRec.ProviderID {
		if err := s.validateProviderLocked(ctx, rec.Harness, rec.ProviderID); err != nil {
			return UpdateResult{}, err
		}
	}

	var (
		workspaceChanged bool
		validatedPath    string
		createdDir       bool
		oldManaged       bool
		oldPath          string
	)
	if input.WorkspacePath != nil {
		wanted := strings.TrimSpace(*input.WorkspacePath)
		if wanted == "" {
			wanted = filepath.Join(s.opts.WorkspaceRoot, rec.ID)
		}
		expanded, err := s.expandWorkspacePath(wanted)
		if err != nil {
			return UpdateResult{}, err
		}
		if hostdata.PathKey(expanded) != rec.WorkspacePathKey {
			chats, listErr := s.allChatsLocked(ctx, id)
			if listErr != nil {
				return UpdateResult{}, listErr
			}
			if len(chats) > 0 {
				return UpdateResult{}, ErrWorkspaceChange
			}
			defaultPath := filepath.Clean(filepath.Join(s.opts.WorkspaceRoot, rec.ID))
			managed := filepath.Clean(expanded) == defaultPath
			if !managed && pathsOverlap(expanded, s.opts.WorkspaceRoot) {
				return UpdateResult{}, fmt.Errorf("%w: workspace path must not overlap the bots folder", ErrInvalidRequest)
			}
			validated, created, err := s.validateAndPreparePath(ctx, expanded, id)
			if err != nil {
				return UpdateResult{}, err
			}
			workspaceChanged = true
			validatedPath = validated
			createdDir = created
			oldManaged = rec.WorkspaceManaged
			oldPath = rec.WorkspacePath
			rec.WorkspacePath = validated
			rec.WorkspacePathKey = hostdata.PathKey(validated)
			rec.WorkspaceManaged = managed
		}
	}
	cleanupWorkspace := func() {
		if workspaceChanged && createdDir {
			_ = os.RemoveAll(validatedPath)
		}
	}

	if harnessChanged {
		if s.sessions == nil {
			cleanupWorkspace()
			return UpdateResult{}, ErrSessionsUnavailable
		}
		chats, err := s.sessions.ListByBot(ctx, id)
		if err != nil {
			cleanupWorkspace()
			return UpdateResult{}, err
		}
		if len(chats) > 0 {
			if !input.ConfirmHarnessSwitch {
				cleanupWorkspace()
				return UpdateResult{}, ErrHarnessSwitchConfirmation
			}
			archived, err := s.archiveChatsLocked(ctx, chats)
			if err != nil {
				cleanupWorkspace()
				return UpdateResult{}, err
			}
			restoreChats := func() { s.restoreChatsLocked(ctx, archived) }
			if err := s.updateBotRecord(ctx, &rec); err != nil {
				restoreChats()
				cleanupWorkspace()
				return UpdateResult{}, err
			}
			result, err := s.createHomeChatLocked(ctx, rec)
			if err != nil {
				_ = s.opts.Store.Bots().Update(ctx, oldRec)
				restoreChats()
				cleanupWorkspace()
				return UpdateResult{}, err
			}
			if workspaceChanged && oldManaged {
				_ = os.Remove(oldPath)
			}
			return UpdateResult{Bot: resolveBotAvatar(rec), Session: &result.Session}, nil
		}
		if err := s.updateBotRecord(ctx, &rec); err != nil {
			cleanupWorkspace()
			return UpdateResult{}, err
		}
		if workspaceChanged && oldManaged {
			_ = os.Remove(oldPath)
		}
		return UpdateResult{Bot: resolveBotAvatar(rec)}, nil
	}

	if err := s.updateStored(ctx, &rec, input.PermissionMode); err != nil {
		cleanupWorkspace()
		return UpdateResult{}, err
	}
	if workspaceChanged && oldManaged {
		_ = os.Remove(oldPath)
	}
	return UpdateResult{Bot: resolveBotAvatar(rec)}, nil
}

func (s *Service) updateBotRecord(ctx context.Context, rec *hostdata.Bot) error {
	rec.UpdatedAt = s.opts.Now().UTC()
	if err := s.opts.Store.Bots().Update(ctx, *rec); err != nil {
		if errors.Is(err, hostdata.ErrConflict) {
			return ErrWorkspaceInUse
		}
		return err
	}
	return nil
}

func (s *Service) updateStored(ctx context.Context, rec *hostdata.Bot, permissionMode *string) error {
	if err := s.updateBotRecord(ctx, rec); err != nil {
		return err
	}
	if permissionMode != nil && s.sessions != nil {
		chats, err := s.sessions.ListByBot(ctx, rec.ID)
		if err == nil {
			for _, chat := range chats {
				if chat.State.Active() {
					_, _ = s.sessions.UpdateChatPermissionMode(ctx, chat.ID, session.ChatPermissionMode(rec.PermissionMode))
				}
			}
		}
	}
	return nil
}

// Delete stops and removes the Bot's chats, deletes the row, and removes only
// an iCode-managed workspace directory.
func (s *Service) Delete(ctx context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, err := s.opts.Store.Bots().Get(ctx, id)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if s.sessions == nil {
		return ErrSessionsUnavailable
	}
	chats, err := s.sessions.ListAllByBot(ctx, id)
	if err != nil {
		return err
	}
	for _, chat := range chats {
		if chat.State.Active() {
			if _, err := s.sessions.Stop(ctx, chat.ID); err != nil {
				return err
			}
		}
		if _, err := s.sessions.Remove(ctx, chat.ID); err != nil {
			return err
		}
	}
	if err := s.opts.Store.Bots().Delete(ctx, id); err != nil {
		return err
	}
	if rec.WorkspaceManaged {
		if err := s.removeManagedWorkspace(rec.WorkspacePath); err != nil {
			return err
		}
	}
	return nil
}

// Chats lists a Bot's active chat sessions, Home first. Archived chats are
// hidden.
func (s *Service) Chats(ctx context.Context, botID string) ([]session.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.chatsLocked(ctx, botID)
}

func (s *Service) chatsLocked(ctx context.Context, botID string) ([]session.Snapshot, error) {
	if s.sessions == nil {
		return nil, ErrSessionsUnavailable
	}
	return s.sessions.ListByBot(ctx, botID)
}

func (s *Service) allChatsLocked(ctx context.Context, botID string) ([]session.Snapshot, error) {
	if s.sessions == nil {
		return nil, ErrSessionsUnavailable
	}
	return s.sessions.ListAllByBot(ctx, botID)
}

// EnsureHomeChat returns the Bot's active Home chat, creating and launching it
// when none is active. An existing stopped chat stays stopped until Resume.
func (s *Service) EnsureHomeChat(ctx context.Context, botID string) (session.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, err := s.opts.Store.Bots().Get(ctx, botID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return session.Snapshot{}, ErrNotFound
		}
		return session.Snapshot{}, err
	}
	if s.sessions == nil {
		return session.Snapshot{}, ErrSessionsUnavailable
	}
	chats, err := s.sessions.ListByBot(ctx, botID)
	if err != nil {
		return session.Snapshot{}, err
	}
	for _, chat := range chats {
		if chat.BotHome {
			return chat, nil
		}
	}
	if err := s.validateProviderLocked(ctx, rec.Harness, rec.ProviderID); err != nil {
		return session.Snapshot{}, err
	}
	result, err := s.sessions.Create(ctx, createRequest(rec, true, rec.Name))
	if err != nil {
		return session.Snapshot{}, err
	}
	return result.Session, nil
}

// StartFresh replaces the Bot's active conversation with a new Home chat. The
// current chats are stopped (if running) and archived, keeping their rows and
// transcripts in host storage but hiding them from the Bot. The replacement
// always launches: Start fresh is an explicit request for a new live
// conversation even when the previous chat was stopped, and Stop/Resume then
// act on the new chat. If archiving or launching fails, previously archived
// chats are restored (and resumed when they were running) so the current chat
// stays active and visible.
func (s *Service) StartFresh(ctx context.Context, botID string) (session.LaunchResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, err := s.opts.Store.Bots().Get(ctx, botID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return session.LaunchResult{}, ErrNotFound
		}
		return session.LaunchResult{}, err
	}
	if s.sessions == nil {
		return session.LaunchResult{}, ErrSessionsUnavailable
	}
	if err := s.validateProviderLocked(ctx, rec.Harness, rec.ProviderID); err != nil {
		return session.LaunchResult{}, err
	}
	chats, err := s.sessions.ListByBot(ctx, botID)
	if err != nil {
		return session.LaunchResult{}, err
	}
	archived, err := s.archiveChatsLocked(ctx, chats)
	if err != nil {
		return session.LaunchResult{}, err
	}
	result, err := s.createHomeChatLocked(ctx, rec)
	if err != nil {
		s.restoreChatsLocked(ctx, archived)
		return session.LaunchResult{}, err
	}
	return result, nil
}

type archivedChat struct {
	id        string
	wasActive bool
}

// archiveChatsLocked archives a Bot's active chats and returns the undo log.
// Starting chats are rejected before anything is archived so a switch cannot
// leave a partially changed Bot.
func (s *Service) archiveChatsLocked(ctx context.Context, chats []session.Snapshot) ([]archivedChat, error) {
	for _, chat := range chats {
		if chat.State == session.StateStarting {
			return nil, fmt.Errorf("%w: wait for the current chat to finish starting or stop it, then try again", ErrChatStarting)
		}
	}
	archived := make([]archivedChat, 0, len(chats))
	for _, chat := range chats {
		entry := archivedChat{id: chat.ID, wasActive: chat.State.Active()}
		if _, err := s.sessions.Archive(ctx, chat.ID); err != nil {
			s.restoreChatsLocked(ctx, archived)
			if errors.Is(err, session.ErrSessionStarting) {
				return nil, fmt.Errorf("%w: wait for the current chat to finish starting or stop it, then try again", ErrChatStarting)
			}
			return nil, err
		}
		archived = append(archived, entry)
	}
	return archived, nil
}

func (s *Service) restoreChatsLocked(ctx context.Context, archived []archivedChat) {
	for index := len(archived) - 1; index >= 0; index-- {
		entry := archived[index]
		if _, err := s.sessions.Unarchive(ctx, entry.id); err != nil {
			continue
		}
		if entry.wasActive {
			_, _ = s.sessions.Resume(ctx, entry.id)
		}
	}
}

func (s *Service) createHomeChatLocked(ctx context.Context, rec hostdata.Bot) (session.LaunchResult, error) {
	result, err := s.sessions.Create(ctx, createRequest(rec, true, rec.Name))
	if err != nil {
		var launchErr *session.LaunchError
		if errors.As(err, &launchErr) && launchErr.SessionID != "" {
			_, _ = s.sessions.Remove(ctx, launchErr.SessionID)
		}
		return session.LaunchResult{}, err
	}
	return result, nil
}

func (s *Service) validateProviderLocked(ctx context.Context, harness, providerID string) error {
	providerID = strings.TrimSpace(providerID)
	if providerID == "" || s.opts.ProviderHarness == nil {
		return nil
	}
	got, err := s.opts.ProviderHarness(ctx, providerID)
	if err != nil {
		return fmt.Errorf("%w: provider %q could not be resolved (%v); choose a matching provider in Bot settings", ErrProviderInvalid, providerID, err)
	}
	if strings.TrimSpace(got) != harness {
		return fmt.Errorf("%w: provider %q does not match agent %q; choose a matching provider in Bot settings", ErrProviderInvalid, providerID, harness)
	}
	return nil
}

func createRequest(rec hostdata.Bot, home bool, title string) session.CreateRequest {
	return session.CreateRequest{
		BotID: rec.ID, BotHome: home, Title: title, Kind: session.KindChat,
		Harness: rec.Harness, ProviderID: rec.ProviderID,
		PermissionMode: session.ChatPermissionMode(rec.PermissionMode), Model: rec.Model,
	}
}

func (s *Service) uniqueBotID(ctx context.Context, name string) (string, error) {
	base := "bot_" + slugify(name)
	if len(base) > 56 {
		base = base[:56]
	}
	for attempt := 0; attempt < 1000; attempt++ {
		candidate := base
		if attempt > 0 {
			candidate = fmt.Sprintf("%s_%d", base, attempt+1)
		}
		if _, err := s.opts.Store.Bots().Get(ctx, candidate); errors.Is(err, hostdata.ErrNotFound) {
			return candidate, nil
		} else if err != nil {
			return "", err
		}
	}
	return s.opts.NewID("bot_"), nil
}

func (s *Service) prepareWorkspace(ctx context.Context, botID, raw string) (string, bool, bool, error) {
	defaultPath := filepath.Join(s.opts.WorkspaceRoot, botID)
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return s.prepareManagedWorkspace(ctx, defaultPath)
	}
	expanded, err := s.expandWorkspacePath(raw)
	if err != nil {
		return "", false, false, err
	}
	if filepath.Clean(expanded) == filepath.Clean(defaultPath) {
		return s.prepareManagedWorkspace(ctx, defaultPath)
	}
	if pathsOverlap(expanded, s.opts.WorkspaceRoot) {
		return "", false, false, fmt.Errorf("%w: workspace path must not overlap the bots folder", ErrInvalidRequest)
	}
	created, err := s.ensureDir(expanded)
	if err != nil {
		return "", false, false, err
	}
	if err := s.ensurePathFree(ctx, expanded, ""); err != nil {
		if created {
			_ = os.RemoveAll(expanded)
		}
		return "", false, false, err
	}
	return expanded, false, created, nil
}

func (s *Service) prepareManagedWorkspace(ctx context.Context, path string) (string, bool, bool, error) {
	created, err := s.ensureDir(path)
	if err != nil {
		return "", false, false, err
	}
	if err := s.ensurePathFree(ctx, path, ""); err != nil {
		if created {
			_ = os.RemoveAll(path)
		}
		return "", false, false, err
	}
	return path, true, created, nil
}

func (s *Service) validateAndPreparePath(ctx context.Context, path, selfID string) (string, bool, error) {
	created, err := s.ensureDir(path)
	if err != nil {
		return "", false, err
	}
	if err := s.ensurePathFree(ctx, path, selfID); err != nil {
		if created {
			_ = os.RemoveAll(path)
		}
		return "", false, err
	}
	return path, created, nil
}

func (s *Service) ensureDir(path string) (bool, error) {
	if path == "" || !filepath.IsAbs(path) {
		return false, fmt.Errorf("%w: workspace path must be absolute", ErrInvalidRequest)
	}
	info, err := os.Lstat(path)
	switch {
	case err == nil:
		if info.Mode()&os.ModeSymlink != 0 {
			return false, fmt.Errorf("%w: workspace path must not be a symlink", ErrInvalidRequest)
		}
		if !info.IsDir() {
			return false, fmt.Errorf("%w: workspace path must be a directory", ErrInvalidRequest)
		}
		return false, nil
	case errors.Is(err, os.ErrNotExist):
		if err := os.MkdirAll(path, 0o700); err != nil {
			return false, err
		}
		return true, nil
	default:
		return false, err
	}
}

func (s *Service) ensurePathFree(ctx context.Context, path, selfID string) error {
	bots, err := s.opts.Store.Bots().List(ctx)
	if err != nil {
		return err
	}
	for _, existing := range bots {
		if existing.ID != selfID && pathsOverlap(existing.WorkspacePath, path) {
			return ErrWorkspaceInUse
		}
	}
	return nil
}

func pathsOverlap(left, right string) bool {
	leftKey := hostdata.PathKey(left)
	rightKey := hostdata.PathKey(right)
	if leftKey == rightKey {
		return true
	}
	inside := func(parent, child string) bool {
		rel, err := filepath.Rel(parent, child)
		if err != nil {
			return false
		}
		return rel != "" && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
	}
	return inside(leftKey, rightKey) || inside(rightKey, leftKey)
}

func (s *Service) expandWorkspacePath(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.IndexByte(raw, 0) >= 0 || strings.ContainsAny(raw, "\r\n") {
		return "", fmt.Errorf("%w: invalid workspace path", ErrInvalidRequest)
	}
	if raw == "~" || strings.HasPrefix(raw, "~/") || strings.HasPrefix(raw, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		if raw == "~" {
			raw = home
		} else {
			raw = filepath.Join(home, raw[2:])
		}
	}
	if !filepath.IsAbs(raw) {
		return "", fmt.Errorf("%w: workspace path must be absolute", ErrInvalidRequest)
	}
	return filepath.Clean(raw), nil
}

func (s *Service) removeManagedWorkspace(path string) error {
	cleanRoot := filepath.Clean(s.opts.WorkspaceRoot)
	cleanPath := filepath.Clean(path)
	rel, err := filepath.Rel(cleanRoot, cleanPath)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("%w: refusing to remove unmanaged workspace path", ErrInvalidRequest)
	}
	info, err := os.Lstat(cleanPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%w: refusing to remove symlinked workspace", ErrInvalidRequest)
	}
	return os.RemoveAll(cleanPath)
}

func slugify(value string) string {
	var b strings.Builder
	lastUnderscore := false
	for _, r := range strings.ToLower(strings.TrimSpace(value)) {
		add := false
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			add = true
		}
		if !add && !lastUnderscore && b.Len() > 0 {
			b.WriteByte('_')
		}
		lastUnderscore = !add
	}
	out := strings.Trim(b.String(), "_")
	if out == "" {
		return "bot"
	}
	if len(out) > 32 {
		out = strings.Trim(out[:32], "_")
	}
	if out == "" {
		out = "bot"
	}
	return out
}

func randomID(prefix string) string {
	buf := make([]byte, 6)
	if _, err := rand.Read(buf); err != nil {
		return prefix + fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return prefix + hex.EncodeToString(buf)
}
