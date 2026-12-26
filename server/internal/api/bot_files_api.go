package api

import (
	"bytes"
	"net/http"
	"strconv"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/imagex"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func (s *Server) handleBotFileList(w http.ResponseWriter, r *http.Request) {
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	params := protocol.BotFileListParams{
		BotID: r.PathValue("botId"),
		Path:  query.Get("path"),
	}
	for name, target := range map[string]*bool{
		"hideIgnored":  &params.HideIgnored,
		"hideDotfiles": &params.HideDotfiles,
	} {
		raw := query.Get(name)
		if raw == "" {
			continue
		}
		value, err := strconv.ParseBool(raw)
		if err != nil {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid "+name)
			return
		}
		*target = value
	}
	params.Revision = query.Get("revision")
	switch sort := query.Get("sort"); sort {
	case "", "name", "type", "modified":
		params.Sort = sort
	default:
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid sort")
		return
	}
	switch direction := query.Get("direction"); direction {
	case "", "asc", "desc":
		params.Direction = direction
	default:
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid direction")
		return
	}
	for name, target := range map[string]*int{
		"offset": &params.Offset,
		"limit":  &params.Limit,
	} {
		raw := query.Get(name)
		if raw == "" {
			continue
		}
		value, err := strconv.Atoi(raw)
		if err != nil || value < 0 {
			writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "invalid "+name)
			return
		}
		*target = value
	}
	var result protocol.FileListing
	if err := s.callHost(r.Context(), conn, protocol.MethodBotFileList, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleBotFileRead(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.BotFileReadParams{BotID: r.PathValue("botId"), Path: path}
	var result protocol.FileContent
	if err := s.callHost(r.Context(), conn, protocol.MethodBotFileRead, params, &result, 15*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleBotFilePreview(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Query().Get("path")
	if path == "" {
		writeAPIError(w, r, http.StatusBadRequest, protocol.ErrInvalidRequest, "path is required")
		return
	}
	kind := imagex.KindForPath(path)
	if !imagex.IsRaster(kind) {
		writeAPIError(w, r, http.StatusUnsupportedMediaType, protocol.ErrUnsupportedMedia, "unsupported image type")
		return
	}
	conn, ok := s.hostConn(w, r)
	if !ok {
		return
	}
	params := protocol.BotFilePreviewParams{BotID: r.PathValue("botId"), Path: path}
	var result protocol.FilePreviewResult
	if err := s.callHost(r.Context(), conn, protocol.MethodBotFilePreview, params, &result, 20*time.Second); err != nil {
		writeMappedError(w, r, err)
		return
	}
	data, err := protocol.DecodeBase64(result.DataB64, int(imagex.MaxPreviewBytes))
	if err != nil {
		writeAPIError(w, r, http.StatusBadGateway, protocol.ErrInternal, "host returned an invalid image preview")
		return
	}
	w.Header().Set("Content-Type", imagex.MIME(kind))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=0, must-revalidate")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if result.ETag != "" {
		w.Header().Set("ETag", strconv.Quote(result.ETag))
	}
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}
