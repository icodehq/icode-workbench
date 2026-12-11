// Package mediax classifies audio and video files for range-streamed previews.
//
// The extension allowlist here is mirrored by shared/client/media-kinds.ts.
// Keep the two tables in sync; both test suites pin the same formats.
package mediax

import "strings"

// Kind is one supported media family.
type Kind string

const (
	Audio Kind = "audio"
	Video Kind = "video"
)

var mimeByExtension = map[string]string{
	".mp3":  "audio/mpeg",
	".wav":  "audio/wav",
	".m4a":  "audio/mp4",
	".aac":  "audio/aac",
	".ogg":  "audio/ogg",
	".oga":  "audio/ogg",
	".flac": "audio/flac",
	".opus": "audio/ogg",
	".mp4":  "video/mp4",
	".m4v":  "video/mp4",
	".mov":  "video/quicktime",
	".webm": "video/webm",
}

// Lookup returns the media family and MIME type for a worktree-relative path.
// The extension is taken from the basename and compared case-insensitively.
// Paths with no extension, bare extensions, and unsupported extensions return
// ok=false.
func Lookup(value string) (Kind, string, bool) {
	base := value
	if slash := strings.LastIndexAny(base, `/\`); slash >= 0 {
		base = base[slash+1:]
	}
	dot := strings.LastIndexByte(base, '.')
	if dot <= 0 || dot == len(base)-1 {
		return "", "", false
	}
	mimeType, ok := mimeByExtension[strings.ToLower(base[dot:])]
	if !ok {
		return "", "", false
	}
	if strings.HasPrefix(mimeType, "audio/") {
		return Audio, mimeType, true
	}
	return Video, mimeType, true
}
