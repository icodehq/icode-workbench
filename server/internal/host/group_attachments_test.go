package host

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"

	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func isASCIIAttachmentName(name string) bool {
	if name == "" {
		return false
	}
	for index := 0; index < len(name); index++ {
		ch := name[index]
		if ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' ||
			ch == '.' || ch == '-' || ch == '_' {
			continue
		}
		return false
	}
	return true
}

// symlinkOrSkip creates a symlink for traversal assertions. Windows needs
// SeCreateSymbolicLinkPrivilege (or Developer Mode) which unprivileged local
// runs may not have; the test still covers the non-symlink cases there.
func symlinkOrSkip(t *testing.T, target, link string) bool {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		if runtime.GOOS == "windows" {
			t.Logf("skipping symlink assertion on Windows: %v", err)
			return false
		}
		t.Fatalf("symlink: %v", err)
	}
	return true
}

var hostTestGroupPNG = []byte{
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

func TestGroupAttachmentUploadValidationAndNameSafety(t *testing.T) {
	agent, _ := groupTestAgent(t)
	ctx := context.Background()
	ws := groupTestWorkspace(t, agent, "grp_attach", "Attach room", "group-attach-room")

	result, err := agent.handleRequest(ctx, protocol.MethodGroupAttachmentUpload,
		mustJSON(t, protocol.GroupAttachmentUploadParams{
			GroupID: "grp_attach", Name: "screen shot (1).PNG",
			Mime: " Image/PNG; charset=utf-8 ", DataB64: protocol.EncodeBase64(hostTestGroupPNG),
		}))
	if err != nil {
		t.Fatal(err)
	}
	upload := result.(protocol.GroupAttachmentUploadResult)
	if !regexp.MustCompile(`^gatt_[0-9a-f]{24}$`).MatchString(upload.AttachmentID) {
		t.Fatalf("attachment id = %q", upload.AttachmentID)
	}
	if upload.Name != "screen_shot__1_.PNG" || upload.Mime != "image/png" ||
		upload.Size != int64(len(hostTestGroupPNG)) ||
		upload.Path != ".icode/attachments/"+upload.AttachmentID+"-screen_shot__1_.PNG" {
		t.Fatalf("upload = %+v", upload)
	}
	fullPath := filepath.Join(ws.WorkspacePath, filepath.FromSlash(upload.Path))
	data, err := os.ReadFile(fullPath)
	if err != nil || string(data) != string(hostTestGroupPNG) {
		t.Fatalf("stored file = %d bytes, %v", len(data), err)
	}
	if runtime.GOOS != "windows" {
		// Windows does not implement POSIX permission bits; the 0600/0700
		// intent is enforced by the OS ACL on the profile directory instead.
		info, err := os.Stat(fullPath)
		if err != nil || info.Mode().Perm()&0o077 != 0 {
			t.Fatalf("file mode = %v, %v", info, err)
		}
		dirInfo, err := os.Stat(filepath.Dir(fullPath))
		if err != nil || dirInfo.Mode().Perm()&0o077 != 0 {
			t.Fatalf("dir mode = %v, %v", dirInfo, err)
		}
	}
	// The existing room preview RPC reads the hidden attachment folder.
	preview, err := agent.handleRequest(ctx, protocol.MethodGroupFilePreview,
		mustJSON(t, protocol.GroupFilePreviewParams{GroupID: "grp_attach", Path: upload.Path}))
	if err != nil {
		t.Fatalf("preview uploaded attachment: %v", err)
	}
	previewData, err := protocol.DecodeBase64(preview.(protocol.FilePreviewResult).DataB64, int(protocol.MaxChatAttachmentBytes))
	if err != nil || string(previewData) != string(hostTestGroupPNG) {
		t.Fatalf("preview data = %d bytes, %v", len(previewData), err)
	}

	// Empty names fall back to image plus an extension matching the kind.
	result, err = agent.handleRequest(ctx, protocol.MethodGroupAttachmentUpload,
		mustJSON(t, protocol.GroupAttachmentUploadParams{
			GroupID: "grp_attach", Name: "", Mime: "image/png",
			DataB64: protocol.EncodeBase64(hostTestGroupPNG),
		}))
	if err != nil {
		t.Fatal(err)
	}
	fallback := result.(protocol.GroupAttachmentUploadResult)
	if fallback.Name != "image.png" || !strings.HasSuffix(fallback.Path, "-image.png") {
		t.Fatalf("fallback upload = %+v", fallback)
	}

	// Long ASCII, multibyte and control-character names stay ASCII, <=96 bytes
	// including the extension, and keep a raster extension.
	for index, name := range []string{
		strings.Repeat("a", 140) + ".png",
		strings.Repeat("测", 30) + "a" + "测",
		strings.Repeat("😀", 120) + ".png",
		"bad\x00name\n\t.png",
	} {
		result, err = agent.handleRequest(ctx, protocol.MethodGroupAttachmentUpload,
			mustJSON(t, protocol.GroupAttachmentUploadParams{
				GroupID: "grp_attach", Name: name, Mime: "image/png",
				DataB64: protocol.EncodeBase64(hostTestGroupPNG),
			}))
		if err != nil {
			t.Fatalf("name #%d upload: %v", index, err)
		}
		uploaded := result.(protocol.GroupAttachmentUploadResult)
		if len(uploaded.Name) > maxGroupAttachmentNameBytes || !strings.HasSuffix(uploaded.Name, ".png") ||
			!isASCIIAttachmentName(uploaded.Name) ||
			uploaded.Path != ".icode/attachments/"+uploaded.AttachmentID+"-"+uploaded.Name {
			t.Fatalf("name #%d sanitized = %q (%d bytes), path %q", index, uploaded.Name, len(uploaded.Name), uploaded.Path)
		}
		if _, err := os.Stat(filepath.Join(ws.WorkspacePath, filepath.FromSlash(uploaded.Path))); err != nil {
			t.Fatalf("name #%d was not written: %v", index, err)
		}
	}
	if got := safeGroupAttachmentName(strings.Repeat("测", 30)+"a"+"测", imagex.PNG); len(got) > 96 || !isASCIIAttachmentName(got) || !strings.HasSuffix(got, ".png") {
		t.Fatalf("multibyte name = %q (%d bytes)", got, len(got))
	}

	// Traversal-shaped names stay inside the attachments folder.
	outsideDir := t.TempDir()
	outsideFile := filepath.Join(outsideDir, "abs.png")
	for index, name := range []string{
		"../../outside.png", "/etc/evil.png", outsideFile, `..\..\evil.png`, "dir/sub/photo.png",
	} {
		result, err = agent.handleRequest(ctx, protocol.MethodGroupAttachmentUpload,
			mustJSON(t, protocol.GroupAttachmentUploadParams{
				GroupID: "grp_attach", Name: name, Mime: "image/png",
				DataB64: protocol.EncodeBase64(hostTestGroupPNG),
			}))
		if err != nil {
			t.Fatalf("name %q (#%d): %v", name, index, err)
		}
		safe := result.(protocol.GroupAttachmentUploadResult)
		if strings.ContainsAny(safe.Name, `/\`) ||
			safe.Path != ".icode/attachments/"+safe.AttachmentID+"-"+safe.Name {
			t.Fatalf("unsafe name %q -> %+v", name, safe)
		}
		location := filepath.Join(ws.WorkspacePath, filepath.FromSlash(safe.Path))
		if _, err := os.Stat(location); err != nil {
			t.Fatalf("name %q was not written inside the workspace: %v", name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(ws.WorkspacePath), "outside.png")); !os.IsNotExist(err) {
		t.Fatalf("traversal name wrote outside the workspace: %v", err)
	}
	if _, err := os.Stat(outsideFile); !os.IsNotExist(err) {
		t.Fatalf("absolute name wrote outside the workspace: %v", err)
	}

	// Validation errors before any file is written.
	before, err := os.ReadDir(filepath.Join(ws.WorkspacePath, ".icode", "attachments"))
	if err != nil {
		t.Fatal(err)
	}
	badCases := []struct {
		name   string
		params protocol.GroupAttachmentUploadParams
		code   string
	}{
		{"missing group", protocol.GroupAttachmentUploadParams{GroupID: "grp_missing", Name: "a.png", Mime: "image/png", DataB64: protocol.EncodeBase64(hostTestGroupPNG)}, protocol.ErrGroupNotFound},
		{"empty data", protocol.GroupAttachmentUploadParams{GroupID: "grp_attach", Name: "a.png", Mime: "image/png"}, protocol.ErrChatAttachmentInvalid},
		{"oversized", protocol.GroupAttachmentUploadParams{GroupID: "grp_attach", Name: "a.png", Mime: "image/png", DataB64: protocol.EncodeBase64(make([]byte, protocol.MaxChatAttachmentBytes+1))}, protocol.ErrChatAttachmentInvalid},
		{"unsupported mime", protocol.GroupAttachmentUploadParams{GroupID: "grp_attach", Name: "a.txt", Mime: "text/plain", DataB64: protocol.EncodeBase64([]byte("hello"))}, protocol.ErrChatAttachmentInvalid},
		{"mismatched bytes", protocol.GroupAttachmentUploadParams{GroupID: "grp_attach", Name: "a.png", Mime: "image/png", DataB64: protocol.EncodeBase64([]byte("not a png"))}, protocol.ErrChatAttachmentInvalid},
		{"invalid base64", protocol.GroupAttachmentUploadParams{GroupID: "grp_attach", Name: "a.png", Mime: "image/png", DataB64: "???"}, protocol.ErrChatAttachmentInvalid},
	}
	for _, testCase := range badCases {
		_, err := agent.handleRequest(ctx, protocol.MethodGroupAttachmentUpload, mustJSON(t, testCase.params))
		if err == nil || rpcErrorCode(t, err) != testCase.code {
			t.Fatalf("%s: err = %v, want code %s", testCase.name, err, testCase.code)
		}
	}
	after, err := os.ReadDir(filepath.Join(ws.WorkspacePath, ".icode", "attachments"))
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != len(before) {
		t.Fatalf("rejected uploads left files: %d -> %d", len(before), len(after))
	}

	// A symlinked .icode folder is refused and nothing is written outside.
	symWS := groupTestWorkspace(t, agent, "grp_sym", "Symlink room", "group-symlink-room")
	linkTarget := t.TempDir()
	if symlinkOrSkip(t, linkTarget, filepath.Join(symWS.WorkspacePath, ".icode")) {
		_, err = agent.handleRequest(ctx, protocol.MethodGroupAttachmentUpload,
			mustJSON(t, protocol.GroupAttachmentUploadParams{
				GroupID: "grp_sym", Name: "shot.png", Mime: "image/png",
				DataB64: protocol.EncodeBase64(hostTestGroupPNG),
			}))
		if err == nil || rpcErrorCode(t, err) != protocol.ErrInvalidRequest {
			t.Fatalf("symlinked .icode upload error = %v", err)
		}
		if entries, err := os.ReadDir(linkTarget); err != nil || len(entries) != 0 {
			t.Fatalf("symlinked .icode target entries = %v, %v", entries, err)
		}
	}

	// A missing workspace folder is reported as a missing room workspace.
	goneWS := groupTestWorkspace(t, agent, "grp_gone", "Gone room", "group-gone-room")
	if err := os.RemoveAll(goneWS.WorkspacePath); err != nil {
		t.Fatal(err)
	}
	_, err = agent.handleRequest(ctx, protocol.MethodGroupAttachmentUpload,
		mustJSON(t, protocol.GroupAttachmentUploadParams{
			GroupID: "grp_gone", Name: "shot.png", Mime: "image/png",
			DataB64: protocol.EncodeBase64(hostTestGroupPNG),
		}))
	if err == nil || rpcErrorCode(t, err) != protocol.ErrGroupNotFound {
		t.Fatalf("missing workspace upload error = %v", err)
	}
}

func TestGroupRemoteMemberStageFileWritesToSeatWorkspace(t *testing.T) {
	agent, _ := groupTestAgent(t)
	ctx := context.Background()
	bot := groupTestBot(t, agent)
	// A remote member seat has no room workspace on this host and runs in the Bot workspace.
	seat := ensureGroupSeat(t, agent, "grp_remote_only", bot.ID, "Remote room — Nova", "Remote room")
	result, err := agent.handleRequest(ctx, protocol.MethodSessionStageFile,
		mustJSON(t, protocol.SessionStageFileParams{
			SessionID: seat.ID, Name: "shot.png", Data: protocol.EncodeBase64(hostTestGroupPNG),
		}))
	if err != nil {
		t.Fatal(err)
	}
	staged := result.(protocol.SessionStageFileResult)
	if staged.Path != ".icode/drops/shot.png" || staged.Name != "shot.png" ||
		staged.Size != int64(len(hostTestGroupPNG)) {
		t.Fatalf("staged = %+v", staged)
	}
	fullPath := filepath.Join(bot.WorkspacePath, ".icode", "drops", "shot.png")
	data, err := os.ReadFile(fullPath)
	if err != nil || string(data) != string(hostTestGroupPNG) {
		t.Fatalf("staged file = %d bytes, %v", len(data), err)
	}
}

func TestGroupAttachmentDeleteSafetyAndIdempotency(t *testing.T) {
	agent, _ := groupTestAgent(t)
	ctx := context.Background()
	ws := groupTestWorkspace(t, agent, "grp_del", "Delete room", "group-delete-room")

	result, err := agent.handleRequest(ctx, protocol.MethodGroupAttachmentUpload,
		mustJSON(t, protocol.GroupAttachmentUploadParams{
			GroupID: "grp_del", Name: "shot.png", Mime: "image/png",
			DataB64: protocol.EncodeBase64(hostTestGroupPNG),
		}))
	if err != nil {
		t.Fatal(err)
	}
	upload := result.(protocol.GroupAttachmentUploadResult)
	fullPath := filepath.Join(ws.WorkspacePath, filepath.FromSlash(upload.Path))

	// Invalid paths are refused without touching anything.
	sentinel := filepath.Join(filepath.Dir(ws.WorkspacePath), "sentinel.png")
	if err := os.WriteFile(sentinel, hostTestGroupPNG, 0o600); err != nil {
		t.Fatal(err)
	}
	otherID := "gatt_abcdefabcdefabcdefabcdef"
	badPaths := []string{
		"../sentinel.png",
		sentinel,
		".icode/attachments/../sentinel.png",
		".icode/attachments/" + upload.AttachmentID + "-../sentinel.png",
		".icode/attachments/" + upload.AttachmentID + "-shot.txt",
		".icode/attachments/" + upload.AttachmentID + "-",
		".icode/attachments/" + upload.AttachmentID + "-" + strings.Repeat("a", 97) + ".png",
		".icode/attachments/" + upload.AttachmentID + "-测.png",
		".icode/attachments/" + upload.AttachmentID + "-shot name.png",
		".icode/attachments/" + upload.AttachmentID + "-sub/shot.png",
		".icode/attachments/" + otherID + "-shot.png",
		"notes/shot.png",
	}
	for _, badPath := range badPaths {
		_, err := agent.handleRequest(ctx, protocol.MethodGroupAttachmentDelete,
			mustJSON(t, protocol.GroupAttachmentDeleteParams{
				GroupID: "grp_del", AttachmentID: upload.AttachmentID, Path: badPath,
			}))
		if err == nil || rpcErrorCode(t, err) != protocol.ErrInvalidRequest {
			t.Fatalf("delete path %q error = %v", badPath, err)
		}
	}
	if _, err := os.Stat(sentinel); err != nil {
		t.Fatalf("sentinel file was removed: %v", err)
	}
	if _, err := os.Stat(fullPath); err != nil {
		t.Fatalf("valid attachment removed by bad delete: %v", err)
	}

	// A foreign room cannot delete this room's file.
	otherWS := groupTestWorkspace(t, agent, "grp_foreign", "Foreign room", "group-foreign-room")
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupAttachmentDelete,
		mustJSON(t, protocol.GroupAttachmentDeleteParams{
			GroupID: "grp_foreign", AttachmentID: upload.AttachmentID, Path: upload.Path,
		})); err != nil {
		t.Fatalf("foreign group delete: %v", err)
	}
	if _, err := os.Stat(fullPath); err != nil {
		t.Fatalf("foreign group delete removed the file: %v", err)
	}
	_ = otherWS

	// A symlinked file inside the attachments folder is refused.
	symWS := groupTestWorkspace(t, agent, "grp_del_sym", "Delete symlink room", "group-delete-symlink-room")
	symDir := filepath.Join(symWS.WorkspacePath, ".icode", "attachments")
	if err := os.MkdirAll(symDir, 0o700); err != nil {
		t.Fatal(err)
	}
	victim := filepath.Join(t.TempDir(), "victim.png")
	if err := os.WriteFile(victim, hostTestGroupPNG, 0o600); err != nil {
		t.Fatal(err)
	}
	symID := "gatt_111111111111111111111111"
	symLink := filepath.Join(symDir, symID+"-shot.png")
	if symlinkOrSkip(t, victim, symLink) {
		_, err = agent.handleRequest(ctx, protocol.MethodGroupAttachmentDelete,
			mustJSON(t, protocol.GroupAttachmentDeleteParams{
				GroupID: "grp_del_sym", AttachmentID: symID, Path: ".icode/attachments/" + symID + "-shot.png",
			}))
		if err == nil || rpcErrorCode(t, err) != protocol.ErrInvalidRequest {
			t.Fatalf("symlinked attachment delete error = %v", err)
		}
		if _, err := os.Stat(victim); err != nil {
			t.Fatalf("symlink target was removed: %v", err)
		}
	}

	// A symlinked .icode folder is refused as well.
	symWS2 := groupTestWorkspace(t, agent, "grp_del_sym2", "Delete symlink room 2", "group-delete-symlink-room-2")
	outside := t.TempDir()
	outsideAttachments := filepath.Join(outside, "attachments")
	if err := os.MkdirAll(outsideAttachments, 0o700); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(outsideAttachments, symID+"-shot.png")
	if err := os.WriteFile(outsideFile, hostTestGroupPNG, 0o600); err != nil {
		t.Fatal(err)
	}
	if symlinkOrSkip(t, outside, filepath.Join(symWS2.WorkspacePath, ".icode")) {
		_, err = agent.handleRequest(ctx, protocol.MethodGroupAttachmentDelete,
			mustJSON(t, protocol.GroupAttachmentDeleteParams{
				GroupID: "grp_del_sym2", AttachmentID: symID, Path: ".icode/attachments/" + symID + "-shot.png",
			}))
		if err == nil || rpcErrorCode(t, err) != protocol.ErrInvalidRequest {
			t.Fatalf("symlinked .icode delete error = %v", err)
		}
		if _, err := os.Stat(outsideFile); err != nil {
			t.Fatalf("symlinked .icode target was removed: %v", err)
		}
	}

	// Deleting an existing staged file works and is idempotent.
	if _, err := agent.handleRequest(ctx, protocol.MethodGroupAttachmentDelete,
		mustJSON(t, protocol.GroupAttachmentDeleteParams{
			GroupID: "grp_del", AttachmentID: upload.AttachmentID, Path: upload.Path,
		})); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(fullPath); !os.IsNotExist(err) {
		t.Fatalf("attachment file still exists: %v", err)
	}
	again, err := agent.handleRequest(ctx, protocol.MethodGroupAttachmentDelete,
		mustJSON(t, protocol.GroupAttachmentDeleteParams{
			GroupID: "grp_del", AttachmentID: upload.AttachmentID, Path: upload.Path,
		}))
	if err != nil {
		t.Fatalf("repeat delete: %v", err)
	}
	if result, ok := again.(protocol.GroupAttachmentDeleteResult); !ok || !result.OK {
		t.Fatalf("repeat delete result = %#v", again)
	}
}
