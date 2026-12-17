package fsx

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// UploadChunkBytes is the largest raw chunk accepted by a chunked upload.
// Base64 expands 1 MiB to ~1.33 MiB, safely under the protocol control frame.
const UploadChunkBytes = 1 << 20

const uploadStagingPrefix = "icode-upload-"
const uploadTempPrefix = ".icode-write-upload-"

// UploadBegin identifies one chunked upload session.
type UploadBegin struct {
	UploadID  string
	ChunkSize int
}

// UploadResult is the final location of a completed upload.
type UploadResult struct {
	Path    string
	Renamed bool
	Size    int64
}

// UploadOffsetError reports a non-contiguous chunk. Received is the next
// expected offset and lets a client realign after a dropped response.
type UploadOffsetError struct {
	Received int64
}

func (e *UploadOffsetError) Error() string {
	return fmt.Sprintf("fsx: upload offset mismatch (expected %d)", e.Received)
}

func (e *UploadOffsetError) Unwrap() error { return ErrUploadOffset }

// UploadIncompleteError reports an early complete request.
type UploadIncompleteError struct {
	Received int64
	Size     int64
}

func (e *UploadIncompleteError) Error() string {
	return fmt.Sprintf("fsx: upload incomplete (%d of %d bytes)", e.Received, e.Size)
}

func (e *UploadIncompleteError) Unwrap() error { return ErrUploadIncomplete }

type uploadSession struct {
	id           string
	workspaceKey string
	dir          string
	name         string
	staging      string
	size         int64

	mu        sync.Mutex
	received  int64
	completed bool
	result    UploadResult

	// refs and removed are guarded by uploadManager.mu. staging is immutable so
	// cleanup never races with an in-flight operation.
	refs    int
	removed bool

	lastActivity atomic.Int64
	aborted      atomic.Bool
}

type uploadManager struct {
	opts Options

	mu       sync.Mutex
	sessions map[string]*uploadSession
	dir      string
	ready    bool
	tempDir  bool
	closed   bool
	stop     chan struct{}
	wg       sync.WaitGroup
}

func newUploadManager(opts Options) *uploadManager {
	return &uploadManager{
		opts:     opts,
		sessions: make(map[string]*uploadSession),
	}
}

// BeginUpload creates one upload session for a new file in an existing
// worktree-relative directory. The session is staged outside the worktree.
func (w *Workspace) BeginUpload(
	ctx context.Context,
	dir, name string,
	size int64,
) (UploadBegin, error) {
	if err := w.check(); err != nil {
		return UploadBegin{}, err
	}
	if err := ctx.Err(); err != nil {
		return UploadBegin{}, err
	}
	rel, err := validatePath(dir, true, w.opts().Platform, w.opts().MaxPathBytes)
	if err != nil {
		return UploadBegin{}, err
	}
	if hasGitSegmentFold(rel) {
		return UploadBegin{}, invalidPath(rel, ".git is not writable")
	}
	if err := validateUploadName(name, w.opts().Platform, w.opts().MaxPathBytes); err != nil {
		return UploadBegin{}, err
	}
	if size < 0 {
		return UploadBegin{}, invalidPath(name, "size must not be negative")
	}
	if size > w.opts().MaxUploadBytes {
		return UploadBegin{}, ErrTooLarge
	}
	info, err := w.root().Stat(rootName(rel))
	if err != nil {
		return UploadBegin{}, pathErr("upload", rel, err)
	}
	if !info.IsDir() {
		return UploadBegin{}, &PathError{Op: "upload", Path: rel, Err: ErrNotDir}
	}
	if w.engine.uploads == nil {
		return UploadBegin{}, ErrEngineClosed
	}
	return w.engine.uploads.begin(w.shared.key, rel, name, size)
}

