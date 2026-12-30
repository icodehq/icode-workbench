package host

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/activity"
	"github.com/icodehq/icode-workbench/server/internal/bot"
	"github.com/icodehq/icode-workbench/server/internal/harness"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
	"github.com/icodehq/icode-workbench/server/internal/session"
	"github.com/icodehq/icode-workbench/server/internal/workspace"
)

type groupTestChat struct {
	sessionID string
	events    chan session.ChatEvent
}

func (c *groupTestChat) ProviderHandle() string { return "handle-" + c.sessionID }
func (c *groupTestChat) Prompt(context.Context, session.ChatTurn) error {
	return nil
}
func (c *groupTestChat) Steer(context.Context, string, string) error { return nil }
func (c *groupTestChat) Cancel(context.Context, string) error        { return nil }
func (c *groupTestChat) Respond(context.Context, session.ChatResponse) error {
	return nil
}
func (c *groupTestChat) Commands(context.Context) ([]session.ChatCommand, error) { return nil, nil }
func (c *groupTestChat) SetPermissionMode(_ context.Context, mode session.ChatPermissionMode) (session.PermissionModeResult, error) {
	return session.PermissionModeResult{Mode: mode, Applied: true}, nil
}
func (c *groupTestChat) Close(context.Context) error      { return nil }
func (c *groupTestChat) Events() <-chan session.ChatEvent { return c.events }

type groupTestDetector struct{}

func (groupTestDetector) Detect(_ context.Context, def harness.Definition) (harness.Detection, error) {
	return harness.Detection{ID: def.ID, Status: harness.Available, Argv: []string{"fake-chat"}}, nil
}
func (groupTestDetector) Environ() []string { return nil }

type groupTestChatRuntime struct {
	opened []session.ChatOpenRequest
}

func (r *groupTestChatRuntime) Start(context.Context) error { return nil }
func (r *groupTestChatRuntime) Adapters() []session.ChatAdapterInfo {
	return []session.ChatAdapterInfo{{
		Harness: "claude",
		PermissionModes: []session.ChatPermissionMode{
			session.ChatPermissionAsk, session.ChatPermissionAcceptEdits,
			session.ChatPermissionAuto, session.ChatPermissionFullAccess,
		},
		Instructions: true,
	}}
}
func (r *groupTestChatRuntime) open(req session.ChatOpenRequest) (session.ChatSession, error) {
	r.opened = append(r.opened, req)
	return &groupTestChat{sessionID: req.SessionID, events: make(chan session.ChatEvent, 16)}, nil
}
func (r *groupTestChatRuntime) Open(_ context.Context, req session.ChatOpenRequest) (session.ChatSession, error) {
	return r.open(req)
}
func (r *groupTestChatRuntime) Resume(_ context.Context, req session.ChatOpenRequest) (session.ChatSession, error) {
	return r.open(req)
}
func (r *groupTestChatRuntime) Close(context.Context) error { return nil }

