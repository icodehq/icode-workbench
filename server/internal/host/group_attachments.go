package host

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/bot"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	groupAttachmentDirRelative   = ".icode/attachments"
	maxGroupAttachmentNameBytes  = 96
	fallbackGroupAttachmentName  = "image"
	groupAttachmentIDPrefix      = "gatt_"
	groupAttachmentIDRandomBytes = 12
)

var groupAttachmentIDPattern = regexp.MustCompile(`^gatt_[0-9a-f]+$`)

func (a *Agent) groupAttachmentWorkspace(ctx context.Context, groupID string) (string, error) {
	service, err := a.groupBotService()
	if err != nil {
		return "", err
	}
	rec, err := service.GroupWorkspace(ctx, groupID)
	if err != nil {
		if errors.Is(err, hostdata.ErrNotFound) || errors.Is(err, bot.ErrNotFound) {
			return "", protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		return "", hostRPCError(err)
	}
	return rec.WorkspacePath, nil
}

func newGroupAttachmentID() (string, error) {
	var raw [groupAttachmentIDRandomBytes]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	id := groupAttachmentIDPrefix + hex.EncodeToString(raw[:])
	if !groupAttachmentIDPattern.MatchString(id) {
		return "", errors.New("host: generated an invalid group attachment id")
	}
	return id, nil
}

func (a *Agent) handleGroupAttachmentUpload(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupAttachmentUploadParams
	if err := protocol.Decode(params, &request); err != nil {
		return nil, protocol.InvalidParamsError("invalid group attachment upload request")
	}
	groupID := strings.TrimSpace(request.GroupID)
	if groupID == "" {
		return nil, protocol.InvalidParamsError("invalid group attachment upload request")
	}
	data, err := protocol.DecodeBase64(request.DataB64, protocol.MaxChatAttachmentBytes)
	if err != nil {
		return nil, protocol.Errorf(protocol.ErrChatAttachmentInvalid, "attachment data is invalid or too large")
	}
	if len(data) == 0 {
		return nil, protocol.Errorf(protocol.ErrChatAttachmentInvalid, "attachment is empty")
	}
	if len(data) > protocol.MaxChatAttachmentBytes {
		return nil, protocol.Errorf(protocol.ErrChatAttachmentInvalid,
			fmt.Sprintf("attachment exceeds %d bytes", protocol.MaxChatAttachmentBytes))
	}
	mime := imagex.NormalizeMIME(request.Mime)
	kind, ok := imagex.KindForMIME(mime)
	if !ok {
		return nil, protocol.Errorf(protocol.ErrChatAttachmentInvalid, "unsupported media type")
	}
	if !imagex.Validate(kind, data) {
		return nil, protocol.Errorf(protocol.ErrChatAttachmentInvalid, "image data does not match its media type")
	}
	workspacePath, err := a.groupAttachmentWorkspace(ctx, groupID)
	if err != nil {
		return nil, err
	}
	dir, root, err := openGroupAttachmentDir(workspacePath)
	if err != nil {
		return nil, err
	}
	attachmentID, err := newGroupAttachmentID()
	if err != nil {
		return nil, hostRPCError(err)
	}
	safeName := safeGroupAttachmentName(request.Name, kind)
	fullPath := filepath.Join(dir, attachmentID+"-"+safeName)
	if !pathWithinRoot(root, fullPath) {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "attachment path escapes the room workspace")
	}
	file, err := os.OpenFile(fullPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, hostRPCError(err)
	}
	if _, err := file.Write(data); err != nil {
		_ = file.Close()
		_ = os.Remove(fullPath)
		return nil, hostRPCError(err)
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(fullPath)
		return nil, hostRPCError(err)
	}
	return protocol.GroupAttachmentUploadResult{
		AttachmentID: attachmentID,
		Name:         safeName,
		Mime:         mime,
		Size:         int64(len(data)),
		Path:         path.Join(groupAttachmentDirRelative, attachmentID+"-"+safeName),
	}, nil
}

