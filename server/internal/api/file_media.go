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

// hostRangeReadSeeker adapts the host's bounded range primitive to the
// io.ReadSeeker contract http.ServeContent expects. It caches one chunk at a
// time so serving a range costs one host call per mediaRangeChunkBytes.
type hostRangeReadSeeker struct {
	ctx        context.Context
	server     *Server
	conn       *HostConn
	worktreeID string
	path       string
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
		data, err := reader.server.fetchDownloadChunk(
			reader.ctx, reader.conn, reader.worktreeID, reader.path,
			reader.pos, length, reader.size, reader.etag,
		)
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

// handleFileMedia serves an allowlisted audio/video file inline with HTTP byte
// ranges, so native media elements can play and seek without assembling the
// whole file in the API or the renderer.
func (s *Server) handleFileMedia(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" || strings.ContainsAny(path, "\x00\r\n") {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	_, mimeType, ok := mediax.Lookup(path)
	if !ok {
		writeAPIError(w, r, http.StatusUnsupportedMediaType, protocol.ErrUnsupportedMedia, "unsupported media type")
		return
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	worktreeID := r.PathValue("worktreeId")
	var stat protocol.FileStatResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileStat, protocol.FileStatParams{
		WorktreeID: worktreeID,
		Path:       path,
	}, &stat, 15*time.Second); err != nil {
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
		ctx:        r.Context(),
		server:     s,
		conn:       conn,
		worktreeID: worktreeID,
		path:       path,
		size:       stat.Size,
		etag:       stat.ETag,
	}
	// ServeContent supplies Range/If-Range/HEAD/416 semantics. Content-Type is
	// set above so it does not sniff (which would read before the size check).
	http.ServeContent(w, r, "", time.Time{}, reader)
}
