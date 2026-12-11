package mediax

import "testing"

func TestLookup(t *testing.T) {
	accepted := []struct {
		path string
		kind Kind
		mime string
	}{
		{"song.mp3", Audio, "audio/mpeg"},
		{"song.MP3", Audio, "audio/mpeg"},
		{"audio/take.wav", Audio, "audio/wav"},
		{`audio\take.wav`, Audio, "audio/wav"},
		{"voice.m4a", Audio, "audio/mp4"},
		{"voice.aac", Audio, "audio/aac"},
		{"voice.ogg", Audio, "audio/ogg"},
		{"voice.oga", Audio, "audio/ogg"},
		{"voice.opus", Audio, "audio/ogg"},
		{"voice.flac", Audio, "audio/flac"},
		{"clip.mp4", Video, "video/mp4"},
		{"clip.M4V", Video, "video/mp4"},
		{"clip.mov", Video, "video/quicktime"},
		{"clip.webm", Video, "video/webm"},
	}
	for _, tc := range accepted {
		kind, mimeType, ok := Lookup(tc.path)
		if !ok || kind != tc.kind || mimeType != tc.mime {
			t.Errorf("Lookup(%q) = %q, %q, %v; want %q, %q, true",
				tc.path, kind, mimeType, ok, tc.kind, tc.mime)
		}
	}

	rejected := []string{
		"",
		"README.md",
		"clip.avi",
		"clip.mkv",
		"clip.mp4.bak",
		".mp3",
		"clip.",
		"audio",
		"cover.png",
		"doc.pdf",
	}
	for _, path := range rejected {
		if kind, mimeType, ok := Lookup(path); ok {
			t.Errorf("Lookup(%q) = %q, %q, true; want rejected", path, kind, mimeType)
		}
	}
}