func (a *Agent) handleGroupAttachmentDelete(ctx context.Context, params []byte) (any, error) {
	var request protocol.GroupAttachmentDeleteParams
	if err := protocol.Decode(params, &request); err != nil {
		return nil, protocol.InvalidParamsError("invalid group attachment delete request")
	}
	groupID := strings.TrimSpace(request.GroupID)
	attachmentID := strings.TrimSpace(request.AttachmentID)
	filePath := strings.TrimSpace(request.Path)
	if groupID == "" || attachmentID == "" || filePath == "" {
		return nil, protocol.InvalidParamsError("invalid group attachment delete request")
	}
	suffix, ok := validGroupAttachmentPath(attachmentID, filePath)
	if !ok {
		return nil, protocol.Errorf(protocol.ErrInvalidRequest, "invalid group attachment path")
	}
	workspacePath, err := a.groupAttachmentWorkspace(ctx, groupID)
	if err != nil {
		return nil, err
	}
	if _, err := removeGroupAttachmentFile(workspacePath, attachmentID, suffix); err != nil {
		return nil, err
	}
	return protocol.GroupAttachmentDeleteResult{OK: true}, nil
}

// openGroupAttachmentDir resolves the room's attachment folder and creates it
// with 0700 when missing. Symlinks for `.icode` or its `attachments` child are
// refused so a workspace can never redirect writes outside itself.
func openGroupAttachmentDir(workspacePath string) (string, string, error) {
	root, err := resolveGroupWorkspaceRoot(workspacePath)
	if err != nil {
		return "", "", err
	}
	dir := root
	for _, part := range []string{".icode", "attachments"} {
		next := filepath.Join(dir, part)
		info, err := os.Lstat(next)
		switch {
		case errors.Is(err, os.ErrNotExist):
			if err := os.Mkdir(next, 0o700); err != nil {
				return "", "", hostRPCError(err)
			}
		case err != nil:
			return "", "", hostRPCError(err)
		case info.Mode()&os.ModeSymlink != 0:
			return "", "", protocol.Errorf(protocol.ErrInvalidRequest, "attachments folder must not be a symlink")
		case !info.IsDir():
			return "", "", protocol.Errorf(protocol.ErrInvalidRequest, "attachments path is not a directory")
		}
		dir = next
	}
	resolvedDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", "", hostRPCError(err)
	}
	relative, err := filepath.Rel(root, resolvedDir)
	if err != nil || relative == "." || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return "", "", protocol.Errorf(protocol.ErrInvalidRequest, "attachments folder escapes the room workspace")
	}
	return dir, root, nil
}

func removeGroupAttachmentFile(workspacePath, attachmentID, suffix string) (bool, error) {
	workspacePath = filepath.Clean(workspacePath)
	if _, err := os.Lstat(workspacePath); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, hostRPCError(err)
	}
	root, err := resolveGroupWorkspaceRoot(workspacePath)
	if err != nil {
		return false, err
	}
	dir := root
	for _, part := range []string{".icode", "attachments"} {
		next := filepath.Join(dir, part)
		info, err := os.Lstat(next)
		switch {
		case errors.Is(err, os.ErrNotExist):
			return false, nil
		case err != nil:
			return false, hostRPCError(err)
		case info.Mode()&os.ModeSymlink != 0:
			return false, protocol.Errorf(protocol.ErrInvalidRequest, "attachments folder must not be a symlink")
		case !info.IsDir():
			return false, protocol.Errorf(protocol.ErrInvalidRequest, "attachments path is not a directory")
		}
		dir = next
	}
	resolvedDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return false, hostRPCError(err)
	}
	relative, err := filepath.Rel(root, resolvedDir)
	if err != nil || relative == "." || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return false, protocol.Errorf(protocol.ErrInvalidRequest, "attachments folder escapes the room workspace")
	}
	target := filepath.Join(resolvedDir, attachmentID+"-"+suffix)
	if !pathWithinRoot(root, target) {
		return false, protocol.Errorf(protocol.ErrInvalidRequest, "attachment path escapes the room workspace")
	}
	info, err := os.Lstat(target)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, hostRPCError(err)
	}
	if info.Mode()&os.ModeSymlink != 0 || info.IsDir() {
		return false, protocol.Errorf(protocol.ErrInvalidRequest, "attachment path is not a regular file")
	}
	if err := os.Remove(target); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, hostRPCError(err)
	}
	return true, nil
}

