package bot

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

// ErrGroupActiveSessions means a room workspace still owns a live seat
// session and cannot be deleted yet.
var ErrGroupActiveSessions = errors.New("bot: group workspace still has active member sessions")

// GroupWorkspaceError reports a failed filesystem operation on a room
// workspace folder. Operation is a safe user-facing phrase and Path is
// relative to the host's bots folder with forward slashes; the underlying
// error stays available through Unwrap for classification.
type GroupWorkspaceError struct {
	Operation string
	Path      string
	Err       error
}

func (e *GroupWorkspaceError) Error() string {
	if e == nil {
		return ""
	}
	if e.Operation == "" {
		return fmt.Sprintf("%v", e.Err)
	}
	return fmt.Sprintf("%s: %v", e.Operation, e.Err)
}

func (e *GroupWorkspaceError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

const (
	maxGroupNameRunes = 120
	maxGroupIDRunes   = 64
	maxGroupFolder    = 64
)

// GroupWorkspace returns one room workspace record on this host.
func (s *Service) GroupWorkspace(ctx context.Context, groupID string) (hostdata.GroupWorkspace, error) {
	return s.opts.Store.Groups().Get(ctx, groupID)
}

// CreateGroupWorkspace creates the shared workspace folder and row for a group
// room. Folder must be a `group-<slug>` name directly under the bots root.
func (s *Service) CreateGroupWorkspace(ctx context.Context, groupID, name, folder string) (hostdata.GroupWorkspace, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	groupID = strings.TrimSpace(groupID)
	name = strings.TrimSpace(name)
	folder = strings.TrimSpace(folder)
	if groupID == "" || utf8.RuneCountInString(groupID) > maxGroupIDRunes {
		return hostdata.GroupWorkspace{}, fmt.Errorf("%w: group ID is required", ErrInvalidRequest)
	}
	if strings.ContainsAny(groupID, "\x00\r\n") {
		return hostdata.GroupWorkspace{}, fmt.Errorf("%w: invalid group ID", ErrInvalidRequest)
	}
	if name == "" || utf8.RuneCountInString(name) > maxGroupNameRunes {
		return hostdata.GroupWorkspace{}, fmt.Errorf("%w: name must be 1-%d characters", ErrInvalidRequest, maxGroupNameRunes)
	}
	if !validGroupFolder(folder) {
		return hostdata.GroupWorkspace{}, fmt.Errorf("%w: invalid group workspace folder", ErrInvalidRequest)
	}
	if _, err := s.opts.Store.Groups().Get(ctx, groupID); err == nil {
		return hostdata.GroupWorkspace{}, fmt.Errorf("%w: group workspace already exists", ErrConflict)
	} else if !errors.Is(err, hostdata.ErrNotFound) {
		return hostdata.GroupWorkspace{}, err
	}
	root := filepath.Clean(s.opts.WorkspaceRoot)
	if err := os.MkdirAll(root, 0o700); err != nil {
		return hostdata.GroupWorkspace{}, err
	}
	path := filepath.Join(root, folder)
	if filepath.Dir(path) != root {
		return hostdata.GroupWorkspace{}, fmt.Errorf("%w: group workspace must live under the bots folder", ErrInvalidRequest)
	}
	pathKey := hostdata.PathKey(path)
	groups, err := s.opts.Store.Groups().List(ctx)
	if err != nil {
		return hostdata.GroupWorkspace{}, err
	}
	for _, existing := range groups {
		if existing.Folder == folder || existing.WorkspacePathKey == pathKey || pathsOverlap(existing.WorkspacePath, path) {
			return hostdata.GroupWorkspace{}, ErrWorkspaceInUse
		}
	}
	if err := s.ensurePathFree(ctx, path, ""); err != nil {
		return hostdata.GroupWorkspace{}, err
	}
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return hostdata.GroupWorkspace{}, ErrWorkspaceInUse
		}
		return hostdata.GroupWorkspace{}, ErrWorkspaceInUse
	} else if !errors.Is(err, os.ErrNotExist) {
		return hostdata.GroupWorkspace{}, err
	}
	if err := os.Mkdir(path, 0o700); err != nil {
		return hostdata.GroupWorkspace{}, err
	}
	now := s.opts.Now().UTC()
	rec := hostdata.GroupWorkspace{
		ID: groupID, Name: name, Folder: folder, WorkspacePath: path,
		WorkspacePathKey: pathKey, CreatedAt: now, UpdatedAt: now,
	}
	if err := s.opts.Store.Groups().Insert(ctx, rec); err != nil {
		_ = os.Remove(path)
		if errors.Is(err, hostdata.ErrConflict) {
			return hostdata.GroupWorkspace{}, ErrWorkspaceInUse
		}
		return hostdata.GroupWorkspace{}, err
	}
	return rec, nil
}

