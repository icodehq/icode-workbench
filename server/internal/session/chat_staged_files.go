package session

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"unicode"

	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const dropStagingRelativeDir = ".icode/drops"

// StagedFile is a client file copied into the worktree for an @ reference.
type StagedFile struct {
	Path string
	Name string
	Size int64
}

// StageChatFile copies one client file into the worktree's ignored drop folder.
// The chat keeps working through the same session; the caller inserts @Path.
func (s *Service) StageChatFile(ctx context.Context, sessionID, name string, data []byte) (StagedFile, error) {
	if len(data) == 0 {
		return StagedFile{}, fmt.Errorf("%w: file is empty", ErrChatAttachmentInvalid)
	}
	if len(data) > protocol.MaxChatStagedFileBytes {
		return StagedFile{}, fmt.Errorf("%w: file exceeds %d bytes", ErrChatAttachmentInvalid, protocol.MaxChatStagedFileBytes)
	}
	rec, err := s.liveChat(ctx, sessionID)
	if err != nil {
		return StagedFile{}, err
	}
	target, err := s.resolveTarget(ctx, rec)
	if err != nil {
		return StagedFile{}, err
	}
	safeName := safeStagedFileName(name)
	dir := filepath.Join(target.Path, filepath.FromSlash(dropStagingRelativeDir))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return StagedFile{}, err
	}
	// A repository can ship a symlinked .icode folder; never write outside the checkout.
	root, err := filepath.EvalSymlinks(target.Path)
	if err != nil {
		return StagedFile{}, err
	}
	resolvedDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return StagedFile{}, err
	}
	relative, err := filepath.Rel(root, resolvedDir)
	if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return StagedFile{}, fmt.Errorf("%w: drop folder escapes the worktree", ErrChatAttachmentInvalid)
	}
	// Why: `*` also ignores this .gitignore, so the drop folder never dirties
	// git status. Bot workspaces have no repo, so skip the git-specific file.
	if rec.WorktreeID != "" {
		gitignore := filepath.Join(dir, ".gitignore")
		if file, err := os.OpenFile(gitignore, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600); err == nil {
			_, writeErr := file.WriteString("*\n")
			closeErr := file.Close()
			if writeErr != nil {
				return StagedFile{}, writeErr
			}
			if closeErr != nil {
				return StagedFile{}, closeErr
			}
		} else if !errors.Is(err, os.ErrExist) {
			return StagedFile{}, err
		}
	}
	fileName := safeName
	for attempt := 0; ; attempt++ {
		full := filepath.Join(dir, fileName)
		file, err := os.OpenFile(full, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err == nil {
			if _, writeErr := file.Write(data); writeErr != nil {
				_ = file.Close()
				_ = os.Remove(full)
				return StagedFile{}, writeErr
			}
			if closeErr := file.Close(); closeErr != nil {
				_ = os.Remove(full)
				return StagedFile{}, closeErr
			}
			return StagedFile{
				Path: path.Join(dropStagingRelativeDir, fileName),
				Name: fileName,
				Size: int64(len(data)),
			}, nil
		}
		if !errors.Is(err, os.ErrExist) || attempt >= 4 {
			return StagedFile{}, err
		}
		extension := filepath.Ext(safeName)
		stem := strings.TrimSuffix(safeName, extension)
		fileName = fmt.Sprintf("%s-%s%s", stem, s.opts.NewID("drop_"), extension)
	}
}

// safeStagedFileName keeps the user's filename and spelling, replacing only path
// separators and control characters that would escape or corrupt the drop folder.
func safeStagedFileName(name string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "." || base == ".." || base == "" || base == string(filepath.Separator) {
		base = "file"
	}
	var builder strings.Builder
	for _, r := range base {
		switch {
		case unicode.IsControl(r), r == '/', r == '\\':
			builder.WriteByte('_')
		case runtime.GOOS == "windows" && strings.ContainsRune(`<>:"|?*`, r):
			builder.WriteByte('_')
		default:
			builder.WriteRune(r)
		}
		if builder.Len() >= maxChatAttachmentNameBytes {
			break
		}
	}
	out := builder.String()
	if out == "" || out == "." || out == ".." {
		return "file"
	}
	return out
}