func resolveGroupWorkspaceRoot(workspacePath string) (string, error) {
	workspacePath = filepath.Clean(workspacePath)
	if _, err := os.Lstat(workspacePath); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		return "", hostRPCError(err)
	}
	root, err := filepath.EvalSymlinks(workspacePath)
	if err != nil {
		return "", hostRPCError(err)
	}
	info, err := os.Stat(root)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
		}
		return "", hostRPCError(err)
	}
	if !info.IsDir() {
		return "", protocol.Errorf(protocol.ErrGroupNotFound, "group workspace not found")
	}
	return root, nil
}

func pathWithinRoot(root, target string) bool {
	relative, err := filepath.Rel(root, target)
	if err != nil || relative == "." || relative == ".." {
		return false
	}
	return !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

// validGroupAttachmentName accepts one sanitized attachment filename: an
// ASCII allowlist of at most 96 bytes with a raster image extension.
func validGroupAttachmentName(name string) bool {
	if name == "" || name == "." || name == ".." || len(name) > maxGroupAttachmentNameBytes {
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
	return imagex.IsRaster(imagex.KindForPath(name))
}

// validGroupAttachmentPath accepts only `.icode/attachments/<id>-<safeName>`
// for the same attachment ID.
func validGroupAttachmentPath(attachmentID, filePath string) (string, bool) {
	if !groupAttachmentIDPattern.MatchString(attachmentID) {
		return "", false
	}
	prefix := groupAttachmentDirRelative + "/" + attachmentID + "-"
	if !strings.HasPrefix(filePath, prefix) {
		return "", false
	}
	suffix := strings.TrimPrefix(filePath, prefix)
	if !validGroupAttachmentName(suffix) {
		return "", false
	}
	return suffix, true
}

// safeGroupAttachmentName keeps the user's base name with only ASCII
// filename-safe characters, bounded to 96 bytes including the extension, and
// guarantees an extension matching the stored image kind so previews and bot
// file tools recognize the file.
func safeGroupAttachmentName(name string, kind imagex.Kind) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "." || base == ".." || base == "" || base == string(filepath.Separator) {
		base = fallbackGroupAttachmentName
	}
	sanitized := sanitizeGroupAttachmentASCII(base)
	if sanitized == "" || sanitized == "." || sanitized == ".." {
		sanitized = fallbackGroupAttachmentName
	}
	ext := imagex.ExtensionForKind(kind)
	if ext == "" {
		return sanitized
	}
	suffix := ""
	if imagex.KindForPath(sanitized) == kind {
		if dot := strings.LastIndexByte(sanitized, '.'); dot > 0 {
			suffix = sanitized[dot:]
			sanitized = sanitized[:dot]
		}
	}
	if suffix == "" {
		suffix = ext
	}
	maxStem := maxGroupAttachmentNameBytes - len(suffix)
	if len(sanitized) > maxStem {
		sanitized = sanitized[:maxStem]
	}
	if sanitized == "" || sanitized == "." || sanitized == ".." {
		sanitized = fallbackGroupAttachmentName
		if len(sanitized) > maxStem {
			sanitized = sanitized[:maxStem]
		}
	}
	return sanitized + suffix
}

func sanitizeGroupAttachmentASCII(value string) string {
	var builder strings.Builder
	for _, r := range value {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' ||
			r == '.' || r == '-' || r == '_' {
			builder.WriteByte(byte(r))
		} else {
			builder.WriteByte('_')
		}
		if builder.Len() >= maxGroupAttachmentNameBytes {
			break
		}
	}
	return builder.String()
}
