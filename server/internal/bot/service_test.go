package bot

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/session"
)

var botTestNow = time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)

type permissionUpdate struct {
	sessionID string
	mode      session.ChatPermissionMode
}

type fakeSessions struct {
	mu                sync.Mutex
	chats             []session.Snapshot
	created           []session.CreateRequest
	stopped           []string
	resumed           []string
	removed           []string
	unarchived        []string
	permissionUpdates []permissionUpdate
	archiveErr        error
	archiveFailOn     string
	resumeErr         error
	createErr         error
	failLaunch        error
}

func (f *fakeSessions) Create(_ context.Context, req session.CreateRequest) (session.LaunchResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.createErr != nil {
		return session.LaunchResult{}, f.createErr
	}
	f.created = append(f.created, req)
	id := fmt.Sprintf("ses_test_%d", len(f.created))
	snap := session.Snapshot{
		ID: id, BotID: req.BotID, GroupID: req.GroupID, BotHome: req.BotHome, Title: req.Title,
		Kind: req.Kind, Harness: req.Harness, ProviderID: req.ProviderID,
		PermissionMode: req.PermissionMode, State: session.StateLive,
		CreatedAt: botTestNow, UpdatedAt: botTestNow,
	}
	if f.failLaunch != nil {
		snap.State = session.StateFailed
		f.chats = append(f.chats, snap)
		return session.LaunchResult{}, &session.LaunchError{SessionID: id, Stage: "spawn", Err: f.failLaunch}
	}
	f.chats = append(f.chats, snap)
	return session.LaunchResult{Session: snap}, nil
}

func (f *fakeSessions) ListByBot(_ context.Context, botID string) ([]session.Snapshot, error) {
	return f.listByBot(botID, false)
}

func (f *fakeSessions) ListAllByBot(_ context.Context, botID string) ([]session.Snapshot, error) {
	return f.listByBot(botID, true)
}

func (f *fakeSessions) listByBot(botID string, includeArchived bool) ([]session.Snapshot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []session.Snapshot
	for _, chat := range f.chats {
		if chat.BotID == botID && (includeArchived || (!chat.Archived && chat.GroupID == "")) {
			out = append(out, chat)
		}
	}
	return out, nil
}

func (f *fakeSessions) Archive(_ context.Context, id string) (session.Snapshot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.archiveErr != nil {
		return session.Snapshot{}, f.archiveErr
	}
	if f.archiveFailOn != "" && id == f.archiveFailOn {
		return session.Snapshot{}, errors.New("archive failed")
	}
	for index, chat := range f.chats {
		if chat.ID != id {
			continue
		}
		if !chat.Archived {
			if chat.State.Active() {
				f.stopped = append(f.stopped, id)
				f.chats[index].State = session.StateExited
			}
			f.chats[index].Archived = true
		}
		return f.chats[index], nil
	}
	return session.Snapshot{}, session.ErrSessionNotFound
}

func (f *fakeSessions) Unarchive(_ context.Context, id string) (session.Snapshot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for index, chat := range f.chats {
		if chat.ID == id {
			f.chats[index].Archived = false
			f.unarchived = append(f.unarchived, id)
			return f.chats[index], nil
		}
	}
	return session.Snapshot{}, session.ErrSessionNotFound
}

func (f *fakeSessions) Resume(_ context.Context, id string) (session.LaunchResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.resumeErr != nil {
		return session.LaunchResult{}, f.resumeErr
	}
	f.resumed = append(f.resumed, id)
	for index, chat := range f.chats {
		if chat.ID == id {
			f.chats[index].State = session.StateLive
			return session.LaunchResult{Session: f.chats[index]}, nil
		}
	}
	return session.LaunchResult{}, session.ErrSessionNotFound
}

func (f *fakeSessions) Stop(_ context.Context, id string) (session.Snapshot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stopped = append(f.stopped, id)
	for index, chat := range f.chats {
		if chat.ID == id {
			f.chats[index].State = session.StateExited
			return f.chats[index], nil
		}
	}
	return session.Snapshot{}, session.ErrSessionNotFound
}

func (f *fakeSessions) Remove(_ context.Context, id string) (session.RemoveResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.removed = append(f.removed, id)
	for index, chat := range f.chats {
		if chat.ID == id {
			f.chats = append(f.chats[:index], f.chats[index+1:]...)
			break
		}
	}
	return session.RemoveResult{SessionID: id}, nil
}

func (f *fakeSessions) UpdateChatPermissionMode(_ context.Context, id string, mode session.ChatPermissionMode) (session.ChatPermissionMode, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.permissionUpdates = append(f.permissionUpdates, permissionUpdate{sessionID: id, mode: mode})
	for index, chat := range f.chats {
		if chat.ID == id {
			f.chats[index].PermissionMode = mode
		}
	}
	return mode, nil
}

func (f *fakeSessions) addChat(snap session.Snapshot) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.chats = append(f.chats, snap)
}

func newBotTestService(t *testing.T) (*Service, *fakeSessions, *hostdata.Store, string) {
	t.Helper()
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	service, err := New(Options{
		Store:   store,
		DataDir: dataDir,
		Now:     func() time.Time { return botTestNow },
	})
	if err != nil {
		t.Fatal(err)
	}
	sessions := &fakeSessions{}
	service.AttachSessions(sessions)
	return service, sessions, store, dataDir
}

