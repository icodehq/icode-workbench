package api

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/mediax"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

// mediaRangeChunkBytes bounds one host range read while streaming media. The
// HTTP layer serves small reads from this cache; keeping the chunk moderate
// limits first-byte latency and per-request memory.
const mediaRangeChunkBytes int64 = 1 << 20

// hostRangeFetch reads one byte window from the host. The result is validated
// against the expected window by validateHostRange.
type hostRangeFetch func(ctx context.Context, offset, length int64) (protocol.FileRangeResult, error)

// hostRangeReadSeeker adapts any host-backed range primitive to the
// io.ReadSeeker contract http.ServeContent expects. It caches one chunk at a
// time so serving a range costs one host call per mediaRangeChunkBytes. The
// same implementation serves worktree, Bot and group-room media.
type hostRangeReadSeeker struct {
	ctx        context.Context
	fetch      hostRangeFetch
	size       int64
	etag       string
	pos        int64
	cacheStart int64
	cache      []byte
	err        error
}

func (reader *hostRangeReadSeeker) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if reader.err != nil {
		return 0, reader.err
	}
	if reader.pos >= reader.size {
		return 0, io.EOF
	}
	if reader.pos < reader.cacheStart ||
		reader.pos >= reader.cacheStart+int64(len(reader.cache)) {
		length := mediaRangeChunkBytes
		if remaining := reader.size - reader.pos; remaining < length {
			length = remaining
		}
		result, err := reader.fetch(reader.ctx, reader.pos, length)
		if err != nil {
			reader.err = err
			return 0, err
		}
		data, err := validateHostRange(result, reader.pos, length, reader.size, reader.etag)
		if err != nil {
			reader.err = err
			return 0, err
		}
		if len(data) == 0 {
			reader.err = io.ErrUnexpectedEOF
			return 0, reader.err
		}
		reader.cache = data
		reader.cacheStart = reader.pos
	}
	n := copy(p, reader.cache[reader.pos-reader.cacheStart:])
	reader.pos += int64(n)
	return n, nil
}

func (reader *hostRangeReadSeeker) Seek(offset int64, whence int) (int64, error) {
	var next int64
	switch whence {
	case io.SeekStart:
		next = offset
	case io.SeekCurrent:
		next = reader.pos + offset
	case io.SeekEnd:
		next = reader.size + offset
	default:
		return 0, errors.New("invalid seek whence")
	}
	if next < 0 {
		return 0, errors.New("negative seek position")
	}
	reader.pos = next
	return next, nil
}

// validateHostRange checks one host range response against the window that
// was requested. A short chunk is only valid at the exact end of the file.
func validateHostRange(
	result protocol.FileRangeResult,
	offset, length, size int64,
	etag string,
) ([]byte, error) {
	if result.Offset != offset || result.Size != size || result.Length > length {
		return nil, protocol.Errorf(protocol.ErrFileChanged, "file changed during media read")
	}
	if etag != "" && result.ETag != etag {
		return nil, protocol.Errorf(protocol.ErrFileChanged, "file changed during media read")
	}
	data, err := protocol.DecodeBase64(result.DataB64, int(protocol.MaxFileRangeBytes))
	if err != nil || int64(len(data)) != result.Length || int64(len(data)) > length {
		return nil, protocol.Errorf(protocol.ErrInternal, "host returned an invalid file range")
	}
	if int64(len(data)) < length && !(result.EOF && offset+int64(len(data)) == size) {
		return nil, protocol.Errorf(protocol.ErrFileChanged, "file changed during media read")
	}
	return data, nil
}

// mediaSource is one file's stat and byte-range access, independent of where
// the file lives (worktree, Bot home, group room, or a group member's Bot).
type mediaSource struct {
	stat    func(ctx context.Context) (protocol.FileStatResult, error)
	rangeFn func(ctx context.Context, offset, length int64) (protocol.FileRangeResult, error)
}

// serveFileMedia streams an allowlisted audio/video file inline with HTTP byte
// ranges, so native media elements can play and seek without assembling the
// whole file in the API or the renderer.
func (s *Server) serveFileMedia(
	w http.ResponseWriter,
	r *http.Request,
	path, mimeType string,
	source mediaSource,
) {
	stat, err := source.stat(r.Context())
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	if stat.Kind != "file" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrNotAFile, "not a file")
		return
	}
	if stat.Size < 0 {
		writeAPIError(w, r, http.StatusBadGateway, protocol.ErrInternal, "host returned an invalid file size")
		return
	}

	disposition := mime.FormatMediaType("inline", map[string]string{
		"filename": downloadFileName(path),
	})
	if disposition == "" {
		disposition = "inline"
	}
	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("Content-Disposition", disposition)
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if stat.ETag != "" {
		w.Header().Set("ETag", strconv.Quote(stat.ETag))
	}

	reader := &hostRangeReadSeeker{
		ctx:   r.Context(),
		fetch: source.rangeFn,
		size:  stat.Size,
		etag:  stat.ETag,
	}
	// ServeContent supplies Range/If-Range/HEAD/416 semantics. Content-Type is
	// set above so it does not sniff (which would read before the size check).
	http.ServeContent(w, r, "", time.Time{}, reader)
}