// WriteUploadChunk writes one contiguous chunk into an upload session. A
// retried chunk entirely below the received offset succeeds idempotently.
func (w *Workspace) WriteUploadChunk(
	ctx context.Context,
	uploadID string,
	offset int64,
	data []byte,
) (int64, error) {
	if err := w.check(); err != nil {
		return 0, err
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if len(data) == 0 {
		return 0, &PathError{Op: "upload", Path: uploadID, Err: fmt.Errorf("%w: empty chunk", ErrInvalidArgument)}
	}
	if len(data) > UploadChunkBytes {
		return 0, ErrTooLarge
	}
	if offset < 0 {
		return 0, &PathError{Op: "upload", Path: uploadID, Err: fmt.Errorf("%w: offset must not be negative", ErrInvalidArgument)}
	}
	m := w.engine.uploads
	if m == nil {
		return 0, ErrEngineClosed
	}
	s, err := m.retain(w.shared.key, uploadID)
	if err != nil {
		return 0, err
	}
	defer m.release(s)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.aborted.Load() || s.completed {
		return 0, ErrUploadNotFound
	}
	end := offset + int64(len(data))
	if offset < s.received {
		if end <= s.received {
			return s.received, nil
		}
		return 0, &UploadOffsetError{Received: s.received}
	}
	if offset != s.received {
		return 0, &UploadOffsetError{Received: s.received}
	}
	if end > s.size {
		return 0, &PathError{Op: "upload", Path: joinRel(s.dir, s.name), Err: fmt.Errorf("%w: chunk exceeds declared size", ErrInvalidArgument)}
	}
	file, err := os.OpenFile(s.staging, os.O_WRONLY, 0)
	if err != nil {
		return 0, pathErr("upload", joinRel(s.dir, s.name), err)
	}
	written, writeErr := file.WriteAt(data, offset)
	closeErr := file.Close()
	if writeErr == nil && written != len(data) {
		writeErr = io.ErrShortWrite
	}
	if writeErr == nil {
		writeErr = closeErr
	}
	if writeErr != nil {
		return 0, pathErr("upload", joinRel(s.dir, s.name), writeErr)
	}
	s.received = end
	s.lastActivity.Store(time.Now().UnixNano())
	return s.received, nil
}

// CompleteUpload moves a fully received upload into the worktree. It never
// overwrites: an existing name gets a numeric suffix. The result is idempotent
// for the lifetime of the session.
func (w *Workspace) CompleteUpload(ctx context.Context, uploadID string) (UploadResult, error) {
	if err := w.check(); err != nil {
		return UploadResult{}, err
	}
	if err := ctx.Err(); err != nil {
		return UploadResult{}, err
	}
	m := w.engine.uploads
	if m == nil {
		return UploadResult{}, ErrEngineClosed
	}
	s, err := m.retain(w.shared.key, uploadID)
	if err != nil {
		return UploadResult{}, err
	}
	defer m.release(s)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.aborted.Load() {
		return UploadResult{}, ErrUploadNotFound
	}
	if s.completed {
		return s.result, nil
	}
	if s.received != s.size {
		return UploadResult{}, &UploadIncompleteError{Received: s.received, Size: s.size}
	}
	info, err := w.root().Stat(rootName(s.dir))
	if err != nil {
		return UploadResult{}, pathErr("upload", joinRel(s.dir, s.name), err)
	}
	if !info.IsDir() {
		return UploadResult{}, &PathError{Op: "upload", Path: s.dir, Err: ErrNotDir}
	}
	result, err := w.finalizeUpload(ctx, s)
	if err != nil {
		return UploadResult{}, err
	}
	s.completed = true
	s.result = result
	s.lastActivity.Store(time.Now().UnixNano())
	return result, nil
}

// AbortUpload discards an upload session and its staged bytes. Aborting an
// already completed upload is a no-op; aborting an unknown session returns
// ErrUploadNotFound.
func (w *Workspace) AbortUpload(ctx context.Context, uploadID string) error {
	if err := w.check(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	m := w.engine.uploads
	if m == nil {
		return ErrEngineClosed
	}
	s, err := m.retain(w.shared.key, uploadID)
	if err != nil {
		return err
	}
	s.mu.Lock()
	if s.completed {
		s.mu.Unlock()
		m.release(s)
		return nil
	}
	s.aborted.Store(true)
	s.mu.Unlock()
	m.discard(s)
	m.release(s)
	return nil
}

func (m *uploadManager) begin(workspaceKey, dir, name string, size int64) (UploadBegin, error) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return UploadBegin{}, ErrEngineClosed
	}
	if err := m.prepareDirLocked(); err != nil {
		m.mu.Unlock()
		return UploadBegin{}, pathErr("upload", joinRel(dir, name), err)
	}
	now := time.Now()
	stale := m.sweepLocked(now)
	if len(m.sessions) >= m.opts.MaxUploadSessions {
		m.mu.Unlock()
		for _, path := range stale {
			_ = os.Remove(path)
		}
		return UploadBegin{}, ErrUploadLimit
	}
	id := ""
	for attempt := 0; attempt < 4; attempt++ {
		candidate, err := newUploadID()
		if err != nil {
			m.mu.Unlock()
			for _, path := range stale {
				_ = os.Remove(path)
			}
			return UploadBegin{}, pathErr("upload", joinRel(dir, name), err)
		}
		if _, exists := m.sessions[candidate]; !exists {
			id = candidate
			break
		}
	}
	if id == "" {
		m.mu.Unlock()
		for _, path := range stale {
			_ = os.Remove(path)
		}
		return UploadBegin{}, &PathError{Op: "upload", Path: joinRel(dir, name), Err: fmt.Errorf("%w: could not allocate upload id", ErrInvalidArgument)}
	}
	staging := filepath.Join(m.dir, uploadStagingPrefix+id+".part")
	file, err := os.OpenFile(staging, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		m.mu.Unlock()
		for _, path := range stale {
			_ = os.Remove(path)
		}
		return UploadBegin{}, pathErr("upload", joinRel(dir, name), err)
	}
	_ = file.Close()
	session := &uploadSession{
		id: id, workspaceKey: workspaceKey, dir: dir, name: name,
		staging: staging, size: size,
	}
	session.lastActivity.Store(now.UnixNano())
	m.sessions[id] = session
	m.ensureSweeperLocked()
	m.mu.Unlock()
	for _, path := range stale {
		_ = os.Remove(path)
	}
	return UploadBegin{UploadID: id, ChunkSize: UploadChunkBytes}, nil
}

