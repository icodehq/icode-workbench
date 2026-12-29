package api

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/mediax"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

const (
	htmlPreviewGrantTTL             = time.Hour
	htmlPreviewMaxGrants            = 1024
	htmlPreviewMaxPendingDirs       = 32
	htmlPreviewMaxPathBytes         = 4096
	htmlPreviewMaxTextBytes         = 10 << 20
	htmlPreviewMaxBinaryBytes       = 50 << 20
	htmlPreviewErrDirectoryRequired = "preview_directory_required"
)

// Preview document policy: local grant assets and inline code only, with
// outbound network requests and cross-origin forms blocked so a workspace file
// cannot exfiltrate what the grant can read.
const htmlPreviewContentSecurityPolicy = "default-src 'self'; " +
	"script-src 'self' 'unsafe-inline'; " +
	"style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; " +
	"font-src 'self' data:; " +
	"media-src 'self' data: blob:; " +
	"connect-src 'self'; " +
	"frame-src 'self'; " +
	"worker-src 'self' blob:; " +
	"object-src 'none'; base-uri 'self'; form-action 'self'"

//go:embed htmlpreview_bridge.js
var htmlPreviewBridgeJS []byte

var (
	htmlPreviewHeadPattern    = regexp.MustCompile(`(?i)<head\b[^>]*>`)
	htmlPreviewHTMLPattern    = regexp.MustCompile(`(?i)<html\b[^>]*>`)
	htmlPreviewDoctypePattern = regexp.MustCompile(`(?i)^\s*<!doctype[^>]*>`)
)

func htmlPreviewBridgeInsertionIndex(content []byte) int {
	if location := htmlPreviewHeadPattern.FindIndex(content); location != nil {
		return location[1]
	}
	if location := htmlPreviewHTMLPattern.FindIndex(content); location != nil {
		return location[1]
	}
	if location := htmlPreviewDoctypePattern.FindIndex(content); location != nil {
		return location[1]
	}
	return 0
}

// injectHTMLPreviewBridge adds the Design Mode bridge to HTML documents that
// are actually being navigated in the preview frame. Subresource fetches of
// HTML stay raw so page scripts can fetch workspace files as data.
func injectHTMLPreviewBridge(content []byte) []byte {
	index := htmlPreviewBridgeInsertionIndex(content)
	openTag := []byte(`<script data-icode-preview-bridge="1">`)
	out := make([]byte, 0, len(content)+len(openTag)+len(htmlPreviewBridgeJS)+len("</script>"))
	out = append(out, content[:index]...)
	out = append(out, openTag...)
	out = append(out, htmlPreviewBridgeJS...)
	out = append(out, "</script>"...)
	out = append(out, content[index:]...)
	return out
}

func shouldInjectHTMLPreviewBridge(r *http.Request, contentType string) bool {
	if r.Method != http.MethodGet || r.Header.Get("Range") != "" {
		return false
	}
	if !strings.HasPrefix(strings.ToLower(contentType), "text/html") {
		return false
	}
	destination := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Dest")))
	switch destination {
	case "iframe", "frame", "document":
		return true
	case "":
		return strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Mode")), "navigate")
	default:
		return false
	}
}

// htmlPreviewGrant is a read-only capability for one HTML document. Root and
// EntryPath are worktree-relative slash paths; an empty Root means the
// document sits at the worktree root. AuthorizedRoots are folders the user
// explicitly allowed while the preview stayed open.
type htmlPreviewGrant struct {
	id              string
	hostID          string
	worktreeID      string
	root            string
	entryPath       string
	authorizedRoots []string
	pending         map[string]struct{}
	expiresAt       time.Time
}

type htmlPreviewGrantStore struct {
	mu     sync.Mutex
	now    func() time.Time
	grants map[string]*htmlPreviewGrant
}

func newHTMLPreviewGrantStore(now func() time.Time) *htmlPreviewGrantStore {
	if now == nil {
		now = time.Now
	}
	return &htmlPreviewGrantStore{now: now, grants: make(map[string]*htmlPreviewGrant)}
}

func (store *htmlPreviewGrantStore) pruneLocked(now time.Time) {
	for id, grant := range store.grants {
		if !now.Before(grant.expiresAt) {
			delete(store.grants, id)
		}
	}
}