// DeleteGroupWorkspace removes a room workspace folder and row. It refuses
// while any active seat session for the group exists and keeps the row when
// the folder cannot be removed.
func (s *Service) DeleteGroupWorkspace(ctx context.Context, groupID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	groupID = strings.TrimSpace(groupID)
	if groupID == "" {
		return fmt.Errorf("%w: group ID is required", ErrInvalidRequest)
	}
	rec, err := s.opts.Store.Groups().Get(ctx, groupID)
	if errors.Is(err, hostdata.ErrNotFound) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	sessions, err := s.opts.Store.Sessions().ListByGroup(ctx, groupID)
	if err != nil {
		return err
	}
	for _, seat := range sessions {
		if seat.State.Active() {
			return ErrGroupActiveSessions
		}
	}
	cleanRoot := filepath.Clean(s.opts.WorkspaceRoot)
	cleanPath := filepath.Clean(rec.WorkspacePath)
	rel, err := filepath.Rel(cleanRoot, cleanPath)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || strings.HasPrefix(rel, "..") {
		return fmt.Errorf("%w: refusing to remove group workspace outside the bots folder", ErrInvalidRequest)
	}
	info, err := os.Lstat(cleanPath)
	switch {
	case errors.Is(err, os.ErrNotExist):
		// Folder already gone; the row can be removed.
	case err != nil:
		return &GroupWorkspaceError{
			Operation: "group workspace folder could not be inspected",
			Path:      failedWorkspacePath(err, cleanRoot, rel),
			Err:       err,
		}
	case info.Mode()&os.ModeSymlink != 0:
		return fmt.Errorf("%w: refusing to remove symlinked group workspace", ErrInvalidRequest)
	case !info.IsDir():
		return fmt.Errorf("%w: group workspace path is not a directory", ErrInvalidRequest)
	default:
		if err := s.removeGroupWorkspaceFolder(ctx, cleanPath); err != nil {
			return &GroupWorkspaceError{
				Operation: "group workspace folder could not be removed",
				Path:      failedWorkspacePath(err, cleanRoot, rel),
				Err:       err,
			}
		}
	}
	if err := s.opts.Store.Groups().Delete(ctx, groupID); err != nil {
		if errors.Is(err, hostdata.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	return nil
}

// groupWorkspaceRemoveRetryDelays bounds the retries for transient sharing or
// lock failures (Windows sharing violations while seat processes finish
// exiting, Unix EBUSY/ENOTEMPTY). The first try runs immediately; each delay
// sleeps before the next try, so at most three attempts and ~1 s of waiting.
var groupWorkspaceRemoveRetryDelays = []time.Duration{
	300 * time.Millisecond,
	700 * time.Millisecond,
}

// removeGroupWorkspaceFolder removes the room folder and briefly retries
// transient sharing/lock errors. Permanent errors are returned immediately so
// the caller can surface the typed reason.
func (s *Service) removeGroupWorkspaceFolder(ctx context.Context, path string) error {
	removeAll := s.removeAll
	if removeAll == nil {
		removeAll = os.RemoveAll
	}
	sleep := s.retrySleep
	if sleep == nil {
		sleep = time.Sleep
	}
	attempts := len(groupWorkspaceRemoveRetryDelays) + 1
	var err error
	for attempt := 0; attempt < attempts; attempt++ {
		if attempt > 0 {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return err
			}
			sleep(groupWorkspaceRemoveRetryDelays[attempt-1])
		}
		err = removeAll(path)
		if err == nil {
			return nil
		}
		if !groupWorkspaceTransientRemoveError(err) {
			return err
		}
	}
	return err
}

// ResolveGroupWorkspace implements session.GroupWorkspaceResolver. Room-host
// members run in the shared room folder; members on other hosts keep their
// own Bot workspace and still receive the room preamble.
func (s *Service) ResolveGroupWorkspace(ctx context.Context, groupID, botID, roomName string) (session.BotWorkspaceTarget, error) {
	rec, err := s.opts.Store.Bots().Get(ctx, botID)
	if errors.Is(err, hostdata.ErrNotFound) {
		return session.BotWorkspaceTarget{}, session.ErrBotNotFound
	}
	if err != nil {
		return session.BotWorkspaceTarget{}, err
	}
	path := rec.WorkspacePath
	shared := false
	name := strings.TrimSpace(roomName)
	if workspace, err := s.opts.Store.Groups().Get(ctx, groupID); err == nil {
		path = workspace.WorkspacePath
		shared = true
		name = workspace.Name
	} else if !errors.Is(err, hostdata.ErrNotFound) {
		return session.BotWorkspaceTarget{}, err
	}
	if name == "" {
		name = "Group room"
	}
	preamble := groupMemberPreamble(name, rec, shared, path)
	instructions := strings.TrimSpace(rec.Instructions)
	if instructions != "" {
		instructions += "\n\n" + preamble
	} else {
		instructions = preamble
	}
	return session.BotWorkspaceTarget{
		Path: path, Instructions: instructions, ManageBots: rec.ManageBotsEnabled,
	}, nil
}

// GroupSeatWorkspace returns the folder a group member seat runs in on this
// host: the shared room workspace when present, otherwise the bot's workspace.
func (s *Service) GroupSeatWorkspace(ctx context.Context, groupID, botID string) (string, error) {
	if workspace, err := s.opts.Store.Groups().Get(ctx, groupID); err == nil {
		return workspace.WorkspacePath, nil
	} else if !errors.Is(err, hostdata.ErrNotFound) {
		return "", err
	}
	rec, err := s.opts.Store.Bots().Get(ctx, botID)
	if errors.Is(err, hostdata.ErrNotFound) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return rec.WorkspacePath, nil
}

func groupMemberPreamble(roomName string, member hostdata.Bot, shared bool, workspacePath string) string {
	var b strings.Builder
	b.WriteString("## Group room\n\n")
	memberName := strings.TrimSpace(member.Name)
	role := strings.TrimSpace(member.Role)
	if role != "" {
		fmt.Fprintf(&b, "You are %s (%s), a member of the group room %q. ", memberName, role, roomName)
	} else {
		fmt.Fprintf(&b, "You are %s, a member of the group room %q. ", memberName, roomName)
	}
	b.WriteString("You are a member of this room; your reply is posted under the post. ")
	b.WriteString("Mention @Name to hand off work to another member only when it is useful; hand-offs are limited per post. ")
	b.WriteString("Ignore mentions inside code blocks and inline code when deciding who to wake. ")
	if shared {
		fmt.Fprintf(&b, "Your working folder is the room's shared workspace at %s. ", workspacePath)
		b.WriteString("Files you write in this workspace are shared with the room and appear in the room's Files panel with you as the writer; link them with workspace-relative paths (for example notes/plan.md).")
	} else {
		fmt.Fprintf(&b, "You run in your own Bot workspace at %s on your own computer. ", workspacePath)
		b.WriteString("Files you write in this workspace are shared with the room through the room's Files panel under your name; the room's shared folder lives on the room's host, so only your own workspace paths are directly reachable by you.")
	}
	return b.String()
}

// failedWorkspacePath names the entry that made a folder operation fail,
// relative to the bots root when it lies inside it. The room folder relative
// path is the fallback when the OS error carries no usable path.
func failedWorkspacePath(err error, root, fallback string) string {
	if path := deepestPathErrorPath(err); path != "" {
		if rel := relativeUnderRoot(root, path); rel != "" {
			return rel
		}
		if relative := relativeExistingPath(path); relative != "" {
			return relative
		}
	}
	return filepath.ToSlash(fallback)
}

func deepestPathErrorPath(err error) string {
	var path string
	for err != nil {
		var pathErr *fs.PathError
		if !errors.As(err, &pathErr) {
			break
		}
		if pathErr.Path != "" {
			path = pathErr.Path
		}
		if pathErr.Err == nil {
			break
		}
		err = pathErr.Err
	}
	return path
}

func relativeUnderRoot(root, path string) string {
	cleanRoot := filepath.Clean(root)
	cleanPath := filepath.Clean(path)
	if !filepath.IsAbs(cleanPath) {
		return relativeExistingPath(cleanPath)
	}
	rel, err := filepath.Rel(cleanRoot, cleanPath)
	if err != nil {
		return ""
	}
	rel = filepath.Clean(rel)
	if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return ""
	}
	return filepath.ToSlash(rel)
}

