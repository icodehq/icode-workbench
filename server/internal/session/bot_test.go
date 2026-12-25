package session

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

type staticBotResolver struct {
	target BotWorkspaceTarget
	err    error
}

func (r staticBotResolver) ResolveBotWorkspace(context.Context, string) (BotWorkspaceTarget, error) {
	return r.target, r.err
}

func TestBotChatCreateInjectsInstructionsAndModelAndResumes(t *testing.T) {
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	workspace := t.TempDir()
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	bot := hostdata.Bot{
		ID: "bot_1", Name: "Nova", Harness: "claude", PermissionMode: string(ChatPermissionAsk),
		Model: "claude-opus-4-1", Instructions: "Always be concise.",
		WorkspacePath: workspace, WorkspacePathKey: hostdata.PathKey(workspace),
		WorkspaceManaged: true, CreatedAt: testNow, UpdatedAt: testNow,
	}
	if err := store.Bots().Insert(context.Background(), bot); err != nil {
		t.Fatal(err)
	}
	chat := newFakeChatRuntime()
	chat.adapters[0].Instructions = true
	resolver := staticBotResolver{target: BotWorkspaceTarget{Path: workspace, Instructions: bot.Instructions}}
	service := newChatTestServiceWith(t, dataDir, store, hostdata.WorktreeTarget{}, chat, func(opts *Options) {
		opts.Bots = resolver
	})

	result, err := service.Create(context.Background(), CreateRequest{
		BotID: "bot_1", BotHome: true, Title: "Nova", Kind: KindChat,
		Harness: "claude", PermissionMode: ChatPermissionAsk, Model: bot.Model,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	if result.Session.BotID != "bot_1" || !result.Session.BotHome || result.Session.WorktreeID != "" {
		t.Fatalf("snapshot = %+v", result.Session)
	}
	if len(chat.opened) != 1 {
		t.Fatalf("opened = %+v", chat.opened)
	}
	first := chat.opened[0]
	if first.WorktreePath != workspace || first.Launch.Cwd != workspace {
		t.Fatalf("launch path = %q cwd = %q", first.WorktreePath, first.Launch.Cwd)
	}
	if first.Instructions != "Always be concise." {
		t.Fatalf("instructions = %q", first.Instructions)
	}
	if first.Model != "claude-opus-4-1" || first.PermissionMode != ChatPermissionAsk {
		t.Fatalf("model = %q mode = %q", first.Model, first.PermissionMode)
	}
	stored, err := store.Chat().GetChatSession(context.Background(), sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Model != "claude-opus-4-1" {
		t.Fatalf("stored chat session = %+v", stored)
	}

	// Bot chats are absent from the worktree fleet list and present in ListByBot.
	if all, err := service.List(context.Background(), ""); err != nil || len(all) != 0 {
		t.Fatalf("host list = %+v, %v", all, err)
	}
	byBot, err := service.ListByBot(context.Background(), "bot_1")
	if err != nil || len(byBot) != 1 || byBot[0].ID != sessionID {
		t.Fatalf("bot list = %+v, %v", byBot, err)
	}

	if _, err := service.Stop(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Resume(context.Background(), sessionID); err != nil {
		t.Fatal(err)
	}
	if len(chat.opened) != 2 {
		t.Fatalf("resume opened = %d", len(chat.opened))
	}
	resumed := chat.opened[1]
	if resumed.WorktreePath != workspace || resumed.Instructions != "Always be concise." ||
		resumed.Model != "claude-opus-4-1" || resumed.PermissionMode != ChatPermissionAsk {
		t.Fatalf("resumed request = %+v", resumed)
	}
}

func TestArchiveBotChatHidesItAndFreesHomeSlot(t *testing.T) {
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	workspace := t.TempDir()
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	bot := hostdata.Bot{
		ID: "bot_1", Name: "Nova", Harness: "claude", PermissionMode: string(ChatPermissionAsk),
		WorkspacePath: workspace, WorkspacePathKey: hostdata.PathKey(workspace),
		WorkspaceManaged: true, CreatedAt: testNow, UpdatedAt: testNow,
	}
	if err := store.Bots().Insert(context.Background(), bot); err != nil {
		t.Fatal(err)
	}
	chat := newFakeChatRuntime()
	resolver := staticBotResolver{target: BotWorkspaceTarget{Path: workspace}}
	service := newChatTestServiceWith(t, dataDir, store, hostdata.WorktreeTarget{}, chat, func(opts *Options) {
		opts.Bots = resolver
	})
	first, err := service.Create(context.Background(), CreateRequest{
		BotID: "bot_1", BotHome: true, Title: "Nova", Kind: KindChat,
		Harness: "claude", PermissionMode: ChatPermissionAsk,
	})
	if err != nil {
		t.Fatal(err)
	}
	firstID := first.Session.ID
	archived, err := service.Archive(context.Background(), firstID)
	if err != nil {
		t.Fatal(err)
	}
	if !archived.Archived || archived.State != StateExited {
		t.Fatalf("archived = %+v", archived)
	}
	active, err := service.ListByBot(context.Background(), "bot_1")
	if err != nil || len(active) != 0 {
		t.Fatalf("active after archive = %+v, %v", active, err)
	}
	all, err := service.ListAllByBot(context.Background(), "bot_1")
	if err != nil || len(all) != 1 || all[0].ID != firstID || !all[0].Archived {
		t.Fatalf("all after archive = %+v, %v", all, err)
	}
	fetched, err := service.Get(context.Background(), firstID)
	if err != nil || !fetched.Archived {
		t.Fatalf("archived get = %+v, %v", fetched, err)
	}

	replacement, err := service.Create(context.Background(), CreateRequest{
		BotID: "bot_1", BotHome: true, Title: "Nova", Kind: KindChat,
		Harness: "claude", PermissionMode: ChatPermissionAsk,
	})
	if err != nil {
		t.Fatalf("create replacement home: %v", err)
	}
	active, err = service.ListByBot(context.Background(), "bot_1")
	if err != nil || len(active) != 1 || active[0].ID != replacement.Session.ID {
		t.Fatalf("active after replacement = %+v, %v", active, err)
	}
	if _, err := service.Unarchive(context.Background(), firstID); !errors.Is(err, hostdata.ErrConflict) {
		t.Fatalf("unarchive over active home error = %v", err)
	}
}

func TestBotSessionValidationAndResolverErrors(t *testing.T) {
	dataDir := t.TempDir()
	store := openChatStore(t, dataDir)
	chat := newFakeChatRuntime()
	service := newChatTestServiceWith(t, dataDir, store, hostdata.WorktreeTarget{}, chat, func(opts *Options) {
		opts.Bots = staticBotResolver{err: ErrBotNotFound}
	})
	if _, err := service.Create(context.Background(), CreateRequest{
		BotID: "bot_missing", Kind: KindChat, Harness: "claude", PermissionMode: ChatPermissionAsk,
	}); !errors.Is(err, ErrBotNotFound) {
		t.Fatalf("missing bot error = %v", err)
	}
	if _, err := service.Create(context.Background(), CreateRequest{
		BotID: "bot_1", Kind: KindTerminal, Harness: "claude",
	}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("terminal bot session error = %v", err)
	}
}