func (store *htmlPreviewGrantStore) mint(hostID, worktreeID, root, entryPath string) htmlPreviewGrant {
	store.mu.Lock()
	defer store.mu.Unlock()
	now := store.now()
	store.pruneLocked(now)
	if len(store.grants) >= htmlPreviewMaxGrants {
		// Keep memory bounded: an old preview can be re-opened (and re-minted)
		// without needing its original grant URL to keep working forever.
		var oldestID string
		var oldestExpiry time.Time
		for id, existing := range store.grants {
			if oldestID == "" || existing.expiresAt.Before(oldestExpiry) {
				oldestID = id
				oldestExpiry = existing.expiresAt
			}
		}
		if oldestID != "" {
			delete(store.grants, oldestID)
		}
	}
	grant := htmlPreviewGrant{
		id:         randomHex(16),
		hostID:     hostID,
		worktreeID: worktreeID,
		root:       root,
		entryPath:  entryPath,
		pending:    make(map[string]struct{}),
		expiresAt:  now.Add(htmlPreviewGrantTTL),
	}
	store.grants[grant.id] = &grant
	return grant
}

func (store *htmlPreviewGrantStore) lookup(id string) (htmlPreviewGrant, bool) {
	store.mu.Lock()
	defer store.mu.Unlock()
	now := store.now()
	store.pruneLocked(now)
	grant, ok := store.grants[id]
	if !ok {
		return htmlPreviewGrant{}, false
	}
	return *grant, true
}

// allowOrRequestDirectory checks a canonical target path. A path outside the
// granted roots records its directory as pending so the UI can ask the user to
// allow that folder.
func (store *htmlPreviewGrantStore) allowOrRequestDirectory(id, target string) (allowed, found bool) {
	store.mu.Lock()
	defer store.mu.Unlock()
	store.pruneLocked(store.now())
	grant, ok := store.grants[id]
	if !ok {
		return false, false
	}
	if htmlPreviewGrantAllows(*grant, target) {
		return true, true
	}
	directory := path.Dir(target)
	if directory == "." {
		directory = ""
	}
	if grant.pending == nil {
		grant.pending = make(map[string]struct{})
	}
	if _, exists := grant.pending[directory]; !exists && len(grant.pending) < htmlPreviewMaxPendingDirs {
		grant.pending[directory] = struct{}{}
	}
	return false, true
}

func (store *htmlPreviewGrantStore) pendingDirectories(id string) ([]string, bool) {
	store.mu.Lock()
	defer store.mu.Unlock()
	store.pruneLocked(store.now())
	grant, ok := store.grants[id]
	if !ok {
		return nil, false
	}
	directories := make([]string, 0, len(grant.pending))
	for directory := range grant.pending {
		directories = append(directories, directory)
	}
	sort.Strings(directories)
	return directories, true
}

func (store *htmlPreviewGrantStore) authorizeDirectory(id, hostID, worktreeID, directory string) bool {
	store.mu.Lock()
	defer store.mu.Unlock()
	store.pruneLocked(store.now())
	grant, ok := store.grants[id]
	if !ok || grant.hostID != hostID || grant.worktreeID != worktreeID {
		return false
	}
	covered := grant.root != "" && htmlPreviewDirectoryCovers(grant.root, directory)
	for _, root := range grant.authorizedRoots {
		if htmlPreviewDirectoryCovers(root, directory) {
			covered = true
			break
		}
	}
	if !covered {
		grant.authorizedRoots = append(grant.authorizedRoots, directory)
	}
	for pending := range grant.pending {
		if htmlPreviewDirectoryCovers(directory, pending) {
			delete(grant.pending, pending)
		}
	}
	return true
}

func (store *htmlPreviewGrantStore) revoke(id, hostID, worktreeID string) bool {
	store.mu.Lock()
	defer store.mu.Unlock()
	grant, ok := store.grants[id]
	if !ok || grant.hostID != hostID || grant.worktreeID != worktreeID {
		return false
	}
	delete(store.grants, id)
	return true
}

