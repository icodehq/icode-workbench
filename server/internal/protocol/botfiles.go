package protocol

// BotFileListParams lists one page of a directory inside a Bot's workspace.
// Path is relative to the Bot workspace root and empty for the root itself.
// The Bot's workspace path is resolved on the host from its Bot record, so
// clients never send an absolute path.
type BotFileListParams struct {
	BotID        string `json:"botId"`
	Path         string `json:"path,omitempty"`
	Offset       int    `json:"offset,omitempty"`
	Limit        int    `json:"limit,omitempty"`
	HideIgnored  bool   `json:"hideIgnored,omitempty"`
	HideDotfiles bool   `json:"hideDotfiles,omitempty"`
	Sort         string `json:"sort,omitempty"`
	Direction    string `json:"direction,omitempty"`
	Revision     string `json:"revision,omitempty"`
}

// BotFileReadParams reads one regular file inside a Bot's workspace. Path is
// relative to the Bot workspace root.
type BotFileReadParams struct {
	BotID string `json:"botId"`
	Path  string `json:"path"`
}

// BotFilePreviewParams reads one raster image inside a Bot's workspace as a
// bounded base64 preview.
type BotFilePreviewParams struct {
	BotID string `json:"botId"`
	Path  string `json:"path"`
}

// BotFileStatParams reads one path's metadata inside a Bot's workspace.
type BotFileStatParams struct {
	BotID string `json:"botId"`
	Path  string `json:"path"`
}

// BotFileRangeParams reads one bounded byte window inside a Bot's workspace.
type BotFileRangeParams struct {
	BotID  string `json:"botId"`
	Path   string `json:"path"`
	Offset int64  `json:"offset"`
	Length int64  `json:"length"`
}