func TestCreateDefaultWorkspaceAndDuplicateName(t *testing.T) {
	service, _, _, dataDir := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Nova", Role: "Chief of Staff", Harness: "claude",
		PermissionMode: "ask", Model: "claude-sonnet-4-5",
		Instructions: "Keep it short.",
	})
	if err != nil {
		t.Fatal(err)
	}
	if bot.ID != "bot_nova" {
		t.Fatalf("id = %q", bot.ID)
	}
	wantPath := filepath.Join(dataDir, "bots", "bot_nova")
	if bot.WorkspacePath != wantPath || !bot.WorkspaceManaged {
		t.Fatalf("workspace = %q managed=%v", bot.WorkspacePath, bot.WorkspaceManaged)
	}
	info, err := os.Stat(wantPath)
	if err != nil || !info.IsDir() {
		t.Fatalf("workspace dir: %v", err)
	}
	if bot.Instructions != "Keep it short." || bot.Model != "claude-sonnet-4-5" || bot.Role != "Chief of Staff" {
		t.Fatalf("bot = %+v", bot)
	}
	second, err := service.Create(ctx, CreateInput{Name: "Nova", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	if second.ID == bot.ID || second.WorkspacePath == bot.WorkspacePath {
		t.Fatalf("second = %+v, first = %+v", second, bot)
	}
	list, err := service.List(ctx)
	if err != nil || len(list) != 2 {
		t.Fatalf("list = %+v, %v", list, err)
	}
	explicitDefault, err := service.Create(ctx, CreateInput{
		Name: "Explicit", Harness: "claude", PermissionMode: "ask",
		WorkspacePath: filepath.Join(dataDir, "bots", "bot_explicit"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if !explicitDefault.WorkspaceManaged || explicitDefault.WorkspacePath != filepath.Join(dataDir, "bots", "bot_explicit") {
		t.Fatalf("explicit default = %+v", explicitDefault)
	}
}

func TestCreateValidatesInputsAndWorkspacePaths(t *testing.T) {
	service, _, _, _ := newBotTestService(t)
	ctx := context.Background()
	custom := filepath.Join(t.TempDir(), "custom-workspace")
	bot, err := service.Create(ctx, CreateInput{
		Name: "Patch", Harness: "claude", PermissionMode: "accept-edits",
		WorkspacePath: custom,
	})
	if err != nil {
		t.Fatal(err)
	}
	if bot.WorkspacePath != custom || bot.WorkspaceManaged {
		t.Fatalf("custom workspace = %+v", bot)
	}
	if _, err := service.Create(ctx, CreateInput{
		Name: "Other", Harness: "claude", PermissionMode: "ask", WorkspacePath: custom,
	}); !errors.Is(err, ErrWorkspaceInUse) {
		t.Fatalf("duplicate custom workspace error = %v", err)
	}
	if _, err := service.Create(ctx, CreateInput{Name: "Rel", Harness: "claude", PermissionMode: "ask", WorkspacePath: "relative/path"}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("relative path error = %v", err)
	}
	if _, err := service.Create(ctx, CreateInput{Name: " ", Harness: "claude"}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("empty name error = %v", err)
	}
	if _, err := service.Create(ctx, CreateInput{Name: "Bad", Harness: "claude", AvatarShape: "star"}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("bad avatar error = %v", err)
	}
	if _, err := service.Create(ctx, CreateInput{Name: "Bad", Harness: "claude", PermissionMode: "yolo"}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("bad permission error = %v", err)
	}
	nested := filepath.Join(bot.WorkspacePath, "nested")
	if _, err := service.Create(ctx, CreateInput{
		Name: "Nested", Harness: "claude", PermissionMode: "ask", WorkspacePath: nested,
	}); !errors.Is(err, ErrWorkspaceInUse) {
		t.Fatalf("nested custom workspace error = %v", err)
	}
	underRoot := filepath.Join(service.WorkspaceRoot(), "extra")
	if _, err := service.Create(ctx, CreateInput{
		Name: "UnderRoot", Harness: "claude", PermissionMode: "ask", WorkspacePath: underRoot,
	}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("custom path inside bots root error = %v", err)
	}

	target := t.TempDir()
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(target, link); err == nil {
		if _, err := service.Create(ctx, CreateInput{Name: "Linked", Harness: "claude", PermissionMode: "ask", WorkspacePath: link}); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("symlink workspace error = %v", err)
		}
	}
}

func TestUpdatePreservesWorkspaceRulesAndUpdatesLivePermissions(t *testing.T) {
	service, sessions, _, dataDir := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Forge", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	name := "Forge II"
	role := "Builder"
	model := "claude-opus-4-1"
	instructions := "Build carefully."
	shape := "hex"
	color := "cobalt"
	updated, err := service.Update(ctx, bot.ID, UpdateInput{
		Name: &name, Role: &role, Model: &model, Instructions: &instructions,
		AvatarShape: &shape, AvatarColor: &color,
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Bot.Name != name || updated.Bot.Role != role || updated.Bot.Model != model ||
		updated.Bot.Instructions != instructions || updated.Bot.AvatarShape != shape || updated.Bot.AvatarColor != color {
		t.Fatalf("updated = %+v", updated)
	}

	custom := filepath.Join(t.TempDir(), "forge-files")
	updated, err = service.Update(ctx, bot.ID, UpdateInput{WorkspacePath: &custom})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Bot.WorkspacePath != custom || updated.Bot.WorkspaceManaged {
		t.Fatalf("custom update = %+v", updated)
	}
	defaultPath := filepath.Join(dataDir, "bots", bot.ID)
	updated, err = service.Update(ctx, bot.ID, UpdateInput{WorkspacePath: &defaultPath})
	if err != nil {
		t.Fatal(err)
	}
	if !updated.Bot.WorkspaceManaged || updated.Bot.WorkspacePath != defaultPath {
		t.Fatalf("default update = %+v", updated)
	}
	if _, err := os.Stat(custom); err != nil {
		t.Fatalf("old custom folder should be kept: %v", err)
	}

	home := session.Snapshot{
		ID: "ses_home", BotID: bot.ID, BotHome: true, Title: "Forge",
		Kind: session.KindChat, State: session.StateLive,
		PermissionMode: session.ChatPermissionAsk,
	}
	side := session.Snapshot{
		ID: "ses_side", BotID: bot.ID, BotHome: false, Title: "Notes",
		Kind: session.KindChat, State: session.StateLive,
		PermissionMode: session.ChatPermissionAsk,
	}
	stopped := session.Snapshot{
		ID: "ses_stopped", BotID: bot.ID, BotHome: false, Title: "Old",
		Kind: session.KindChat, State: session.StateExited,
	}
	sessions.addChat(home)
	sessions.addChat(side)
	sessions.addChat(stopped)
	auto := "auto"
	updated, err = service.Update(ctx, bot.ID, UpdateInput{PermissionMode: &auto})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Bot.PermissionMode != auto {
		t.Fatalf("permission = %q", updated.Bot.PermissionMode)
	}
	if len(sessions.permissionUpdates) != 2 {
		t.Fatalf("permission updates = %+v", sessions.permissionUpdates)
	}
	for _, update := range sessions.permissionUpdates {
		if update.mode != session.ChatPermissionAuto {
			t.Fatalf("update = %+v", update)
		}
	}

	other := filepath.Join(t.TempDir(), "blocked")
	if _, err := service.Update(ctx, bot.ID, UpdateInput{WorkspacePath: &other}); !errors.Is(err, ErrWorkspaceChange) {
		t.Fatalf("workspace change with chats error = %v", err)
	}
}

func TestEnsureHomeChatCreatesAndReusesActiveHome(t *testing.T) {
	service, sessions, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Scribe", Harness: "claude", PermissionMode: "accept-edits",
		Model: "claude-sonnet-4-5", Instructions: "Write clearly.",
	})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sessions.created) != 1 || !home.BotHome || home.BotID != bot.ID {
		t.Fatalf("home = %+v, created = %+v", home, sessions.created)
	}
	created := sessions.created[0]
	if created.Kind != session.KindChat || created.BotHome != true || created.Title != "Scribe" ||
		created.Harness != "claude" || created.PermissionMode != session.ChatPermissionAcceptEdits ||
		created.Model != "claude-sonnet-4-5" {
		t.Fatalf("create request = %+v", created)
	}
	again, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if again.ID != home.ID || len(sessions.created) != 1 {
		t.Fatalf("EnsureHomeChat relaunched: again=%+v created=%d", again, len(sessions.created))
	}
	// A stopped Home chat stays stopped until Resume.
	if _, err := sessions.Stop(ctx, home.ID); err != nil {
		t.Fatal(err)
	}
	stopped, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stopped.ID != home.ID || stopped.State != session.StateExited || len(sessions.created) != 1 {
		t.Fatalf("stopped home = %+v, created = %d", stopped, len(sessions.created))
	}
}

func TestStartFreshArchivesCurrentChatAndLaunchesReplacement(t *testing.T) {
	service, sessions, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Nova", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	fresh, err := service.StartFresh(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if fresh.Session.ID == home.ID || !fresh.Session.BotHome || fresh.Session.State != session.StateLive {
		t.Fatalf("fresh = %+v, old home = %+v", fresh.Session, home)
	}
	if len(sessions.stopped) != 1 || sessions.stopped[0] != home.ID {
		t.Fatalf("stopped = %+v", sessions.stopped)
	}
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != fresh.Session.ID {
		t.Fatalf("chats = %+v, %v", chats, err)
	}
	all, err := sessions.ListAllByBot(ctx, bot.ID)
	if err != nil || len(all) != 2 {
		t.Fatalf("all chats = %+v, %v", all, err)
	}
	archivedHome := all[0]
	activeHome := all[1]
	if archivedHome.ID == fresh.Session.ID {
		archivedHome, activeHome = activeHome, archivedHome
	}
	if archivedHome.ID != home.ID || !archivedHome.Archived || archivedHome.State != session.StateExited {
		t.Fatalf("archived home = %+v", archivedHome)
	}
	if activeHome.ID != fresh.Session.ID || activeHome.Archived || !activeHome.BotHome {
		t.Fatalf("active home = %+v", activeHome)
	}
	again, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil || again.ID != fresh.Session.ID {
		t.Fatalf("EnsureHomeChat = %+v, %v", again, err)
	}
}

func TestStartFreshFromStoppedChatLaunchesNewActiveChat(t *testing.T) {
	service, sessions, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Nova", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sessions.Stop(ctx, home.ID); err != nil {
		t.Fatal(err)
	}
	sessions.stopped = nil
	fresh, err := service.StartFresh(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if fresh.Session.State != session.StateLive || fresh.Session.ID == home.ID {
		t.Fatalf("fresh = %+v", fresh.Session)
	}
	if len(sessions.stopped) != 0 {
		t.Fatalf("archiving a stopped chat stopped again: %+v", sessions.stopped)
	}
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != fresh.Session.ID {
		t.Fatalf("chats = %+v, %v", chats, err)
	}
}

func TestStartFreshFailureRestoresCurrentChat(t *testing.T) {
	service, sessions, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Nova", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	sessions.createErr = errors.New("launch failed")
	if _, err := service.StartFresh(ctx, bot.ID); err == nil {
		t.Fatal("StartFresh succeeded")
	}
	sessions.createErr = nil
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != home.ID || chats[0].Archived {
		t.Fatalf("chats after failed fresh = %+v, %v", chats, err)
	}
	if len(sessions.unarchived) != 1 || sessions.unarchived[0] != home.ID {
		t.Fatalf("unarchived = %+v", sessions.unarchived)
	}
	if len(sessions.resumed) != 1 || sessions.resumed[0] != home.ID {
		t.Fatalf("resumed = %+v", sessions.resumed)
	}
	if chats[0].State != session.StateLive {
		t.Fatalf("restored state = %q", chats[0].State)
	}
}

func TestStartFreshRemovesFailedReplacementSession(t *testing.T) {
	service, sessions, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Nova", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	sessions.failLaunch = errors.New("bridge failed")
	if _, err := service.StartFresh(ctx, bot.ID); err == nil {
		t.Fatal("StartFresh succeeded")
	}
	sessions.failLaunch = nil
	all, err := sessions.ListAllByBot(ctx, bot.ID)
	if err != nil || len(all) != 1 || all[0].ID != home.ID || all[0].Archived {
		t.Fatalf("all chats after failed launch = %+v, %v", all, err)
	}
	if len(sessions.removed) != 1 {
		t.Fatalf("removed = %+v", sessions.removed)
	}
}

func TestStartFreshArchiveFailureKeepsCurrentChat(t *testing.T) {
	service, sessions, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Nova", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	sessions.archiveErr = errors.New("archive failed")
	if _, err := service.StartFresh(ctx, bot.ID); err == nil {
		t.Fatal("StartFresh succeeded")
	}
	sessions.archiveErr = nil
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != home.ID || chats[0].Archived || chats[0].State != session.StateLive {
		t.Fatalf("chats after archive failure = %+v, %v", chats, err)
	}
	if len(sessions.created) != 1 {
		t.Fatalf("created = %+v", sessions.created)
	}
}

func TestDeleteStopsChatsAndRemovesOnlyManagedWorkspace(t *testing.T) {
	service, sessions, _, dataDir := newBotTestService(t)
	ctx := context.Background()
	managed, err := service.Create(ctx, CreateInput{Name: "Managed", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(managed.WorkspacePath, "note.md"), []byte("hi"), 0o600); err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, managed.ID)
	if err != nil {
		t.Fatal(err)
	}
	sessions.addChat(session.Snapshot{
		ID: "ses_archived", BotID: managed.ID, BotHome: false, Archived: true, Title: "Old",
		Kind: session.KindChat, Harness: "claude", State: session.StateExited,
	})
	sessions.stopped = nil
	if err := service.Delete(ctx, managed.ID); err != nil {
		t.Fatal(err)
	}
	if len(sessions.stopped) != 1 || sessions.stopped[0] != home.ID {
		t.Fatalf("stopped = %+v", sessions.stopped)
	}
	if len(sessions.removed) != 2 {
		t.Fatalf("removed = %+v", sessions.removed)
	}
	if _, err := os.Stat(managed.WorkspacePath); !os.IsNotExist(err) {
		t.Fatalf("managed workspace still exists: %v", err)
	}
	if _, err := service.Get(ctx, managed.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted bot get = %v", err)
	}

	customPath := filepath.Join(t.TempDir(), "custom")
	custom, err := service.Create(ctx, CreateInput{
		Name: "Custom", Harness: "claude", PermissionMode: "ask", WorkspacePath: customPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(customPath, "keep.md"), []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := service.Delete(ctx, custom.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(customPath, "keep.md")); err != nil {
		t.Fatalf("custom workspace was removed: %v", err)
	}
	if _, err := os.Stat(dataDir); err != nil {
		t.Fatal(err)
	}
}

func TestResolveBotWorkspace(t *testing.T) {
	service, _, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Resolve", Harness: "claude", PermissionMode: "ask",
		Instructions: "Resolve me.",
	})
	if err != nil {
		t.Fatal(err)
	}
	target, err := service.ResolveBotWorkspace(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if target.Path != bot.WorkspacePath || target.Instructions != "Resolve me." {
		t.Fatalf("target = %+v", target)
	}
	if _, err := service.ResolveBotWorkspace(ctx, "bot_missing"); !errors.Is(err, session.ErrBotNotFound) {
		t.Fatalf("missing error = %v", err)
	}
}

func TestEnsureHomeChatUsesNewHarness(t *testing.T) {
	service, sessions, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Ant", Harness: "antigravity", PermissionMode: "ask",
		Model: "gemini-3-pro", Instructions: "Be brief.",
	})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if home.Harness != "antigravity" || home.ID == "" {
		t.Fatalf("home = %+v", home)
	}
	if len(sessions.created) != 1 {
		t.Fatalf("created = %+v", sessions.created)
	}
	created := sessions.created[0]
	if created.Harness != "antigravity" || created.Model != "gemini-3-pro" || created.ProviderID != "" ||
		created.PermissionMode != session.ChatPermissionAsk {
		t.Fatalf("create request = %+v", created)
	}
}