// normalizeHTMLPreviewPath enforces the worktree-relative slash-path contract
// and rejects hidden segments. The host filesystem layer is the final
// containment boundary, but the API never forwards a path that could escape
// the worktree or name workspace metadata/secrets.
func normalizeHTMLPreviewPath(value string) (string, error) {
	if value == "" {
		return "", errors.New("path is required")
	}
	if len(value) > htmlPreviewMaxPathBytes {
		return "", errors.New("path is too long")
	}
	if strings.Contains(value, `\`) {
		return "", errors.New("path must use forward slashes")
	}
	if strings.HasPrefix(value, "/") {
		return "", errors.New("path must be relative")
	}
	if len(value) >= 2 && value[1] == ':' && isASCIILetter(value[0]) {
		return "", errors.New("path must be relative")
	}
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("path contains a control character")
		}
	}
	for _, segment := range strings.Split(value, "/") {
		if segment == "" || strings.HasPrefix(segment, ".") {
			return "", errors.New("path contains an empty or hidden segment")
		}
	}
	return value, nil
}

func normalizeHTMLPreviewDirectory(value string) (string, error) {
	if value == "" {
		return "", nil
	}
	return normalizeHTMLPreviewPath(value)
}

func isASCIILetter(value byte) bool {
	return value >= 'a' && value <= 'z' || value >= 'A' && value <= 'Z'
}

func isHTMLPreviewEntryPath(value string) bool {
	switch strings.ToLower(path.Ext(path.Base(value))) {
	case ".html", ".htm":
		return true
	default:
		return false
	}
}

func htmlPreviewPathInRoot(root, target string) bool {
	if root == "" {
		return true
	}
	return strings.HasPrefix(target, root+"/")
}

// htmlPreviewDirectoryCovers reports whether allowing root also covers dir.
func htmlPreviewDirectoryCovers(root, dir string) bool {
	if root == "" {
		return true
	}
	return dir == root || strings.HasPrefix(dir, root+"/")
}

func htmlPreviewGrantAllows(grant htmlPreviewGrant, target string) bool {
	if target == grant.entryPath {
		return true
	}
	// A root-level document only grants itself implicitly: sibling assets in
	// the worktree root need explicit folder approval like any other folder.
	if grant.root != "" && strings.HasPrefix(target, grant.root+"/") {
		return true
	}
	for _, root := range grant.authorizedRoots {
		if htmlPreviewPathInRoot(root, target) {
			return true
		}
	}
	return false
}

func buildHTMLPreviewURL(grantID, entryPath string) string {
	segments := strings.Split(entryPath, "/")
	for index := range segments {
		segments[index] = url.PathEscape(segments[index])
	}
	return "/v1/html-preview/" + url.PathEscape(grantID) + "/" + strings.Join(segments, "/")
}

var htmlPreviewTextTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".htm":         "text/html; charset=utf-8",
	".xhtml":       "application/xhtml+xml; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".cjs":         "text/javascript; charset=utf-8",
	".json":        "application/json; charset=utf-8",
	".map":         "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json",
	".txt":         "text/plain; charset=utf-8",
	".md":          "text/markdown; charset=utf-8",
	".csv":         "text/csv; charset=utf-8",
	".xml":         "application/xml; charset=utf-8",
	".svg":         "image/svg+xml",
}

var htmlPreviewBinaryTypes = map[string]string{
	".wasm":  "application/wasm",
	".woff":  "font/woff",
	".woff2": "font/woff2",
	".ttf":   "font/ttf",
	".otf":   "font/otf",
	".eot":   "application/vnd.ms-fontobject",
	".pdf":   "application/pdf",
}

func htmlPreviewContentType(value string) string {
	base := path.Base(value)
	ext := strings.ToLower(path.Ext(base))
	if ext == "" || ext == base {
		return "application/octet-stream"
	}
	if mimeType, ok := htmlPreviewTextTypes[ext]; ok {
		return mimeType
	}
	if kind := imagex.KindForPath(value); kind != "" {
		return imagex.MIME(kind)
	}
	if _, mimeType, ok := mediax.Lookup(value); ok {
		return mimeType
	}
	if mimeType, ok := htmlPreviewBinaryTypes[ext]; ok {
		return mimeType
	}
	return "application/octet-stream"
}

func htmlPreviewIsTextContentType(contentType string) bool {
	base := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	return strings.HasPrefix(base, "text/") ||
		base == "application/json" ||
		base == "application/manifest+json" ||
		base == "application/xml" ||
		base == "application/xhtml+xml" ||
		base == "image/svg+xml"
}

func htmlPreviewSizeLimit(contentType string) int64 {
	if htmlPreviewIsTextContentType(contentType) {
		return htmlPreviewMaxTextBytes
	}
	return htmlPreviewMaxBinaryBytes
}

type htmlPreviewGrantRequest struct {
	Path string `json:"path"`
}

func (s *Server) handleHTMLPreviewGrantCreate(w http.ResponseWriter, r *http.Request) {
	var body htmlPreviewGrantRequest
	if !s.decodeFileRequest(w, r, &body) {
		return
	}
	entryPath, err := normalizeHTMLPreviewPath(body.Path)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if !isHTMLPreviewEntryPath(entryPath) {
		writeAPIError(w, r, http.StatusUnsupportedMediaType, protocol.ErrUnsupportedMedia, "html preview is only available for HTML files")
		return
	}
	root := path.Dir(entryPath)
	if root == "." {
		root = ""
	}
	grant := s.htmlPreviews.mint(
		r.PathValue("hostId"),
		r.PathValue("worktreeId"),
		root,
		entryPath,
	)
	writeJSON(w, http.StatusOK, map[string]any{
		"grantId":         grant.id,
		"url":             buildHTMLPreviewURL(grant.id, grant.entryPath),
		"expiresAtMillis": grant.expiresAt.UnixMilli(),
	})
}

func (s *Server) handleHTMLPreviewGrantRevoke(w http.ResponseWriter, r *http.Request) {
	if !s.htmlPreviews.revoke(
		r.PathValue("grantId"),
		r.PathValue("hostId"),
		r.PathValue("worktreeId"),
	) {
		writeAPIError(w, r, http.StatusNotFound, "not_found", "preview grant not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleHTMLPreviewGrantRequests(w http.ResponseWriter, r *http.Request) {
	directories, ok := s.htmlPreviews.pendingDirectories(r.PathValue("grantId"))
	if !ok {
		writeAPIError(w, r, http.StatusNotFound, "not_found", "preview grant not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"directories": directories})
}

func (s *Server) handleHTMLPreviewGrantAuthorize(w http.ResponseWriter, r *http.Request) {
	var body htmlPreviewGrantRequest
	if !s.decodeFileRequest(w, r, &body) {
		return
	}
	directory, err := normalizeHTMLPreviewDirectory(body.Path)
	if err != nil {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, err.Error())
		return
	}
	if !s.htmlPreviews.authorizeDirectory(
		r.PathValue("grantId"),
		r.PathValue("hostId"),
		r.PathValue("worktreeId"),
		directory,
	) {
		writeAPIError(w, r, http.StatusNotFound, "not_found", "preview grant not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleHTMLPreviewFile(w http.ResponseWriter, r *http.Request) {
	grant, ok := s.htmlPreviews.lookup(r.PathValue("grantId"))
	if !ok {
		writeAPIError(w, r, http.StatusNotFound, "not_found", "preview not found")
		return
	}
	target, err := normalizeHTMLPreviewPath(r.PathValue("path"))
	if err != nil {
		writeAPIError(w, r, http.StatusNotFound, "not_found", "preview not found")
		return
	}
	conn, ok := s.hosts.Connection(grant.hostID)
	if !ok {
		writeAPIError(w, r, http.StatusServiceUnavailable, protocol.ErrHostOffline, "host is offline")
		return
	}
	var stat protocol.FileStatResult
	if err := s.callHost(r.Context(), conn, protocol.MethodFileStat, protocol.FileStatParams{
		WorktreeID: grant.worktreeID,
		Path:       target,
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
	if stat.ResolvedPath == "" {
		writeAPIError(w, r, http.StatusBadGateway, protocol.ErrHostUnsupported,
			"secure HTML previews require a newer host")
		return
	}
	resolved, err := normalizeHTMLPreviewPath(stat.ResolvedPath)
	if err != nil {
		// A contained symlink aimed at a hidden path is still outside policy.
		writeAPIError(w, r, http.StatusNotFound, "not_found", "preview not found")
		return
	}
	allowed, found := s.htmlPreviews.allowOrRequestDirectory(r.PathValue("grantId"), resolved)
	if !found {
		writeAPIError(w, r, http.StatusNotFound, "not_found", "preview not found")
		return
	}
	if !allowed {
		writeAPIError(w, r, http.StatusForbidden, htmlPreviewErrDirectoryRequired,
			"preview needs access to a folder")
		return
	}
	contentType := htmlPreviewContentType(resolved)
	if stat.Size > htmlPreviewSizeLimit(contentType) {
		writeAPIError(w, r, http.StatusRequestEntityTooLarge, protocol.ErrFileTooLarge, "file is too large to preview")
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")
	w.Header().Set("Content-Security-Policy", htmlPreviewContentSecurityPolicy)
	reader := &hostRangeReadSeeker{
		ctx:  r.Context(),
		size: stat.Size,
		etag: stat.ETag,
		fetch: func(ctx context.Context, offset, length int64) (protocol.FileRangeResult, error) {
			var result protocol.FileRangeResult
			err := s.callHost(ctx, conn, protocol.MethodFileRange, protocol.FileRangeParams{
				WorktreeID: grant.worktreeID, Path: resolved, Offset: offset, Length: length,
			}, &result, 20*time.Second)
			return result, err
		},
	}
	if shouldInjectHTMLPreviewBridge(r, contentType) {
		data, err := io.ReadAll(io.LimitReader(reader, stat.Size+1))
		if err != nil {
			writeMappedError(w, r, err)
			return
		}
		if int64(len(data)) != stat.Size {
			writeAPIError(w, r, http.StatusConflict, protocol.ErrFileChanged, "file changed while loading preview")
			return
		}
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(injectHTMLPreviewBridge(data)))
		return
	}
	// ServeContent supplies Range/If-Range/HEAD/416 semantics. Content-Type is
	// set above so it never sniffs bytes before the host size limit is checked.
	http.ServeContent(w, r, "", time.Time{}, reader)
}