func requireMediaPath(w http.ResponseWriter, r *http.Request, path string) (string, bool) {
	if path == "" || strings.ContainsAny(path, "\x00\r\n") {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return "", false
	}
	_, mimeType, ok := mediax.Lookup(path)
	if !ok {
		writeAPIError(w, r, http.StatusUnsupportedMediaType, protocol.ErrUnsupportedMedia, "unsupported media type")
		return "", false
	}
	return mimeType, true
}

// handleFileMedia serves worktree-backed audio/video files.
func (s *Server) handleFileMedia(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	mimeType, ok := requireMediaPath(w, r, path)
	if !ok {
		return
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	worktreeID := r.PathValue("worktreeId")
	s.serveFileMedia(w, r, path, mimeType, mediaSource{
		stat: func(ctx context.Context) (protocol.FileStatResult, error) {
			var result protocol.FileStatResult
			err := s.callHost(ctx, conn, protocol.MethodFileStat, protocol.FileStatParams{
				WorktreeID: worktreeID, Path: path,
			}, &result, 15*time.Second)
			return result, err
		},
		rangeFn: func(ctx context.Context, offset, length int64) (protocol.FileRangeResult, error) {
			var result protocol.FileRangeResult
			err := s.callHost(ctx, conn, protocol.MethodFileRange, protocol.FileRangeParams{
				WorktreeID: worktreeID, Path: path, Offset: offset, Length: length,
			}, &result, 20*time.Second)
			return result, err
		},
	})
}

// handleBotFileMedia serves audio/video files from a Bot's own workspace.
func (s *Server) handleBotFileMedia(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	mimeType, ok := requireMediaPath(w, r, path)
	if !ok {
		return
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	botID := r.PathValue("botId")
	s.serveFileMedia(w, r, path, mimeType, mediaSource{
		stat: func(ctx context.Context) (protocol.FileStatResult, error) {
			var result protocol.FileStatResult
			err := s.callHost(ctx, conn, protocol.MethodBotFileStat, protocol.BotFileStatParams{
				BotID: botID, Path: path,
			}, &result, 15*time.Second)
			return result, err
		},
		rangeFn: func(ctx context.Context, offset, length int64) (protocol.FileRangeResult, error) {
			var result protocol.FileRangeResult
			err := s.callHost(ctx, conn, protocol.MethodBotFileRange, protocol.BotFileRangeParams{
				BotID: botID, Path: path, Offset: offset, Length: length,
			}, &result, 20*time.Second)
			return result, err
		},
	})
}

// handleGroupFileMedia serves audio/video files from a room's shared folder.
func (s *Server) handleGroupFileMedia(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	mimeType, ok := requireMediaPath(w, r, path)
	if !ok {
		return
	}
	groupID := r.PathValue("groupId")
	group, err := s.groups.requireGroup(r.Context(), groupID)
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	s.serveFileMedia(w, r, path, mimeType, mediaSource{
		stat: func(ctx context.Context) (protocol.FileStatResult, error) {
			var result protocol.FileStatResult
			err := s.groups.callHost(ctx, group.HostID, protocol.MethodGroupFileStat,
				protocol.GroupFileStatParams{GroupID: groupID, Path: path}, &result, 15*time.Second)
			return result, err
		},
		rangeFn: func(ctx context.Context, offset, length int64) (protocol.FileRangeResult, error) {
			var result protocol.FileRangeResult
			err := s.groups.callHost(ctx, group.HostID, protocol.MethodGroupFileRange,
				protocol.GroupFileRangeParams{GroupID: groupID, Path: path, Offset: offset, Length: length},
				&result, 20*time.Second)
			return result, err
		},
	})
}

// handleGroupMemberFileMedia serves audio/video files from one group member's
// Bot workspace, resolved through the member's Bot host.
func (s *Server) handleGroupMemberFileMedia(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	mimeType, ok := requireMediaPath(w, r, path)
	if !ok {
		return
	}
	_, member, err := s.groupMemberForFiles(r.Context(), r.PathValue("groupId"), r.PathValue("memberId"))
	if err != nil {
		writeMappedError(w, r, err)
		return
	}
	s.serveFileMedia(w, r, path, mimeType, mediaSource{
		stat: func(ctx context.Context) (protocol.FileStatResult, error) {
			var result protocol.FileStatResult
			err := s.groups.callHost(ctx, member.BotHostID, protocol.MethodBotFileStat,
				protocol.BotFileStatParams{BotID: member.BotID, Path: path}, &result, 15*time.Second)
			return result, err
		},
		rangeFn: func(ctx context.Context, offset, length int64) (protocol.FileRangeResult, error) {
			var result protocol.FileRangeResult
			err := s.groups.callHost(ctx, member.BotHostID, protocol.MethodBotFileRange,
				protocol.BotFileRangeParams{BotID: member.BotID, Path: path, Offset: offset, Length: length},
				&result, 20*time.Second)
			return result, err
		},
	})
}
