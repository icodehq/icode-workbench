package webui

import (
	"bytes"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

// Built reports whether the real Web bundle is embedded.
func Built() bool { return built }

// Handler returns the Web UI handler.
func Handler() http.Handler { return NewHandler(files, built, placeholderHTML) }

// NewHandler builds a handler for tests or alternate bundles.
func NewHandler(assets fs.FS, hasBundle bool, placeholder []byte) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		setSecurityHeaders(w)
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		clean := path.Clean("/" + r.URL.Path)
		if clean == "/v1" || strings.HasPrefix(clean, "/v1/") {
			http.NotFound(w, r)
			return
		}
		if !hasBundle {
			if isSPAPath(clean) {
				serveHTML(w, r, placeholder, false)
				return
			}
			http.NotFound(w, r)
			return
		}
		name := strings.TrimPrefix(clean, "/")
		if name == "" {
			name = "index.html"
		}
		if data, err := fs.ReadFile(assets, name); err == nil {
			serveAsset(w, r, name, data)
			return
		}
		if isSPAPath(clean) {
			if data, err := fs.ReadFile(assets, "index.html"); err == nil {
				serveHTML(w, r, data, true)
				return
			}
		}
		http.NotFound(w, r)
	})
}

func isSPAPath(value string) bool {
	return value == "/" || path.Ext(value) == ""
}

func serveHTML(w http.ResponseWriter, r *http.Request, data []byte, cache bool) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if cache {
		w.Header().Set("Cache-Control", "no-cache")
	} else {
		w.Header().Set("Cache-Control", "no-store")
	}
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(data))
}

// Browsers reject a manifest served as application/octet-stream, and the OS
// MIME tables do not consistently know .webmanifest, .mjs, or PDF.js assets.
var extraContentTypes = map[string]string{
	".webmanifest": "application/manifest+json",
	".mjs":         "text/javascript; charset=utf-8",
	".wasm":        "application/wasm",
	".bcmap":       "application/octet-stream",
	".pfb":         "application/octet-stream",
	".ttf":         "font/ttf",
	".icc":         "application/vnd.iccprofile",
}

func serveAsset(w http.ResponseWriter, r *http.Request, name string, data []byte) {
	ext := strings.ToLower(path.Ext(name))
	contentType, known := extraContentTypes[ext]
	if !known {
		contentType = mime.TypeByExtension(ext)
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}

func setSecurityHeaders(w http.ResponseWriter) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Content-Security-Policy",
		"default-src 'self'; style-src 'self' 'unsafe-inline'; "+
			"img-src 'self' data: blob: https:; font-src 'self' data: blob:; "+
			"media-src 'self' data: blob:; "+
			"script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; "+
			"connect-src 'self' ws: wss:; "+
			"object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'")
}
