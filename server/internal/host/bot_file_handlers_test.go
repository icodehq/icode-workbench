package host

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/bot"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

func botFileTestAgent(t *testing.T) (*Agent, string) {
	t.Helper()
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	chat := botTestChatRuntime{adapters: []session.ChatAdapterInfo{{
		Harness:         "claude",
		PermissionModes: []session.ChatPermissionMode{session.ChatPermissionAsk, session.ChatPermissionFullAccess},
		Instructions:    true,
	}}}
	service, err := session.New(session.Options{
		DataDir: dataDir, Store: store, Chat: chat, Worktrees: botTestWorktrees{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	botService, err := bot.New(bot.Options{Store: store, DataDir: dataDir})
	if err != nil {
		t.Fatal(err)
	}
	workspaceService, err := workspace.New(workspace.Options{DataDir: dataDir, Store: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = workspaceService.Close() })
	return &Agent{store: store, service: service, bot: botService, workspace: workspaceService}, dataDir
}

func createTestBot(t *testing.T, agent *Agent) protocol.BotSnapshot {
	t.Helper()
	created, err := agent.handleRequest(context.Background(), protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Nova", Harness: "claude", PermissionMode: "ask",
	}))
	if err != nil {
		t.Fatal(err)
	}
	return created.(protocol.BotSnapshot)
}

func writeBotFile(t *testing.T, root, rel, body string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func rpcErrorOf(t *testing.T, err error) *protocol.RPCError {
	t.Helper()
	var rpc *protocol.RPCError
	if !errors.As(err, &rpc) || rpc.Data == nil {
		t.Fatalf("error = %#v", err)
	}
	return rpc
}

func rpcErrorCode(t *testing.T, err error) string {
	t.Helper()
	return rpcErrorOf(t, err).Data.Code
}

func TestBotFileHandlersListReadPreview(t *testing.T) {
	agent, _ := botFileTestAgent(t)
	ctx := context.Background()
	bot := createTestBot(t, agent)
	writeBotFile(t, bot.WorkspacePath, "plan.md", "# Plan\n")
	writeBotFile(t, bot.WorkspacePath, "notes/audit-pagination-rollout.md", "# Rollout\n")
	writeBotFile(t, bot.WorkspacePath, "notes/checklist.md", "- docs\n")
	writeBotFile(t, bot.WorkspacePath, ".env", "SECRET=1\n")
	png := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
		0x54, 0x78, 0xda, 0x63, 0x60, 0x60, 0x60, 0xf8,
		0x0f, 0x00, 0x01, 0x04, 0x01, 0x00, 0x18, 0xdd,
		0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
		0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
	}
	if err := os.WriteFile(filepath.Join(bot.WorkspacePath, "preview.png"), png, 0o644); err != nil {
		t.Fatal(err)
	}

	list := func(params protocol.BotFileListParams) protocol.FileListing {
		t.Helper()
		got, err := agent.handleRequest(ctx, protocol.MethodBotFileList, mustJSON(t, params))
		if err != nil {
			t.Fatal(err)
		}
		return got.(protocol.FileListing)
	}
	root := list(protocol.BotFileListParams{BotID: bot.ID})
	names := map[string]string{}
	for _, entry := range root.Entries {
		names[entry.Name] = entry.Kind
	}
	if names["notes"] != "directory" || names["plan.md"] != "file" || names["preview.png"] != "file" || names[".env"] != "file" {
		t.Fatalf("root entries = %+v", root.Entries)
	}
	hidden := list(protocol.BotFileListParams{BotID: bot.ID, HideDotfiles: true})
	for _, entry := range hidden.Entries {
		if entry.Name == ".env" {
			t.Fatalf("hideDotfiles returned .env: %+v", hidden.Entries)
		}
	}
	notes := list(protocol.BotFileListParams{BotID: bot.ID, Path: "notes"})
	if len(notes.Entries) != 2 || notes.Path != "notes" {
		t.Fatalf("notes = %+v", notes)
	}
	for _, entry := range notes.Entries {
		if entry.Path != "notes/"+entry.Name {
			t.Fatalf("entry path = %q", entry.Path)
		}
	}

	read, err := agent.handleRequest(ctx, protocol.MethodBotFileRead, mustJSON(t, protocol.BotFileReadParams{
		BotID: bot.ID, Path: "notes/audit-pagination-rollout.md",
	}))
	if err != nil {
		t.Fatal(err)
	}
	content := read.(protocol.FileContent)
	if content.Data != "# Rollout\n" || content.Binary || content.TooLarge || content.ETag == "" {
		t.Fatalf("read = %+v", content)
	}

	if _, err := agent.handleRequest(ctx, protocol.MethodBotFileList, mustJSON(t, protocol.BotFileListParams{BotID: "missing"})); rpcErrorCode(t, err) != protocol.ErrBotNotFound {
		t.Fatalf("missing bot list error = %v", err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodBotFileRead, mustJSON(t, protocol.BotFileReadParams{
		BotID: bot.ID, Path: "notes/missing.md",
	})); rpcErrorCode(t, err) != protocol.ErrPathNotFound {
		t.Fatalf("missing file error = %v", err)
	}
	writeBotFile(t, filepath.Dir(bot.WorkspacePath), "outside.txt", "outside\n")
	if _, err := agent.handleRequest(ctx, protocol.MethodBotFileRead, mustJSON(t, protocol.BotFileReadParams{
		BotID: bot.ID, Path: "../outside.txt",
	})); rpcErrorCode(t, err) != protocol.ErrInvalidRequest {
		t.Fatalf("escape error = %v", err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodBotFileRead, mustJSON(t, protocol.BotFileReadParams{
		BotID: bot.ID, Path: "/etc/passwd",
	})); err == nil {
		t.Fatal("absolute path should be rejected")
	}

	preview, err := agent.handleRequest(ctx, protocol.MethodBotFilePreview, mustJSON(t, protocol.BotFilePreviewParams{
		BotID: bot.ID, Path: "preview.png",
	}))
	if err != nil {
		t.Fatal(err)
	}
	result := preview.(protocol.FilePreviewResult)
	if result.Path != "preview.png" || result.DataB64 == "" || result.Size != int64(len(png)) {
		t.Fatalf("preview = %+v", result)
	}
	decoded, err := base64.StdEncoding.DecodeString(result.DataB64)
	if err != nil || string(decoded) != string(png) {
		t.Fatalf("preview data mismatch: %v", err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodBotFilePreview, mustJSON(t, protocol.BotFilePreviewParams{
		BotID: bot.ID, Path: "plan.md",
	})); rpcErrorCode(t, err) != protocol.ErrUnsupportedMedia {
		t.Fatalf("non-image preview error = %v", err)
	}

	writeBotFile(t, bot.WorkspacePath, "clips/demo.mp4", "0123456789abcdef")
	statRaw, err := agent.handleRequest(ctx, protocol.MethodBotFileStat, mustJSON(t, protocol.BotFileStatParams{
		BotID: bot.ID, Path: "clips/demo.mp4",
	}))
	if err != nil {
		t.Fatal(err)
	}
	stat := statRaw.(protocol.FileStatResult)
	if stat.Kind != "file" || stat.Size != 16 || stat.ETag == "" {
		t.Fatalf("stat = %+v", stat)
	}
	rangeRaw, err := agent.handleRequest(ctx, protocol.MethodBotFileRange, mustJSON(t, protocol.BotFileRangeParams{
		BotID: bot.ID, Path: "clips/demo.mp4", Offset: 4, Length: 6,
	}))
	if err != nil {
		t.Fatal(err)
	}
	fileRange := rangeRaw.(protocol.FileRangeResult)
	decodedRange, err := base64.StdEncoding.DecodeString(fileRange.DataB64)
	if err != nil || string(decodedRange) != "456789" || fileRange.Offset != 4 || fileRange.Length != 6 ||
		fileRange.Size != 16 || fileRange.EOF || fileRange.ETag == "" {
		t.Fatalf("range = %+v (%v)", fileRange, err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodBotFileRange, mustJSON(t, protocol.BotFileRangeParams{
		BotID: bot.ID, Path: "clips/demo.mp4", Offset: 0, Length: protocol.MaxFileRangeBytes + 1,
	})); err == nil {
		t.Fatal("oversized range should be rejected")
	}
}