// prepareDirLocked resolves the staging directory once. A configured directory
// is swept on first use so crashed hosts do not leak partial uploads.
func (m *uploadManager) prepareDirLocked() error {
	if m.ready {
		return nil
	}
	if m.opts.UploadDir != "" {
		if err := os.MkdirAll(m.opts.UploadDir, 0o700); err != nil {
			return err
		}
		entries, err := os.ReadDir(m.opts.UploadDir)
		if err == nil {
			for _, entry := range entries {
				name := entry.Name()
				if strings.HasPrefix(name, uploadStagingPrefix) && strings.HasSuffix(name, ".part") {
					_ = os.Remove(filepath.Join(m.opts.UploadDir, name))
				}
			}
		}
		m.dir = m.opts.UploadDir
		m.ready = true
		return nil
	}
	tmp, err := os.MkdirTemp("", "icode-fsx-uploads-*")
	if err != nil {
		return err
	}
	m.dir = tmp
	m.tempDir = true
	m.ready = true
	return nil
}

func (m *uploadManager) ensureSweeperLocked() {
	if m.stop != nil {
		return
	}
	stop := make(chan struct{})
	m.stop = stop
	interval := m.opts.UploadSessionTTL / 2
	if interval > time.Minute {
		interval = time.Minute
	}
	if interval < 10*time.Millisecond {
		interval = 10 * time.Millisecond
	}
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case now := <-ticker.C:
				m.mu.Lock()
				paths := m.sweepLocked(now)
				m.mu.Unlock()
				for _, path := range paths {
					_ = os.Remove(path)
				}
			}
		}
	}()
}

func (m *uploadManager) sweepLocked(now time.Time) []string {
	var paths []string
	for id, s := range m.sessions {
		if now.Sub(time.Unix(0, s.lastActivity.Load())) <= m.opts.UploadSessionTTL {
			continue
		}
		delete(m.sessions, id)
		s.removed = true
		s.aborted.Store(true)
		if s.refs == 0 && s.staging != "" {
			paths = append(paths, s.staging)
		}
	}
	return paths
}

func (m *uploadManager) retain(workspaceKey, id string) (*uploadSession, error) {
	now := time.Now()
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, ErrEngineClosed
	}
	s := m.sessions[id]
	if s == nil || s.workspaceKey != workspaceKey {
		m.mu.Unlock()
		return nil, ErrUploadNotFound
	}
	if now.Sub(time.Unix(0, s.lastActivity.Load())) > m.opts.UploadSessionTTL {
		delete(m.sessions, id)
		s.removed = true
		s.aborted.Store(true)
		cleanup := ""
		if s.refs == 0 && s.staging != "" {
			cleanup = s.staging
		}
		m.mu.Unlock()
		if cleanup != "" {
			_ = os.Remove(cleanup)
		}
		return nil, ErrUploadNotFound
	}
	s.refs++
	s.lastActivity.Store(now.UnixNano())
	m.mu.Unlock()
	return s, nil
}

