package api

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"net/http"
	"sync"
)

// mobileShellHTML is the single-file host-delivered workbench shell
// (Changes, Files, Terminal). Build it with `pnpm run build:mobile-shell` in
// desktop/renderer, which writes this file. The shell is served only to
// paired mobile devices over the mobile listener.
//
//go:embed mobile-shell.html
var mobileShellHTML []byte

const mobileShellVersion = 1

var mobileShellHash = sync.OnceValue(func() string {
	sum := sha256.Sum256(mobileShellHTML)
	return hex.EncodeToString(sum[:16])
})

func (s *Server) handleMobileShell(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"version": mobileShellVersion,
		"hash":    mobileShellHash(),
		"html":    string(mobileShellHTML),
	})
}