func groupTestAgent(t *testing.T) (*Agent, *groupTestChatRuntime) {
	t.Helper()
	dataDir := t.TempDir()
	store, err := hostdata.Open(filepath.Join(dataDir, "host.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	chat := &groupTestChatRuntime{}
	workspaceService, err := workspace.New(workspace.Options{DataDir: dataDir, Store: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = workspaceService.Close() })
	botService, err := bot.New(bot.Options{Store: store, DataDir: dataDir})
	if err != nil {
		t.Fatal(err)
	}
	service, err := session.New(session.Options{
		DataDir: dataDir, Store: store, Chat: chat, Worktrees: botTestWorktrees{},
		HarnessDetector: groupTestDetector{},
		Bots:            botService, Groups: botService,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	if err := service.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	botService.AttachSessions(service)
	return &Agent{
		store: store, workspace: workspaceService, service: service, bot: botService,
		backend: serviceBackend{service: service, workspace: workspaceService, detector: groupTestDetector{}},
	}, chat
}

func groupTestBot(t *testing.T, agent *Agent) protocol.BotSnapshot {
	t.Helper()
	created, err := agent.handleRequest(context.Background(), protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: "Nova", Role: "Coordinator", Harness: "claude", PermissionMode: "ask",
		Instructions: "Base instructions.",
	}))
	if err != nil {
		t.Fatal(err)
	}
	return created.(protocol.BotSnapshot)
}

func groupTestWorkspace(t *testing.T, agent *Agent, groupID, name, folder string) protocol.GroupWorkspaceSnapshot {
	t.Helper()
	created, err := agent.handleRequest(context.Background(), protocol.MethodGroupWorkspaceCreate,
		mustJSON(t, protocol.GroupWorkspaceCreateParams{GroupID: groupID, Name: name, Folder: folder}))
	if err != nil {
		t.Fatal(err)
	}
	return created.(protocol.GroupWorkspaceSnapshot)
}

func TestGroupWorkspaceCreateDeleteAndValidation(t *testing.T) {
	agent, _ := groupTestAgent(t)
	ctx := context.Background()
	ws := groupTestWorkspace(t, agent, "grp_release", "Release room", "group-release-room")
	if ws.Folder != "group-release-room" || !strings.HasSuffix(ws.WorkspacePath, filepath.Join("bots", "group-release-room")) {
		t.Fatalf("workspace = %+v", ws)
	}
	if info, err := os.Stat(ws.WorkspacePath); err != nil || !info.IsDir() {
		t.Fatalf("workspace dir = %v", err)
	}
	// Duplicate ID and duplicate folder are rejected.
	_, err := agent.handleRequest(ctx, protocol.MethodGroupWorkspaceCreate,
		mustJSON(t, protocol.GroupWorkspaceCreateParams{GroupID: "grp_release", Name: "Other", Folder: "group-other"}))
	if err == nil || rpcErrorCode(t, err) != protocol.ErrBotConflict {
		t.Fatalf("duplicate id error = %v", err)
	}
	_, err = agent.handleRequest(ctx, protocol.MethodGroupWorkspaceCreate,
		mustJSON(t, protocol.GroupWorkspaceCreateParams{GroupID: "grp_dup", Name: "Other", Folder: "group-release-room"}))
	if err == nil || rpcErrorCode(t, err) != protocol.ErrBotConflict {
		t.Fatalf("duplicate folder error = %v", err)
	}
	for _, bad := range []string{"", "group-", "release-room", "group-a/b", "group-UPPER", "group-a--b", "group-x-"} {
		_, err = agent.handleRequest(ctx, protocol.MethodGroupWorkspaceCreate,
			mustJSON(t, protocol.GroupWorkspaceCreateParams{GroupID: "grp_bad", Name: "Bad", Folder: bad}))
		if err == nil {
			t.Fatalf("folder %q was accepted", bad)
		}
	}
	// A separate folder is accepted alongside the first room.
	bot := groupTestBot(t, agent)
	second := groupTestWorkspace(t, agent, "grp_second", "Second room", "group-second-room")
	if second.Folder != "group-second-room" {
		t.Fatalf("second workspace = %+v", second)
	}

	// Deleting refuses while a live seat session exists.
	seat := ensureGroupSeat(t, agent, "grp_release", bot.ID, "Release room — Nova", "Release room")
	if seat.GroupID != "grp_release" {
		t.Fatalf("seat = %+v", seat)
	}
	_, err = agent.handleRequest(ctx, protocol.MethodGroupWorkspaceDelete,
		mustJSON(t, protocol.GroupWorkspaceDeleteParams{GroupID: "grp_release"}))
	if rpc, ok := err.(*protocol.RPCError); !ok || rpc.Data == nil || rpc.Data.Code != protocol.ErrGroupConflict {
		t.Fatalf("delete with active seat error = %#v", err)
	}
	// Closing the seat clears the guard.
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupMemberClose,
		mustJSON(t, protocol.GroupMemberCloseParams{GroupID: "grp_release", BotID: bot.ID})); err != nil {
		t.Fatalf("close seat: %v", err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupWorkspaceDelete,
		mustJSON(t, protocol.GroupWorkspaceDeleteParams{GroupID: "grp_release"})); err != nil {
		t.Fatalf("delete workspace: %v", err)
	}
	if _, err := os.Stat(ws.WorkspacePath); !os.IsNotExist(err) {
		t.Fatalf("workspace folder still exists: %v", err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupWorkspaceDelete,
		mustJSON(t, protocol.GroupWorkspaceDeleteParams{GroupID: "grp_release"})); rpcErrorCode(t, err) != protocol.ErrGroupNotFound {
		t.Fatalf("repeat delete error = %v", err)
	}
}

func ensureGroupSeat(t *testing.T, agent *Agent, groupID, botID, title, roomName string) protocol.SessionSnapshot {
	t.Helper()
	got, err := agent.handleRequest(context.Background(), protocol.MethodGroupMemberSession,
		mustJSON(t, protocol.GroupMemberSessionParams{
			GroupID: groupID, BotID: botID, Title: title, RoomName: roomName,
		}))
	if err != nil {
		t.Fatal(err)
	}
	return got.(protocol.SessionSnapshot)
}

func TestGroupMemberSessionSharedAndRemote(t *testing.T) {
	agent, chat := groupTestAgent(t)
	ctx := context.Background()
	bot := groupTestBot(t, agent)
	ws := groupTestWorkspace(t, agent, "grp_release", "Release room", "group-release-room")
	seat := ensureGroupSeat(t, agent, "grp_release", bot.ID, "Release room — Nova", "Release room")
	if seat.GroupID != "grp_release" || seat.BotHome || seat.BotID != bot.ID || seat.State != "live" {
		t.Fatalf("seat = %+v", seat)
	}
	if len(chat.opened) != 1 {
		t.Fatalf("opened = %+v", chat.opened)
	}
	opened := chat.opened[0]
	if opened.WorktreePath != ws.WorkspacePath {
		t.Fatalf("seat cwd = %q, want %q", opened.WorktreePath, ws.WorkspacePath)
	}
	if !strings.Contains(opened.Instructions, "Base instructions.") ||
		!strings.Contains(opened.Instructions, "Release room") ||
		!strings.Contains(opened.Instructions, "shared workspace") ||
		!strings.Contains(opened.Instructions, "@Name") ||
		!strings.Contains(opened.Instructions, "Nova") {
		t.Fatalf("seat instructions = %q", opened.Instructions)
	}
	// The seat stays out of the Bot's Home chat listing but remains attached.
	chats, err := agent.bot.Chats(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(chats) != 0 {
		t.Fatalf("bot home chats include seat: %+v", chats)
	}
	all, err := agent.store.Sessions().ListAllByBot(ctx, bot.ID)
	if err != nil || len(all) != 1 || all[0].ID != seat.ID {
		t.Fatalf("all bot chats = %+v, %v", all, err)
	}
	// Ensure is idempotent while live.
	again := ensureGroupSeat(t, agent, "grp_release", bot.ID, "Release room — Nova", "Release room")
	if again.ID != seat.ID || len(chat.opened) != 1 {
		t.Fatalf("idempotent ensure = %+v opened=%d", again, len(chat.opened))
	}
	// Stopping the seat and ensuring with resume resumes the same session.
	if _, err := agent.handleRequest(ctx, protocol.MethodSessionStop, mustJSON(t, protocol.SessionIDParams{SessionID: seat.ID})); err != nil {
		t.Fatal(err)
	}
	resumed := ensureGroupSeat(t, agent, "grp_release", bot.ID, "Release room — Nova", "Release room")
	if resumed.ID != seat.ID || len(chat.opened) != 2 {
		t.Fatalf("resumed seat = %+v opened=%d", resumed, len(chat.opened))
	}
	// A remote member (no room workspace on this host) runs in its own workspace.
	remoteBot := createNamedBot(t, agent, "Patch")
	remote := ensureGroupSeat(t, agent, "grp_elsewhere", remoteBot.ID, "Release room — Patch", "Release room")
	if remote.GroupID != "grp_elsewhere" || remote.ID == "" {
		t.Fatalf("remote seat = %+v", remote)
	}
	lastOpen := chat.opened[len(chat.opened)-1]
	if lastOpen.WorktreePath != remoteBot.WorkspacePath {
		t.Fatalf("remote seat cwd = %q, want %q", lastOpen.WorktreePath, remoteBot.WorkspacePath)
	}
	if !strings.Contains(lastOpen.Instructions, "own Bot workspace") {
		t.Fatalf("remote instructions = %q", lastOpen.Instructions)
	}
	// Deleting a bot still stops and removes its seats.
	if err := agent.bot.Delete(ctx, remoteBot.ID); err != nil {
		t.Fatalf("delete bot: %v", err)
	}
	all, err = agent.store.Sessions().ListAllByBot(ctx, remoteBot.ID)
	if err != nil || len(all) != 0 {
		t.Fatalf("seats after bot delete = %+v, %v", all, err)
	}
}

func createNamedBot(t *testing.T, agent *Agent, name string) protocol.BotSnapshot {
	t.Helper()
	created, err := agent.handleRequest(context.Background(), protocol.MethodBotCreate, mustJSON(t, protocol.BotCreateParams{
		Name: name, Harness: "claude", PermissionMode: "ask",
	}))
	if err != nil {
		t.Fatal(err)
	}
	return created.(protocol.BotSnapshot)
}

func TestGroupFileHandlersAndTraversal(t *testing.T) {
	agent, _ := groupTestAgent(t)
	ctx := context.Background()
	ws := groupTestWorkspace(t, agent, "grp_files", "Files room", "group-files-room")
	writeBotFile(t, ws.WorkspacePath, "notes/tag-check.md", "# Tag check\n")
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
	if err := os.WriteFile(filepath.Join(ws.WorkspacePath, "plot.png"), png, 0o644); err != nil {
		t.Fatal(err)
	}
	listed, err := agent.handleRequest(ctx, protocol.MethodGroupFileList,
		mustJSON(t, protocol.GroupFileListParams{GroupID: "grp_files"}))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, entry := range listed.(protocol.FileListing).Entries {
		names = append(names, entry.Name)
	}
	if len(names) != 2 {
		t.Fatalf("entries = %+v", names)
	}
	read, err := agent.handleRequest(ctx, protocol.MethodGroupFileRead,
		mustJSON(t, protocol.GroupFileReadParams{GroupID: "grp_files", Path: "notes/tag-check.md"}))
	if err != nil {
		t.Fatal(err)
	}
	if content := read.(protocol.FileContent); content.Data != "# Tag check\n" {
		t.Fatalf("read content = %+v", content)
	}
	preview, err := agent.handleRequest(ctx, protocol.MethodGroupFilePreview,
		mustJSON(t, protocol.GroupFilePreviewParams{GroupID: "grp_files", Path: "plot.png"}))
	if err != nil {
		t.Fatal(err)
	}
	if decoded, err := base64.StdEncoding.DecodeString(preview.(protocol.FilePreviewResult).DataB64); err != nil || len(decoded) == 0 {
		t.Fatalf("preview = %v", err)
	}
	if err := os.WriteFile(filepath.Join(ws.WorkspacePath, "clip.mp4"), []byte("0123456789abcdef"), 0o644); err != nil {
		t.Fatal(err)
	}
	groupStatRaw, err := agent.handleRequest(ctx, protocol.MethodGroupFileStat,
		mustJSON(t, protocol.GroupFileStatParams{GroupID: "grp_files", Path: "clip.mp4"}))
	if err != nil {
		t.Fatal(err)
	}
	if groupStat := groupStatRaw.(protocol.FileStatResult); groupStat.Kind != "file" || groupStat.Size != 16 || groupStat.ETag == "" {
		t.Fatalf("group stat = %+v", groupStat)
	}
	groupRangeRaw, err := agent.handleRequest(ctx, protocol.MethodGroupFileRange,
		mustJSON(t, protocol.GroupFileRangeParams{GroupID: "grp_files", Path: "clip.mp4", Offset: 0, Length: 4}))
	if err != nil {
		t.Fatal(err)
	}
	groupRange := groupRangeRaw.(protocol.FileRangeResult)
	groupRangeData, err := base64.StdEncoding.DecodeString(groupRange.DataB64)
	if err != nil || string(groupRangeData) != "0123" || groupRange.Size != 16 || groupRange.EOF {
		t.Fatalf("group range = %+v (%v)", groupRange, err)
	}
	for _, bad := range []string{"../escape.md", "notes/../../escape.md", "/etc/passwd"} {
		if _, err := agent.handleRequest(ctx, protocol.MethodGroupFileRead,
			mustJSON(t, protocol.GroupFileReadParams{GroupID: "grp_files", Path: bad})); err == nil {
			t.Fatalf("path %q was accepted", bad)
		}
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupFileList,
		mustJSON(t, protocol.GroupFileListParams{GroupID: "grp_missing"})); rpcErrorCode(t, err) != protocol.ErrGroupNotFound {
		t.Fatalf("missing group error = %v", err)
	}
	// A file written outside the workspace is not visible through the room.
	if err := os.WriteFile(filepath.Join(filepath.Dir(ws.WorkspacePath), "outside.txt"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupFileRead,
		mustJSON(t, protocol.GroupFileReadParams{GroupID: "grp_files", Path: "../outside.txt"})); err == nil {
		t.Fatal("traversal read was accepted")
	}
}

func TestGroupTurnFilesSnapshotDiffAndBotWake(t *testing.T) {
	agent, _ := groupTestAgent(t)
	ctx := context.Background()
	bot := groupTestBot(t, agent)
	ws := groupTestWorkspace(t, agent, "grp_turns", "Turns room", "group-turns-room")
	seat := ensureGroupSeat(t, agent, "grp_turns", bot.ID, "Turns room — Nova", "Turns room")

	backend := newWorkerTestBackend()
	backend.snap = session.Snapshot{
		ID: seat.ID, BotID: bot.ID, GroupID: "grp_turns", Kind: session.KindChat,
		State: session.StateLive, Activity: activity.Summary{State: activity.StateIdle},
	}
	backend.promptTurn = "trn_group_1"
	previousBackend := agent.backend
	agent.backend = backend
	t.Cleanup(func() { agent.backend = previousBackend })

	result, err := agent.handleRequest(ctx, protocol.MethodBotWake, mustJSON(t, protocol.BotWakeParams{
		BotID: bot.ID, ChatID: seat.ID, Text: "Do the work", Origin: "group", OriginRef: "post_1",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if woken := result.(protocol.BotWakeResult); !woken.Delivered || woken.TurnID != "trn_group_1" {
		t.Fatalf("wake = %+v", woken)
	}
	if len(backend.originPrompts) != 1 || backend.originPrompts[0].origin != "group" ||
		backend.originPrompts[0].ref != "post_1" {
		t.Fatalf("origin prompts = %+v", backend.originPrompts)
	}
	// Files created/modified after wake are reported by turnFiles.
	writeBotFile(t, ws.WorkspacePath, "notes/tag-check.md", "# Tag check\n")
	writeBotFile(t, ws.WorkspacePath, "logs/build.log", "ok\n")
	writeBotFile(t, ws.WorkspacePath, "node_modules/ignored.js", "ignored\n")
	files, err := agent.handleRequest(ctx, protocol.MethodGroupMemberTurnFiles,
		mustJSON(t, protocol.GroupMemberTurnFilesParams{GroupID: "grp_turns", SessionID: seat.ID, TurnID: "trn_group_1"}))
	if err != nil {
		t.Fatal(err)
	}
	got := files.(protocol.GroupMemberTurnFilesResult).Files
	if len(got) != 2 {
		t.Fatalf("turn files = %+v", got)
	}
	changes := map[string]string{}
	for _, file := range got {
		changes[file.Path] = file.Change
	}
	if changes["notes/tag-check.md"] != "created" || changes["logs/build.log"] != "created" {
		t.Fatalf("turn file changes = %+v", got)
	}
	// Modifying an existing file reports modified, and a missing snapshot is empty.
	writeBotFile(t, ws.WorkspacePath, "notes/tag-check.md", "# Tag check v2\n")
	backend.promptTurn = "trn_group_2"
	if _, err := agent.handleRequest(ctx, protocol.MethodBotWake, mustJSON(t, protocol.BotWakeParams{
		BotID: bot.ID, ChatID: seat.ID, Text: "Second", Origin: "group", OriginRef: "post_2",
	})); err != nil {
		t.Fatal(err)
	}
	writeBotFile(t, ws.WorkspacePath, "notes/tag-check.md", "# Tag check version three\n")
	files, err = agent.handleRequest(ctx, protocol.MethodGroupMemberTurnFiles,
		mustJSON(t, protocol.GroupMemberTurnFilesParams{GroupID: "grp_turns", SessionID: seat.ID, TurnID: "trn_group_2"}))
	if err != nil {
		t.Fatal(err)
	}
	got = files.(protocol.GroupMemberTurnFilesResult).Files
	if len(got) != 1 || got[0].Path != "notes/tag-check.md" || got[0].Change != "modified" {
		t.Fatalf("modified files = %+v", got)
	}
	missing, err := agent.handleRequest(ctx, protocol.MethodGroupMemberTurnFiles,
		mustJSON(t, protocol.GroupMemberTurnFilesParams{GroupID: "grp_turns", SessionID: seat.ID, TurnID: "trn_missing"}))
	if err != nil {
		t.Fatal(err)
	}
	if len(missing.(protocol.GroupMemberTurnFilesResult).Files) != 0 {
		t.Fatalf("missing snapshot files = %+v", missing)
	}
}

func TestGroupMemberSeatKeepHistoryAndReAdd(t *testing.T) {
	agent, _ := groupTestAgent(t)
	ctx := context.Background()
	bot := groupTestBot(t, agent)
	groupTestWorkspace(t, agent, "grp_history", "History room", "group-history-room")
	first := ensureGroupSeat(t, agent, "grp_history", bot.ID, "History room — Nova", "History room")
	// Stopping the seat for a removed member keeps it as read-only history.
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupMemberClose, mustJSON(t, protocol.GroupMemberCloseParams{
		GroupID: "grp_history", BotID: bot.ID, KeepHistory: true,
	})); err != nil {
		t.Fatal(err)
	}
	seats, err := agent.store.Sessions().ListAllByBot(ctx, bot.ID)
	if err != nil || len(seats) != 1 || seats[0].ID != first.ID {
		t.Fatalf("seats after KeepHistory close = %+v, %v", seats, err)
	}
	if seats[0].State == hostdata.SessionStateLive {
		t.Fatalf("former seat stayed live: %+v", seats[0])
	}
	// Re-adding creates a fresh seat and leaves the former one in place.
	second := ensureGroupSeatResume(t, agent, "grp_history", bot.ID, "History room — Nova", "History room", false)
	if second.ID == "" || second.ID == first.ID || second.State != "live" {
		t.Fatalf("re-added seat = %+v (first %s)", second, first.ID)
	}
	seats, err = agent.store.Sessions().ListAllByBot(ctx, bot.ID)
	if err != nil || len(seats) != 2 {
		t.Fatalf("seats after re-add = %+v, %v", seats, err)
	}
	// Ensuring the same live membership is idempotent.
	again := ensureGroupSeatResume(t, agent, "grp_history", bot.ID, "History room — Nova", "History room", true)
	if again.ID != second.ID {
		t.Fatalf("live ensure changed seat: %+v", again)
	}
	// Deleting the group (KeepHistory false) removes every seat row.
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupMemberClose, mustJSON(t, protocol.GroupMemberCloseParams{
		GroupID: "grp_history", BotID: bot.ID,
	})); err != nil {
		t.Fatal(err)
	}
	seats, err = agent.store.Sessions().ListAllByBot(ctx, bot.ID)
	if err != nil || len(seats) != 0 {
		t.Fatalf("seats after delete close = %+v, %v", seats, err)
	}
}

func ensureGroupSeatResume(t *testing.T, agent *Agent, groupID, botID, title, roomName string, resume bool) protocol.SessionSnapshot {
	t.Helper()
	got, err := agent.handleRequest(context.Background(), protocol.MethodGroupMemberSession,
		mustJSON(t, protocol.GroupMemberSessionParams{
			GroupID: groupID, BotID: botID, Title: title, RoomName: roomName, Resume: &resume,
		}))
	if err != nil {
		t.Fatal(err)
	}
	return got.(protocol.SessionSnapshot)
}