func TestUpdateHarnessWithoutChatsOnlyUpdatesBot(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Quiet", Harness: "claude", PermissionMode: "ask", Model: "claude-sonnet-4-5",
	})
	if err != nil {
		t.Fatal(err)
	}
	harness := "antigravity"
	mode := "full-access"
	model := "gemini-3-pro"
	provider := ""
	result, err := service.Update(ctx, bot.ID, UpdateInput{
		Harness: &harness, PermissionMode: &mode, Model: &model, ProviderID: &provider,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Session != nil || result.Bot.Harness != harness || result.Bot.PermissionMode != mode || result.Bot.Model != model {
		t.Fatalf("result = %+v", result)
	}
	if len(sessions.created) != 0 || len(sessions.stopped) != 0 {
		t.Fatalf("created=%+v stopped=%+v", sessions.created, sessions.stopped)
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != harness {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
}

func TestUpdateHarnessWithActiveChatRequiresConfirmation(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Guard", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	harness := "antigravity"
	_, err = service.Update(ctx, bot.ID, UpdateInput{Harness: &harness})
	if !errors.Is(err, ErrHarnessSwitchConfirmation) {
		t.Fatalf("unconfirmed switch error = %v", err)
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != "claude" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != home.ID || chats[0].Archived || chats[0].State != session.StateLive {
		t.Fatalf("chats = %+v, %v", chats, err)
	}
	if len(sessions.stopped) != 0 || len(sessions.created) != 1 {
		t.Fatalf("stopped=%+v created=%d", sessions.stopped, len(sessions.created))
	}
}

func TestUpdateHarnessConfirmedReplacesHomeChat(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Switch", Harness: "claude", PermissionMode: "accept-edits", Model: "claude-sonnet-4-5",
		Instructions: "Old instructions.",
	})
	if err != nil {
		t.Fatal(err)
	}
	service.opts.ProviderHarness = func(_ context.Context, id string) (string, error) {
		switch id {
		case "prov_claude":
			return "claude", nil
		case "prov_ant":
			return "antigravity", nil
		default:
			return "", fmt.Errorf("unknown provider %s", id)
		}
	}
	oldProvider := "prov_claude"
	if _, err := service.Update(ctx, bot.ID, UpdateInput{ProviderID: &oldProvider}); err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	harness := "antigravity"
	mode := "full-access"
	model := "gemini-3-pro"
	provider := "prov_ant"
	instructions := "New instructions."
	result, err := service.Update(ctx, bot.ID, UpdateInput{
		Harness: &harness, PermissionMode: &mode, Model: &model, ProviderID: &provider,
		Instructions: &instructions, ConfirmHarnessSwitch: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Session == nil || result.Session.ID == home.ID || result.Session.Harness != "antigravity" ||
		result.Session.BotHome != true || result.Session.State != session.StateLive {
		t.Fatalf("result = %+v", result)
	}
	if result.Bot.Harness != harness || result.Bot.ProviderID != provider || result.Bot.Model != model ||
		result.Bot.PermissionMode != mode || result.Bot.Instructions != instructions {
		t.Fatalf("bot = %+v", result.Bot)
	}
	last := sessions.created[len(sessions.created)-1]
	if last.Harness != "antigravity" || last.ProviderID != "prov_ant" || last.Model != "gemini-3-pro" ||
		last.PermissionMode != session.ChatPermissionFullAccess || !last.BotHome {
		t.Fatalf("create request = %+v", last)
	}
	all, err := sessions.ListAllByBot(ctx, bot.ID)
	if err != nil || len(all) != 2 {
		t.Fatalf("all = %+v, %v", all, err)
	}
	var oldChat, newChat *session.Snapshot
	for index := range all {
		switch all[index].ID {
		case home.ID:
			oldChat = &all[index]
		case result.Session.ID:
			newChat = &all[index]
		}
	}
	if oldChat == nil || !oldChat.Archived || oldChat.State != session.StateExited || oldChat.Harness != "claude" {
		t.Fatalf("old chat = %+v", oldChat)
	}
	if newChat == nil || newChat.Archived || newChat.Harness != "antigravity" || !newChat.BotHome {
		t.Fatalf("new chat = %+v", newChat)
	}
	if len(sessions.stopped) != 1 || sessions.stopped[0] != home.ID {
		t.Fatalf("stopped = %+v", sessions.stopped)
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != "antigravity" || stored.ProviderID != "prov_ant" || stored.Model != "gemini-3-pro" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != result.Session.ID {
		t.Fatalf("active chats = %+v, %v", chats, err)
	}
}

func TestUpdateHarnessRollbackOnCreateFailure(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Rollback", Harness: "claude", PermissionMode: "ask", Model: "claude-sonnet-4-5",
		Instructions: "Keep me.",
	})
	if err != nil {
		t.Fatal(err)
	}
	before, err := store.Bots().Get(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	sessions.createErr = errors.New("launch failed")
	harness := "antigravity"
	model := "gemini-3-pro"
	instructions := "Changed."
	_, err = service.Update(ctx, bot.ID, UpdateInput{
		Harness: &harness, Model: &model, Instructions: &instructions, ConfirmHarnessSwitch: true,
	})
	if err == nil {
		t.Fatal("switch succeeded")
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Harness != before.Harness || stored.Model != before.Model ||
		stored.Instructions != before.Instructions || stored.PermissionMode != before.PermissionMode ||
		!stored.UpdatedAt.Equal(before.UpdatedAt) {
		t.Fatalf("bot after rollback = %+v, before = %+v", stored, before)
	}
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != home.ID || chats[0].Archived || chats[0].State != session.StateLive {
		t.Fatalf("chats after rollback = %+v, %v", chats, err)
	}
	if len(sessions.unarchived) != 1 || sessions.unarchived[0] != home.ID {
		t.Fatalf("unarchived = %+v", sessions.unarchived)
	}
	if len(sessions.resumed) != 1 || sessions.resumed[0] != home.ID {
		t.Fatalf("resumed = %+v", sessions.resumed)
	}
}

func TestUpdateHarnessRollbackRemovesFailedReplacement(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Spawn", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	sessions.failLaunch = errors.New("bridge failed")
	harness := "antigravity"
	if _, err := service.Update(ctx, bot.ID, UpdateInput{Harness: &harness, ConfirmHarnessSwitch: true}); err == nil {
		t.Fatal("switch succeeded")
	}
	sessions.failLaunch = nil
	all, err := sessions.ListAllByBot(ctx, bot.ID)
	if err != nil || len(all) != 1 || all[0].ID != home.ID || all[0].Archived || all[0].State != session.StateLive {
		t.Fatalf("all chats = %+v, %v", all, err)
	}
	if len(sessions.removed) != 1 {
		t.Fatalf("removed = %+v", sessions.removed)
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != "claude" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
}

func TestUpdateHarnessBlockedWhenChatStarting(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Booting", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	starting := session.Snapshot{
		ID: "ses_starting", BotID: bot.ID, BotHome: true, Title: "Booting",
		Kind: session.KindChat, Harness: "claude", State: session.StateStarting,
		CreatedAt: botTestNow, UpdatedAt: botTestNow,
	}
	sessions.addChat(starting)
	harness := "antigravity"
	_, err = service.Update(ctx, bot.ID, UpdateInput{Harness: &harness, ConfirmHarnessSwitch: true})
	if !errors.Is(err, ErrChatStarting) {
		t.Fatalf("starting switch error = %v", err)
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != "claude" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	if len(sessions.stopped) != 0 || len(sessions.created) != 0 {
		t.Fatalf("stopped=%+v created=%+v", sessions.stopped, sessions.created)
	}
	chats, err := sessions.ListAllByBot(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != starting.ID || chats[0].Archived || chats[0].State != session.StateStarting {
		t.Fatalf("chats = %+v, %v", chats, err)
	}
}

func TestUpdateHarnessLeavesGroupSeatsUntouched(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Roomie", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	seat := session.Snapshot{
		ID: "ses_seat", BotID: bot.ID, GroupID: "grp_room", BotHome: false, Title: "Room",
		Kind: session.KindChat, Harness: "claude", State: session.StateLive,
		CreatedAt: botTestNow, UpdatedAt: botTestNow,
	}
	sessions.addChat(seat)
	harness := "antigravity"
	result, err := service.Update(ctx, bot.ID, UpdateInput{Harness: &harness})
	if err != nil {
		t.Fatal(err)
	}
	if result.Session != nil || result.Bot.Harness != "antigravity" {
		t.Fatalf("result = %+v", result)
	}
	if len(sessions.stopped) != 0 || len(sessions.created) != 0 {
		t.Fatalf("group seat touched: stopped=%+v created=%+v", sessions.stopped, sessions.created)
	}
	all, err := sessions.ListAllByBot(ctx, bot.ID)
	if err != nil || len(all) != 1 || all[0].ID != seat.ID || all[0].Archived || all[0].State != session.StateLive {
		t.Fatalf("seat after update = %+v, %v", all, err)
	}

	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	harness = "codex"
	result, err = service.Update(ctx, bot.ID, UpdateInput{Harness: &harness, ConfirmHarnessSwitch: true})
	if err != nil {
		t.Fatal(err)
	}
	if result.Session == nil || result.Session.Harness != "codex" {
		t.Fatalf("result = %+v", result)
	}
	if len(sessions.stopped) != 1 || sessions.stopped[0] != home.ID {
		t.Fatalf("stopped = %+v", sessions.stopped)
	}
	all, err = sessions.ListAllByBot(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, chat := range all {
		if chat.ID == seat.ID && (chat.Archived || chat.State != session.StateLive) {
			t.Fatalf("group seat changed: %+v", chat)
		}
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != "codex" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
}

func TestUpdateHarnessValidatesProviderBeforeChanging(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	service.opts.ProviderHarness = func(_ context.Context, id string) (string, error) {
		switch id {
		case "prov_claude":
			return "claude", nil
		case "prov_ant":
			return "antigravity", nil
		default:
			return "", fmt.Errorf("unknown provider %s", id)
		}
	}
	bot, err := service.Create(ctx, CreateInput{
		Name: "Stale", Harness: "claude", ProviderID: "prov_claude", PermissionMode: "ask",
	})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	harness := "antigravity"
	_, err = service.Update(ctx, bot.ID, UpdateInput{Harness: &harness, ConfirmHarnessSwitch: true})
	if !errors.Is(err, ErrProviderInvalid) {
		t.Fatalf("stale provider switch error = %v", err)
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != "claude" || stored.ProviderID != "prov_claude" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != home.ID || chats[0].Archived || chats[0].State != session.StateLive {
		t.Fatalf("chats = %+v, %v", chats, err)
	}
	if len(sessions.stopped) != 0 || len(sessions.created) != 1 {
		t.Fatalf("stopped=%+v created=%d", sessions.stopped, len(sessions.created))
	}

	// Legacy inconsistent Bot: harness already changed, provider and chat are stale.
	stale, err := service.Create(ctx, CreateInput{
		Name: "Legacy", Harness: "antigravity", ProviderID: "prov_claude", PermissionMode: "ask",
	})
	if err != nil {
		t.Fatal(err)
	}
	staleHome := session.Snapshot{
		ID: "ses_legacy_home", BotID: stale.ID, BotHome: true, Title: "Legacy",
		Kind: session.KindChat, Harness: "claude", State: session.StateLive,
		CreatedAt: botTestNow, UpdatedAt: botTestNow,
	}
	sessions.addChat(staleHome)
	stoppedBefore := len(sessions.stopped)
	createdBefore := len(sessions.created)
	_, err = service.StartFresh(ctx, stale.ID)
	if !errors.Is(err, ErrProviderInvalid) {
		t.Fatalf("legacy repair error = %v", err)
	}
	if len(sessions.stopped) != stoppedBefore || len(sessions.created) != createdBefore {
		t.Fatalf("repair touched chats: stopped=%+v created=%+v", sessions.stopped, sessions.created)
	}
	legacyChats, err := sessions.ListAllByBot(ctx, stale.ID)
	if err != nil || len(legacyChats) != 1 || legacyChats[0].ID != staleHome.ID ||
		legacyChats[0].Archived || legacyChats[0].State != session.StateLive {
		t.Fatalf("legacy chats = %+v, %v", legacyChats, err)
	}

	// Fixing the provider lets the same repair succeed.
	provider := "prov_ant"
	if _, err := service.Update(ctx, stale.ID, UpdateInput{ProviderID: &provider}); err != nil {
		t.Fatal(err)
	}
	fresh, err := service.StartFresh(ctx, stale.ID)
	if err != nil || fresh.Session.Harness != "antigravity" {
		t.Fatalf("fresh = %+v, %v", fresh, err)
	}
}

func TestUpdateHarnessRejectsInvalidFieldsWithoutChanges(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Check", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	empty := " "
	badMode := "yolo"
	longModel := make([]byte, 121)
	for index := range longModel {
		longModel[index] = 'm'
	}
	longInstructions := string(make([]byte, maxInstructionsBytes+1))
	for _, tc := range []struct {
		name  string
		input UpdateInput
	}{
		{"empty harness", UpdateInput{Harness: &empty, ConfirmHarnessSwitch: true}},
		{"bad permission", UpdateInput{Harness: stringPtrTest("antigravity"), PermissionMode: &badMode, ConfirmHarnessSwitch: true}},
		{"long model", UpdateInput{Harness: stringPtrTest("antigravity"), Model: stringPtrTest(string(longModel)), ConfirmHarnessSwitch: true}},
		{"long instructions", UpdateInput{Harness: stringPtrTest("antigravity"), Instructions: &longInstructions, ConfirmHarnessSwitch: true}},
	} {
		if _, err := service.Update(ctx, bot.ID, tc.input); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("%s error = %v", tc.name, err)
		}
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != "claude" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	if len(sessions.stopped) != 0 || len(sessions.created) != 1 {
		t.Fatalf("stopped=%+v created=%d", sessions.stopped, len(sessions.created))
	}
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != home.ID || chats[0].Archived {
		t.Fatalf("chats = %+v, %v", chats, err)
	}
}

func TestUpdateHarnessArchiveFailureKeepsEverything(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Stuck", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home, err := service.EnsureHomeChat(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	sessions.archiveErr = errors.New("archive failed")
	harness := "antigravity"
	if _, err := service.Update(ctx, bot.ID, UpdateInput{Harness: &harness, ConfirmHarnessSwitch: true}); err == nil {
		t.Fatal("switch succeeded")
	}
	sessions.archiveErr = nil
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != "claude" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 1 || chats[0].ID != home.ID || chats[0].Archived || chats[0].State != session.StateLive {
		t.Fatalf("chats = %+v, %v", chats, err)
	}
	if len(sessions.created) != 1 {
		t.Fatalf("created = %+v", sessions.created)
	}
}

func stringPtrTest(value string) *string { return &value }

func TestUpdateHarnessPartialArchiveFailureRestoresEarlierChats(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Partial", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	home := session.Snapshot{
		ID: "ses_home_a", BotID: bot.ID, BotHome: true, Title: "Home",
		Kind: session.KindChat, Harness: "claude", State: session.StateLive,
		CreatedAt: botTestNow, UpdatedAt: botTestNow,
	}
	side := session.Snapshot{
		ID: "ses_home_b", BotID: bot.ID, BotHome: false, Title: "Side",
		Kind: session.KindChat, Harness: "claude", State: session.StateLive,
		CreatedAt: botTestNow, UpdatedAt: botTestNow,
	}
	sessions.addChat(home)
	sessions.addChat(side)
	sessions.archiveFailOn = side.ID
	harness := "antigravity"
	if _, err := service.Update(ctx, bot.ID, UpdateInput{Harness: &harness, ConfirmHarnessSwitch: true}); err == nil {
		t.Fatal("switch succeeded despite archive failure")
	}
	sessions.archiveFailOn = ""
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil || stored.Harness != "claude" {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	if len(sessions.created) != 0 {
		t.Fatalf("created = %+v", sessions.created)
	}
	if len(sessions.unarchived) != 1 || sessions.unarchived[0] != home.ID {
		t.Fatalf("unarchived = %+v", sessions.unarchived)
	}
	if len(sessions.resumed) != 1 || sessions.resumed[0] != home.ID {
		t.Fatalf("resumed = %+v", sessions.resumed)
	}
	all, err := sessions.ListAllByBot(ctx, bot.ID)
	if err != nil || len(all) != 2 {
		t.Fatalf("all = %+v, %v", all, err)
	}
	for _, chat := range all {
		if chat.Archived || chat.State != session.StateLive {
			t.Fatalf("chat not restored: %+v", chat)
		}
	}
}

func TestRebuiltGroupSeatUsesNewHarnessAfterSwitch(t *testing.T) {
	service, sessions, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Groupie", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	seat := session.Snapshot{
		ID: "ses_seat_old", BotID: bot.ID, GroupID: "grp_room", BotHome: false,
		Title: "Room", Kind: session.KindChat, Harness: "claude", State: session.StateExited,
		CreatedAt: botTestNow, UpdatedAt: botTestNow,
	}
	sessions.addChat(seat)
	harness := "antigravity"
	if _, err := service.Update(ctx, bot.ID, UpdateInput{Harness: &harness}); err != nil {
		t.Fatal(err)
	}
	if len(sessions.stopped) != 0 || len(sessions.created) != 0 {
		t.Fatalf("switch touched group seat: stopped=%+v created=%+v", sessions.stopped, sessions.created)
	}
	sessions.resumeErr = errors.New("resume failed")
	rebuilt, err := service.EnsureGroupSeatSession(ctx, "grp_room", bot.ID, "Room", "Room", true)
	if err != nil {
		t.Fatal(err)
	}
	if rebuilt.Harness != "antigravity" || rebuilt.GroupID != "grp_room" {
		t.Fatalf("rebuilt seat = %+v", rebuilt)
	}
	if len(sessions.created) != 1 {
		t.Fatalf("created = %+v", sessions.created)
	}
	req := sessions.created[0]
	if req.Harness != "antigravity" || req.GroupID != "grp_room" {
		t.Fatalf("seat create request = %+v", req)
	}
	if len(sessions.removed) != 1 || sessions.removed[0] != seat.ID {
		t.Fatalf("removed = %+v", sessions.removed)
	}
}

func TestManageBotsCapabilityDefaultsValidationAndLineage(t *testing.T) {
	service, _, store, _ := newBotTestService(t)
	ctx := context.Background()

	regular, err := service.Create(ctx, CreateInput{Name: "Nova", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	if regular.ManageBotsEnabled || regular.ManageBotsMaxSubBots != DefaultManageBotsMaxSubBots ||
		regular.ManageBotsMaxDepth != DefaultManageBotsMaxDepth {
		t.Fatalf("default manageBots = %+v", regular)
	}
	if regular.CreatedByHostID != "" || regular.CreatedByBotID != "" {
		t.Fatalf("owner-created bot has lineage: %+v", regular)
	}

	supervisor, err := service.Create(ctx, CreateInput{
		Name: "Yancy", Harness: "claude", PermissionMode: "accept-edits",
		ManageBots: &ManageBotsInput{Enabled: true, MaxSubBots: 5, MaxDepth: 1},
	})
	if err != nil || !supervisor.ManageBotsEnabled || supervisor.ManageBotsMaxSubBots != 5 {
		t.Fatalf("supervisor create = %+v, %v", supervisor, err)
	}

	child, err := service.Create(ctx, CreateInput{
		Name: "Scout 8Q2K", Harness: "claude", PermissionMode: "ask",
		CreatedBy: &LineageInput{HostID: "hst_1", BotID: supervisor.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if child.CreatedByHostID != "hst_1" || child.CreatedByBotID != supervisor.ID || child.ManageBotsEnabled {
		t.Fatalf("child lineage = %+v", child)
	}

	if _, err := service.Create(ctx, CreateInput{
		Name: "Bad", Harness: "claude", PermissionMode: "ask",
		ManageBots: &ManageBotsInput{Enabled: true, MaxSubBots: 5, MaxDepth: 1},
		CreatedBy:  &LineageInput{HostID: "hst_1", BotID: supervisor.ID},
	}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("child with manageBots enabled = %v", err)
	}
	if _, err := service.Create(ctx, CreateInput{
		Name: "Bad", Harness: "claude", PermissionMode: "ask",
		ManageBots: &ManageBotsInput{MaxSubBots: 21, MaxDepth: 1},
	}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("maxSubBots 21 = %v", err)
	}
	if _, err := service.Create(ctx, CreateInput{
		Name: "Bad", Harness: "claude", PermissionMode: "ask",
		ManageBots: &ManageBotsInput{MaxSubBots: 5, MaxDepth: 2},
	}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("maxDepth 2 = %v", err)
	}
	if _, err := service.Create(ctx, CreateInput{
		Name: "Bad", Harness: "claude", PermissionMode: "ask",
		CreatedBy: &LineageInput{HostID: "hst_1"},
	}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("partial lineage = %v", err)
	}

	updated, err := service.Update(ctx, supervisor.ID, UpdateInput{
		ManageBots: &ManageBotsInput{Enabled: true, MaxSubBots: 2, MaxDepth: 0},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !updated.Bot.ManageBotsEnabled || updated.Bot.ManageBotsMaxSubBots != 2 || updated.Bot.ManageBotsMaxDepth != 0 {
		t.Fatalf("updated manageBots = %+v", updated.Bot)
	}
	stored, err := store.Bots().Get(ctx, supervisor.ID)
	if err != nil || stored.ManageBotsMaxSubBots != 2 || stored.ManageBotsMaxDepth != 0 {
		t.Fatalf("stored manageBots = %+v, %v", stored, err)
	}
	if _, err := service.Update(ctx, supervisor.ID, UpdateInput{
		ManageBots: &ManageBotsInput{Enabled: true, MaxSubBots: 21, MaxDepth: 1},
	}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("update maxSubBots 21 = %v", err)
	}
	afterInvalid, err := store.Bots().Get(ctx, supervisor.ID)
	if err != nil || afterInvalid.ManageBotsMaxSubBots != 2 {
		t.Fatalf("invalid update changed row: %+v, %v", afterInvalid, err)
	}
}
