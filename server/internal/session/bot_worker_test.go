package session

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func TestBotWorkGuideTeachesWorkerCleanup(t *testing.T) {
	for _, want := range []string{
		"worker cleanup <workerId> --delete-branch",
		"worker cleanup <workerId>",
		"marks the worker cleaned",
		"worker read <workerId>",
		"git worktree remove",
		"git branch -d",
		"finished workers",
		"stop a running worker first",
		"keep the worktree for review",
		"--worktree <worktreeId>",
		"--worktree branch:<name>",
		"icode/<title-slug>",
		"Prefer reuse over opening more worktrees",
		"do not start another worker or worktree just to run checks",
		"Keep docs, specs, and evidence in the workspace folder",
		"cleaned up automatically after 24 hours",
	} {
		if !strings.Contains(BotWorkGuide, want) {
			t.Fatalf("BotWorkGuide does not mention %q", want)
		}
	}
}

func TestBotChatInjectsCLIEnvAndWorkerGuide(t *testing.T) {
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
	chat.adapters[0].Instructions = true
	resolver := staticBotResolver{target: BotWorkspaceTarget{Path: workspace, Instructions: "Base."}}
	calls := 0
	service := newChatTestServiceWith(t, dataDir, store, hostdata.WorktreeTarget{}, chat, func(opts *Options) {
		opts.Bots = resolver
		opts.BotWorkGuide = "Use the workers CLI."
		opts.BotEnv = func(_ context.Context, botID, sessionID string) (map[string]string, error) {
			calls++
			if botID != "bot_1" || sessionID == "" {
				t.Fatalf("BotEnv args = %q %q", botID, sessionID)
			}
			return map[string]string{
				"ICODE_BOT_TOKEN":   "bcl_test",
				"ICODE_CLI_COMMAND": "icodectl",
			}, nil
		}
	})
	result, err := service.Create(context.Background(), CreateRequest{
		BotID: "bot_1", BotHome: true, Title: "Nova", Kind: KindChat,
		Harness: "claude", PermissionMode: ChatPermissionAsk,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(chat.opened) != 1 {
		t.Fatalf("opened = %+v", chat.opened)
	}
	opened := chat.opened[0]
	if opened.Instructions != "Base.\n\nUse the workers CLI." {
		t.Fatalf("instructions = %q", opened.Instructions)
	}
	if opened.Launch.Env["ICODE_BOT_TOKEN"] != "bcl_test" || opened.Launch.Env["ICODE_CLI_COMMAND"] != "icodectl" {
		t.Fatalf("env = %+v", opened.Launch.Env)
	}
	if _, err := service.Stop(context.Background(), result.Session.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Resume(context.Background(), result.Session.ID); err != nil {
		t.Fatal(err)
	}
	if len(chat.opened) != 2 || chat.opened[1].Launch.Env["ICODE_BOT_TOKEN"] != "bcl_test" ||
		chat.opened[1].Instructions != "Base.\n\nUse the workers CLI." {
		t.Fatalf("resumed = %+v", chat.opened)
	}
	if calls != 2 {
		t.Fatalf("BotEnv calls = %d", calls)
	}
}

func TestPromptChatWithOriginPersistsTurnOrigin(t *testing.T) {
	chat := newFakeChatRuntime()
	service, _, _ := newChatTestEnv(t, chat)
	result, err := service.Create(context.Background(), CreateRequest{
		WorktreeID: "wt_chat", Title: "Chat", Kind: KindChat,
		Harness: "claude", PermissionMode: ChatPermissionAsk,
	})
	if err != nil {
		t.Fatal(err)
	}
	sessionID := result.Session.ID
	turnID, err := service.PromptChatWithOrigin(context.Background(), sessionID,
		"[Worker report] Done.", nil, "worker", "wrk_1")
	if err != nil {
		t.Fatal(err)
	}
	page, err := service.ChatHistory(context.Background(), sessionID, 0, 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Turns) != 1 || page.Turns[0].TurnID != turnID ||
		page.Turns[0].Origin != "worker" || page.Turns[0].OriginRef != "wrk_1" ||
		page.Turns[0].Prompt != "[Worker report] Done." {
		t.Fatalf("turns = %+v", page.Turns)
	}
}
