// Package imagex classifies and validates image files for previews.
//
// The extension allowlist here is mirrored by shared/client/image-kinds.ts.
// Keep the two tables in sync; both test suites pin the same formats.
package imagex

import (
	"encoding/binary"
	"path"
	"strings"
)

// MaxPreviewBytes bounds one decoded image preview. Four MiB becomes about
// 5.33 MiB as base64, which stays below protocol.MaxControlBytes (6 MiB).
const MaxPreviewBytes int64 = 4 << 20

// Kind is one supported image format.
type Kind string

const (
	SVG  Kind = "svg"
	PNG  Kind = "png"
	JPEG Kind = "jpeg"
	GIF  Kind = "gif"
	WebP Kind = "webp"
	AVIF Kind = "avif"
	BMP  Kind = "bmp"
	ICO  Kind = "ico"
)

var kindMIME = map[Kind]string{
	SVG:  "image/svg+xml",
	PNG:  "image/png",
	JPEG: "image/jpeg",
	GIF:  "image/gif",
	WebP: "image/webp",
	AVIF: "image/avif",
	BMP:  "image/bmp",
	ICO:  "image/x-icon",
}

var extensionKind = map[string]Kind{
	".svg":  SVG,
	".png":  PNG,
	".jpg":  JPEG,
	".jpeg": JPEG,
	".gif":  GIF,
	".webp": WebP,
	".avif": AVIF,
	".bmp":  BMP,
	".ico":  ICO,
}

// KindForPath returns the image kind for a worktree-relative path. Paths with
// no extension, bare extensions such as ".png", and unsupported extensions
// return an empty kind.
func KindForPath(value string) Kind {
	base := path.Base(value)
	ext := strings.ToLower(path.Ext(base))
	if ext == "" || ext == base {
		return ""
	}
	return extensionKind[ext]
}

// IsRaster reports whether the kind is a non-SVG image. SVG is recognized so
// callers can classify it, but raw SVG is never served by the preview API.
func IsRaster(kind Kind) bool {
	return kind != "" && kind != SVG
}

// MIME returns the media type served for a raster preview.
func MIME(kind Kind) string {
	return kindMIME[kind]
}

// NormalizeMIME lowercases a media type and strips any parameters.
func NormalizeMIME(value string) string {
	if index := strings.IndexByte(value, ';'); index >= 0 {
		value = value[:index]
	}
	return strings.ToLower(strings.TrimSpace(value))
}

// KindForMIME maps an inline chat image media type to its image kind. Only
// PNG, JPEG, WebP, and GIF are accepted from clipboard pastes.
func KindForMIME(value string) (Kind, bool) {
	switch NormalizeMIME(value) {
	case "image/png":
		return PNG, true
	case "image/jpeg":
		return JPEG, true
	case "image/webp":
		return WebP, true
	case "image/gif":
		return GIF, true
	default:
		return "", false
	}
}

// ExtensionForKind returns the canonical file extension used to store one
// inline chat image.
func ExtensionForKind(kind Kind) string {
	switch kind {
	case PNG:
		return ".png"
	case JPEG:
		return ".jpg"
	case WebP:
		return ".webp"
	case GIF:
		return ".gif"
	default:
		return ""
	}
}

// Validate checks the leading bytes of data against the kind's container
// signature. It does not decode the image. SVG is deliberately unsupported.
func Validate(kind Kind, data []byte) bool {
	switch kind {
	case PNG:
		return len(data) >= 8 &&
			data[0] == 0x89 && data[1] == 'P' && data[2] == 'N' && data[3] == 'G' &&
			data[4] == 0x0d && data[5] == 0x0a && data[6] == 0x1a && data[7] == 0x0a
	case JPEG:
		return len(data) >= 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff
	case GIF:
		return len(data) >= 6 &&
			(string(data[:6]) == "GIF87a" || string(data[:6]) == "GIF89a")
	case WebP:
		return len(data) >= 12 &&
			string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP"
	case AVIF:
		return validateAVIF(data)
	case BMP:
		return len(data) >= 2 && data[0] == 'B' && data[1] == 'M'
	case ICO:
		return len(data) >= 4 && data[0] == 0 && data[1] == 0 && data[2] == 1 && data[3] == 0
	default:
		return false
	}
}

// validateAVIF accepts an ISO-BMFF ftyp box whose major or compatible brand is
// avif or avis. The box is bounded by the supplied data; a malformed or
// truncated box is rejected.
func validateAVIF(data []byte) bool {
	if len(data) < 16 || string(data[4:8]) != "ftyp" {
		return false
	}
	size := int(binary.BigEndian.Uint32(data[:4]))
	if size < 16 {
		return false
	}
	if size > len(data) {
		return false
	}
	major := string(data[8:12])
	if major == "avif" || major == "avis" {
		return true
	}
	for offset := 16; offset+4 <= size; offset += 4 {
		brand := string(data[offset : offset+4])
		if brand == "avif" || brand == "avis" {
			return true
		}
	}
	return false
}