func relativeExistingPath(path string) string {
	clean := filepath.Clean(path)
	if clean == "." || filepath.IsAbs(clean) {
		return ""
	}
	if clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return ""
	}
	return filepath.ToSlash(clean)
}

func validGroupFolder(folder string) bool {
	if len(folder) == 0 || len(folder) > maxGroupFolder || !strings.HasPrefix(folder, "group-") {
		return false
	}
	slug := strings.TrimPrefix(folder, "group-")
	if slug == "" {
		return false
	}
	previousDash := true
	for index, ch := range slug {
		isDash := ch == '-'
		if isDash && previousDash {
			return false
		}
		if !isDash && (ch < 'a' || ch > 'z') && (ch < '0' || ch > '9') {
			return false
		}
		if isDash && index == len(slug)-1 {
			return false
		}
		previousDash = isDash
	}
	return true
}

// EnsureGroupSeatSession idempotently returns the Bot's seat session for one
// group room, resuming a terminal seat or creating a new chat session.
func (s *Service) EnsureGroupSeatSession(ctx context.Context, groupID, botID, title, roomName string, resume bool) (session.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sessions == nil {
		return session.Snapshot{}, ErrSessionsUnavailable
	}
	rec, err := s.opts.Store.Bots().Get(ctx, botID)
	if errors.Is(err, hostdata.ErrNotFound) {
		return session.Snapshot{}, ErrNotFound
	}
	if err != nil {
		return session.Snapshot{}, err
	}
	seats, err := s.sessions.ListAllByBot(ctx, botID)
	if err != nil {
		return session.Snapshot{}, err
	}
	var existing *session.Snapshot
	for index := range seats {
		seat := &seats[index]
		if seat.GroupID != groupID {
			continue
		}
		if seat.State.Active() {
			return *seat, nil
		}
		if existing == nil || seat.CreatedAt.After(existing.CreatedAt) {
			existing = seat
		}
	}
	title = strings.TrimSpace(title)
	if title == "" {
		title = rec.Name
	}
	if existing != nil && resume {
		result, resumeErr := s.sessions.Resume(ctx, existing.ID)
		if resumeErr == nil {
			return result.Session, nil
		}
		// A seat that cannot be resumed is replaced so the room keeps working.
		_, _ = s.sessions.Remove(ctx, existing.ID)
	}
	// A fresh membership creates a new seat. Former seats stay in the store as
	// read-only history and are never resumed for a re-added member.
	if roomName == "" {
		roomName = strings.TrimSpace(strings.TrimSuffix(title, " — "+rec.Name))
	}
	result, err := s.sessions.Create(ctx, session.CreateRequest{
		BotID: rec.ID, GroupID: groupID, GroupRoomName: roomName, BotHome: false,
		Title: title, Kind: session.KindChat, Harness: rec.Harness,
		ProviderID: rec.ProviderID, PermissionMode: session.ChatPermissionMode(rec.PermissionMode),
		Model: rec.Model,
	})
	if err != nil {
		return session.Snapshot{}, err
	}
	return result.Session, nil
}