func (m *uploadManager) release(s *uploadSession) {
	m.mu.Lock()
	s.refs--
	cleanup := ""
	if s.refs == 0 && s.removed && s.staging != "" {
		cleanup = s.staging
	}
	m.mu.Unlock()
	if cleanup != "" {
		_ = os.Remove(cleanup)
	}
}

// discard removes a session from the map. The caller must hold a reference; the
// final release performs the staging cleanup.
func (m *uploadManager) discard(s *uploadSession) {
	m.mu.Lock()
	if m.sessions[s.id] == s {
		delete(m.sessions, s.id)
	}
	s.removed = true
	m.mu.Unlock()
}

func (m *uploadManager) close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	if m.stop != nil {
		close(m.stop)
		m.stop = nil
	}
	var paths []string
	for id, s := range m.sessions {
		delete(m.sessions, id)
		s.removed = true
		s.aborted.Store(true)
		if s.refs == 0 && s.staging != "" {
			paths = append(paths, s.staging)
		}
	}
	dir := m.dir
	tempDir := m.tempDir
	m.mu.Unlock()

	m.wg.Wait()
	for _, path := range paths {
		_ = os.Remove(path)
	}
	if tempDir && dir != "" {
		_ = os.RemoveAll(dir)
	}
}

func (w *Workspace) finalizeUpload(ctx context.Context, s *uploadSession) (UploadResult, error) {
	if w.opts().SyncWrites {
		file, err := os.OpenFile(s.staging, os.O_RDWR, 0)
		if err != nil {
			return UploadResult{}, pathErr("upload", joinRel(s.dir, s.name), err)
		}
		syncErr := file.Sync()
		closeErr := file.Close()
		if syncErr == nil {
			syncErr = closeErr
		}
		if syncErr != nil {
			return UploadResult{}, pathErr("upload", joinRel(s.dir, s.name), syncErr)
		}
	}

	tempRel := joinRel(s.dir, uploadTempPrefix+s.id)
	if _, err := validatePath(tempRel, false, w.opts().Platform, w.opts().MaxPathBytes); err != nil {
		return UploadResult{}, err
	}
	tempAbs := filepath.Join(w.Root(), filepath.FromSlash(tempRel))
	_ = w.root().Remove(rootName(tempRel))

	moved := false
	if err := os.Rename(s.staging, tempAbs); err == nil {
		moved = true
	} else if copyErr := w.copyUploadToTemp(ctx, s, tempRel); copyErr != nil {
		return UploadResult{}, copyErr
	}

	for suffix := 1; suffix <= 1000; suffix++ {
		candidate := s.name
		if suffix > 1 {
			candidate = uploadCandidateName(s.name, suffix)
		}
		rel := joinRel(s.dir, candidate)
		if _, err := validatePath(rel, false, w.opts().Platform, w.opts().MaxPathBytes); err != nil {
			w.discardUploadTemp(tempRel, s.staging, moved)
			return UploadResult{}, err
		}
		release, err := w.queue().acquire(ctx, "w:"+rel)
		if err != nil {
			w.discardUploadTemp(tempRel, s.staging, moved)
			return UploadResult{}, err
		}
		_, statErr := w.root().Lstat(rootName(rel))
		if statErr == nil {
			release()
			continue
		}
		if !errors.Is(classifyError(statErr), ErrNotFound) {
			release()
			w.discardUploadTemp(tempRel, s.staging, moved)
			return UploadResult{}, pathErr("upload", rel, statErr)
		}
		linkErr := w.root().Link(rootName(tempRel), rootName(rel))
		if linkErr == nil {
			release()
			_ = w.root().Remove(rootName(tempRel))
			_ = os.Remove(s.staging)
			w.etags().invalidate(rel)
			w.invalidateListingForPath(rel)
			return UploadResult{Path: rel, Renamed: suffix > 1, Size: s.size}, nil
		}
		if errors.Is(classifyError(linkErr), ErrAlreadyExists) {
			release()
			continue
		}
		// Filesystems without hard links fall back to rename under the same
		// per-path lock. Windows rename also refuses to replace a target.
		renameErr := w.root().Rename(rootName(tempRel), rootName(rel))
		if renameErr == nil {
			release()
			_ = os.Remove(s.staging)
			w.etags().invalidate(rel)
			w.invalidateListingForPath(rel)
			return UploadResult{Path: rel, Renamed: suffix > 1, Size: s.size}, nil
		}
		if errors.Is(classifyError(renameErr), ErrAlreadyExists) {
			release()
			continue
		}
		release()
		w.discardUploadTemp(tempRel, s.staging, moved)
		return UploadResult{}, pathErr("upload", rel, renameErr)
	}
	w.discardUploadTemp(tempRel, s.staging, moved)
	return UploadResult{}, &PathError{Op: "upload", Path: joinRel(s.dir, s.name), Err: ErrAlreadyExists}
}

