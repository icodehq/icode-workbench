package workspace

import (
	"context"
	"fmt"
	"path/filepath"
	"sort"
	"strings"

	"github.com/icodehq/icode-workbench/server/internal/fsx"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
	"github.com/icodehq/icode-workbench/server/internal/imagex"
)

const maxFileTextBytes = 2 << 20

// maxFileRangeBytes bounds one range read; it stays under the host control
// frame budget after base64 encoding.
const maxFileRangeBytes = 4 << 20

// maxFileMutations bounds one move/copy/remove request.
const maxFileMutations = 2000

// FileOpResult is one per-path batch outcome. Err is nil on success and
// Skipped marks a source and destination that are the same path.
type FileOpResult struct {
	Path    string
	From    string
	To      string
	Skipped bool
	Err     error
}

// ListFiles lists one filtered page of a worktree-relative directory. The path
// is empty for the worktree root; .git and symlinks are skipped by fsx.
func (s *Service) ListFiles(ctx context.Context, worktreeID, dir string, opts fsx.ListOptions) (fsx.Listing, error) {
	if ctx == nil {
		return fsx.Listing{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if s.files == nil {
		return fsx.Listing{}, fmt.Errorf("%w: file service is unavailable", ErrInvalidRequest)
	}
	worktree, err := s.GetWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.Listing{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.Listing{}, err
	}
	defer handle.Close()
	return handle.ListPage(ctx, dir, opts)
}

// ReadFile reads one worktree-relative regular file. Binary and too-large files
// return metadata without data.
func (s *Service) ReadFile(ctx context.Context, worktreeID, path string) (fsx.Content, error) {
	if ctx == nil {
		return fsx.Content{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if s.files == nil {
		return fsx.Content{}, fmt.Errorf("%w: file service is unavailable", ErrInvalidRequest)
	}
	worktree, err := s.GetWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.Content{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.Content{}, err
	}
	defer handle.Close()
	return handle.Read(ctx, path)
}

// ReadFileRange reads one bounded byte window for a read-only preview. The
// range API is gated to preview formats at the HTTP layer; this service stays
// generic so other paged formats can reuse it.
func (s *Service) ReadFileRange(
	ctx context.Context,
	worktreeID, path string,
	offset, length int64,
) (fsx.FileRange, error) {
	if ctx == nil {
		return fsx.FileRange{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if s.files == nil {
		return fsx.FileRange{}, fmt.Errorf("%w: file service is unavailable", ErrInvalidRequest)
	}
	if length > maxFileRangeBytes {
		return fsx.FileRange{}, ErrFileTooLarge
	}
	worktree, err := s.GetWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.FileRange{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.FileRange{}, err
	}
	defer handle.Close()
	return handle.ReadRange(ctx, path, offset, length)
}

// ImagePreview is one bounded raster image read. SVG is classified by the
// client and never served as raw bytes by the API.
type ImagePreview struct {
	Path string
	Data []byte
	Size int64
	ETag string
}

// ReadFilePreview reads a raster image for a read-only preview. It rejects
// SVG, unknown extensions, non-image bytes, and files above the preview cap.
func (s *Service) ReadFilePreview(ctx context.Context, worktreeID, path string) (ImagePreview, error) {
	if ctx == nil {
		return ImagePreview{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if s.files == nil {
		return ImagePreview{}, fmt.Errorf("%w: file service is unavailable", ErrInvalidRequest)
	}
	kind := imagex.KindForPath(path)
	if !imagex.IsRaster(kind) {
		return ImagePreview{}, ErrUnsupportedImage
	}
	worktree, err := s.GetWorktree(ctx, worktreeID)
	if err != nil {
		return ImagePreview{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return ImagePreview{}, err
	}
	defer handle.Close()
	content, err := handle.ReadLimited(ctx, path, imagex.MaxPreviewBytes)
	if err != nil {
		return ImagePreview{}, err
	}
	if content.TooLarge {
		return ImagePreview{}, ErrFileTooLarge
	}
	if !imagex.Validate(kind, content.Data) {
		return ImagePreview{}, ErrUnsupportedImage
	}
	return ImagePreview{
		Path: content.Path,
		Data: content.Data,
		Size: content.Size,
		ETag: content.ETag,
	}, nil
}

// fileWorktree resolves a ready worktree for a file mutation.
func (s *Service) fileWorktree(ctx context.Context, worktreeID string) (Worktree, error) {
	if ctx == nil {
		return Worktree{}, fmt.Errorf("%w: nil context", ErrInvalidRequest)
	}
	if s.files == nil {
		return Worktree{}, fmt.Errorf("%w: file service is unavailable", ErrInvalidRequest)
	}
	worktree, err := s.GetWorktree(ctx, worktreeID)
	if err != nil {
		return Worktree{}, err
	}
	if worktree.State != hostdata.WorktreeStateReady {
		return Worktree{}, fmt.Errorf("%w: worktree %s is %s", ErrWorktreeNotReady, worktree.ID, worktree.State)
	}
	return worktree, nil
}

// WriteFile writes one UTF-8 text file with an optional ETag precondition.
func (s *Service) WriteFile(
	ctx context.Context,
	worktreeID, path string,
	data []byte,
	opts fsx.WriteOptions,
) (fsx.WriteResult, error) {
	if len(data) > maxFileTextBytes {
		return fsx.WriteResult{}, ErrFileTooLarge
	}
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.WriteResult{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.WriteResult{}, err
	}
	defer handle.Close()
	result, err := handle.Write(ctx, path, data, opts)
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

// StatFile returns metadata without reading the file body.
func (s *Service) StatFile(ctx context.Context, worktreeID, path string) (fsx.Stat, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.Stat{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.Stat{}, err
	}
	defer handle.Close()
	return handle.Stat(ctx, path)
}

// CreateFile creates one empty file or directory.
func (s *Service) CreateFile(ctx context.Context, worktreeID, path string, kind fsx.Kind) (fsx.Stat, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.Stat{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.Stat{}, err
	}
	defer handle.Close()
	result, err := handle.Create(ctx, path, kind)
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

// BeginFileUpload starts a chunked upload into an existing worktree-relative
// directory. The destination path is resolved only when the upload completes.
func (s *Service) BeginFileUpload(
	ctx context.Context,
	worktreeID, dir, name string,
	size int64,
) (fsx.UploadBegin, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.UploadBegin{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.UploadBegin{}, err
	}
	defer handle.Close()
	return handle.BeginUpload(ctx, dir, name, size)
}

// WriteFileUploadChunk appends one contiguous chunk to an upload session.
func (s *Service) WriteFileUploadChunk(
	ctx context.Context,
	worktreeID, uploadID string,
	offset int64,
	data []byte,
) (int64, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return 0, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return 0, err
	}
	defer handle.Close()
	return handle.WriteUploadChunk(ctx, uploadID, offset, data)
}

// CompleteFileUpload places a fully received upload under a non-conflicting
// name and invalidates the recursive file index.
func (s *Service) CompleteFileUpload(
	ctx context.Context,
	worktreeID, uploadID string,
) (fsx.UploadResult, error) {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return fsx.UploadResult{}, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return fsx.UploadResult{}, err
	}
	defer handle.Close()
	result, err := handle.CompleteUpload(ctx, uploadID)
	if err == nil {
		s.invalidateFileIndex(worktreeID)
	}
	return result, err
}

// AbortFileUpload discards a pending upload and its staged bytes.
func (s *Service) AbortFileUpload(ctx context.Context, worktreeID, uploadID string) error {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return err
	}
	defer handle.Close()
	return handle.AbortUpload(ctx, uploadID)
}

// RenameFile renames or moves one path.
func (s *Service) RenameFile(ctx context.Context, worktreeID, from, to string) error {
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return err
	}
	defer handle.Close()
	if err := handle.Rename(ctx, from, to); err != nil {
		return err
	}
	s.invalidateFileIndex(worktreeID)
	return nil
}

// MoveFiles renames or moves pairs of paths, returning per-item outcomes.
func (s *Service) MoveFiles(ctx context.Context, worktreeID string, pairs [][2]string) ([]FileOpResult, error) {
	return s.transferFiles(ctx, worktreeID, pairs, false)
}

// CopyFiles copies pairs of paths, returning per-item outcomes.
func (s *Service) CopyFiles(ctx context.Context, worktreeID string, pairs [][2]string) ([]FileOpResult, error) {
	return s.transferFiles(ctx, worktreeID, pairs, true)
}

func (s *Service) transferFiles(
	ctx context.Context,
	worktreeID string,
	pairs [][2]string,
	copying bool,
) ([]FileOpResult, error) {
	if len(pairs) > maxFileMutations {
		return nil, fmt.Errorf("%w: too many paths", ErrInvalidRequest)
	}
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return nil, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return nil, err
	}
	defer handle.Close()

	results := make([]FileOpResult, 0, len(pairs))
	for _, pair := range pairs {
		from, to := pair[0], pair[1]
		result := FileOpResult{From: from, To: to}
		if from == to {
			result.Skipped = true
			results = append(results, result)
			continue
		}
		if copying {
			result.Err = handle.Copy(ctx, from, to, fsx.CopyOptions{})
		} else {
			result.Err = handle.Rename(ctx, from, to)
		}
		results = append(results, result)
		if ctx.Err() != nil {
			break
		}
	}
	s.invalidateFileIndex(worktreeID)
	return results, nil
}

// RemoveFiles permanently removes paths. Directories are recursive; nested
// selections are collapsed so a parent removes its descendants once.
func (s *Service) RemoveFiles(
	ctx context.Context,
	worktreeID string,
	paths []string,
	missingOK bool,
) ([]FileOpResult, error) {
	if len(paths) > maxFileMutations {
		return nil, fmt.Errorf("%w: too many paths", ErrInvalidRequest)
	}
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return nil, err
	}
	handle, err := s.files.Open(worktree.Path)
	if err != nil {
		return nil, err
	}
	defer handle.Close()

	ordered := collapseDescendants(paths)
	for _, path := range ordered {
		if path == "" {
			return nil, fmt.Errorf("%w: the worktree root cannot be removed", ErrInvalidRequest)
		}
	}
	results := make([]FileOpResult, 0, len(ordered))
	for _, path := range ordered {
		result := FileOpResult{Path: path}
		result.Err = handle.Remove(ctx, path, fsx.RemoveOptions{Recursive: true, MissingOK: missingOK})
		results = append(results, result)
		if ctx.Err() != nil {
			break
		}
	}
	s.invalidateFileIndex(worktreeID)
	return results, nil
}

// collapseDescendants sorts paths by depth and drops paths nested under an
// earlier selection, so a parent removes its children once.
func collapseDescendants(paths []string) []string {
	ordered := append([]string(nil), paths...)
	sort.SliceStable(ordered, func(left, right int) bool {
		return len(ordered[left]) < len(ordered[right])
	})
	kept := ordered[:0]
	for _, path := range ordered {
		nested := false
		for _, parent := range kept {
			if strings.HasPrefix(path, parent+"/") {
				nested = true
				break
			}
		}
		if !nested {
			kept = append(kept, path)
		}
	}
	return kept
}

// CopyFilePaths spells paths for the clipboard, either worktree-relative or
// host-absolute. Invalid spellings are rejected before any path is returned.
func (s *Service) CopyFilePaths(
	ctx context.Context,
	worktreeID string,
	paths []string,
	relative bool,
) ([]string, error) {
	if len(paths) > maxFileMutations {
		return nil, fmt.Errorf("%w: too many paths", ErrInvalidRequest)
	}
	worktree, err := s.fileWorktree(ctx, worktreeID)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(paths))
	for _, path := range paths {
		clean, err := cleanFileRelPath(path)
		if err != nil {
			return nil, err
		}
		if relative {
			out = append(out, clean)
			continue
		}
		out = append(out, filepath.Join(worktree.Path, filepath.FromSlash(clean)))
	}
	return out, nil
}

func cleanFileRelPath(path string) (string, error) {
	if path == "" || strings.ContainsRune(path, 0) || strings.Contains(path, "\\") ||
		strings.HasPrefix(path, "/") || filepath.IsAbs(path) || len(path) > 4096 {
		return "", fmt.Errorf("%w: invalid file path", ErrInvalidRequest)
	}
	if len(path) >= 2 && path[1] == ':' &&
		(path[0] >= 'a' && path[0] <= 'z' || path[0] >= 'A' && path[0] <= 'Z') {
		return "", fmt.Errorf("%w: invalid file path", ErrInvalidRequest)
	}
	for _, segment := range strings.Split(path, "/") {
		if segment == "" || segment == "." || segment == ".." {
			return "", fmt.Errorf("%w: invalid file path", ErrInvalidRequest)
		}
	}
	return path, nil
}
