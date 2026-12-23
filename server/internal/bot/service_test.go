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
	removed           []string
	permissionUpdates []permissionUpdate
}

func (f *fakeSessions) Create(_ context.Context, req session.CreateRequest) (session.LaunchResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.created = append(f.created, req)
	id := fmt.Sprintf("ses_test_%d", len(f.created))
	snap := session.Snapshot{
		ID: id, BotID: req.BotID, BotHome: req.BotHome, Title: req.Title,
		Kind: req.Kind, Harness: req.Harness, ProviderID: req.ProviderID,
		PermissionMode: req.PermissionMode, State: session.StateLive,
		CreatedAt: botTestNow, UpdatedAt: botTestNow,
	}
	f.chats = append(f.chats, snap)
	return session.LaunchResult{Session: snap}, nil
}

func (f *fakeSessions) ListByBot(_ context.Context, botID string) ([]session.Snapshot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []session.Snapshot
	for _, chat := range f.chats {
		if chat.BotID == botID {
			out = append(out, chat)
		}
	}
	return out, nil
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
	if updated.Name != name || updated.Role != role || updated.Model != model ||
		updated.Instructions != instructions || updated.AvatarShape != shape || updated.AvatarColor != color {
		t.Fatalf("updated = %+v", updated)
	}

	custom := filepath.Join(t.TempDir(), "forge-files")
	updated, err = service.Update(ctx, bot.ID, UpdateInput{WorkspacePath: &custom})
	if err != nil {
		t.Fatal(err)
	}
	if updated.WorkspacePath != custom || updated.WorkspaceManaged {
		t.Fatalf("custom update = %+v", updated)
	}
	defaultPath := filepath.Join(dataDir, "bots", bot.ID)
	updated, err = service.Update(ctx, bot.ID, UpdateInput{WorkspacePath: &defaultPath})
	if err != nil {
		t.Fatal(err)
	}
	if !updated.WorkspaceManaged || updated.WorkspacePath != defaultPath {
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
	if updated.PermissionMode != auto {
		t.Fatalf("permission = %q", updated.PermissionMode)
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

func TestHomeAndSideChats(t *testing.T) {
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

	side, err := service.CreateChat(ctx, bot.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if side.Session.BotHome || side.Session.Title != "New chat" || len(sessions.created) != 2 {
		t.Fatalf("side = %+v", side)
	}
	side2, err := service.CreateChat(ctx, bot.ID, "  Release notes  ")
	if err != nil {
		t.Fatal(err)
	}
	if side2.Session.Title != "Release notes" {
		t.Fatalf("side2 title = %q", side2.Session.Title)
	}
	chats, err := service.Chats(ctx, bot.ID)
	if err != nil || len(chats) != 3 {
		t.Fatalf("chats = %+v, %v", chats, err)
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
	side, err := service.CreateChat(ctx, managed.ID, "Side")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sessions.Stop(ctx, side.Session.ID); err != nil {
		t.Fatal(err)
	}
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