func (w *Workspace) copyUploadToTemp(ctx context.Context, s *uploadSession, tempRel string) error {
	source, err := os.Open(s.staging)
	if err != nil {
		return pathErr("upload", joinRel(s.dir, s.name), err)
	}
	defer source.Close()
	target, err := w.root().OpenFile(rootName(tempRel), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		return pathErr("upload", joinRel(s.dir, s.name), err)
	}
	cleanup := true
	defer func() {
		if cleanup {
			_ = w.root().Remove(rootName(tempRel))
		}
	}()
	buffer := make([]byte, 128<<10)
	var written int64
	for {
		if err := ctx.Err(); err != nil {
			_ = target.Close()
			return err
		}
		read, readErr := source.Read(buffer)
		if read > 0 {
			n, writeErr := target.Write(buffer[:read])
			written += int64(n)
			if writeErr == nil && n != read {
				writeErr = io.ErrShortWrite
			}
			if writeErr != nil {
				_ = target.Close()
				return pathErr("upload", joinRel(s.dir, s.name), writeErr)
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_ = target.Close()
			return pathErr("upload", joinRel(s.dir, s.name), readErr)
		}
	}
	if written != s.size {
		_ = target.Close()
		return &PathError{Op: "upload", Path: joinRel(s.dir, s.name), Err: fmt.Errorf("%w: size changed while uploading", ErrChangedOnDisk)}
	}
	if w.opts().SyncWrites {
		if err := target.Sync(); err != nil {
			_ = target.Close()
			return pathErr("upload", joinRel(s.dir, s.name), err)
		}
	}
	if err := target.Close(); err != nil {
		return pathErr("upload", joinRel(s.dir, s.name), err)
	}
	cleanup = false
	return nil
}

// discardUploadTemp removes a failed completion's destination temp. If the
// staging file was moved into the worktree, try to put it back so a retry can
// still complete.
func (w *Workspace) discardUploadTemp(tempRel, staging string, moved bool) {
	if moved {
		tempAbs := filepath.Join(w.Root(), filepath.FromSlash(tempRel))
		if err := os.Rename(tempAbs, staging); err == nil {
			return
		}
	}
	_ = w.root().Remove(rootName(tempRel))
}

func hasGitSegmentFold(rel string) bool {
	if rel == "" {
		return false
	}
	for _, segment := range strings.Split(rel, "/") {
		if strings.EqualFold(segment, ".git") {
			return true
		}
	}
	return false
}

func validateUploadName(name, platform string, maxBytes int) error {
	if name == "" || strings.ContainsAny(name, `/\`) {
		return invalidPath(name, "name must be one path component")
	}
	validated, err := validatePath(name, false, platform, maxBytes)
	if err != nil {
		return err
	}
	if validated != name {
		return invalidPath(name, "name must be one path component")
	}
	if strings.EqualFold(name, ".git") || strings.Contains(name, ".icode-write-") {
		return invalidPath(name, "name is reserved")
	}
	return nil
}

func uploadCandidateName(name string, suffix int) string {
	dot := strings.LastIndexByte(name, '.')
	stem, extension := name, ""
	if dot > 0 {
		stem, extension = name[:dot], name[dot:]
	}
	return fmt.Sprintf("%s %d%s", stem, suffix, extension)
}

func newUploadID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}
