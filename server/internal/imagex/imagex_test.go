package imagex

import (
	"encoding/binary"
	"testing"
)

func TestKindForPath(t *testing.T) {
	tests := []struct {
		path string
		want Kind
	}{
		{"logo.svg", SVG},
		{"dir/photo.PNG", PNG},
		{"photo.jpg", JPEG},
		{"photo.jpeg", JPEG},
		{"anim.gif", GIF},
		{"photo.webp", WebP},
		{"photo.avif", AVIF},
		{"icon.bmp", BMP},
		{"favicon.ico", ICO},
		{"README.md", ""},
		{"no-extension", ""},
		{".png", ""},
		{"dir/.jpg", ""},
		{"photo.svgz", ""},
	}
	for _, test := range tests {
		if got := KindForPath(test.path); got != test.want {
			t.Errorf("KindForPath(%q) = %q, want %q", test.path, got, test.want)
		}
	}
}

func TestMIME(t *testing.T) {
	tests := map[Kind]string{
		SVG:  "image/svg+xml",
		PNG:  "image/png",
		JPEG: "image/jpeg",
		GIF:  "image/gif",
		WebP: "image/webp",
		AVIF: "image/avif",
		BMP:  "image/bmp",
		ICO:  "image/x-icon",
		"":   "",
	}
	for kind, want := range tests {
		if got := MIME(kind); got != want {
			t.Errorf("MIME(%q) = %q, want %q", kind, got, want)
		}
	}
}

func TestIsRaster(t *testing.T) {
	for _, kind := range []Kind{PNG, JPEG, GIF, WebP, AVIF, BMP, ICO} {
		if !IsRaster(kind) {
			t.Errorf("IsRaster(%q) = false", kind)
		}
	}
	for _, kind := range []Kind{SVG, ""} {
		if IsRaster(kind) {
			t.Errorf("IsRaster(%q) = true", kind)
		}
	}
}

func TestValidate(t *testing.T) {
	avif := make([]byte, 24)
	binary.BigEndian.PutUint32(avif[:4], uint32(len(avif)))
	copy(avif[4:8], "ftyp")
	copy(avif[8:12], "mif1")
	copy(avif[16:20], "avif")

	avifMajor := make([]byte, 20)
	binary.BigEndian.PutUint32(avifMajor[:4], uint32(len(avifMajor)))
	copy(avifMajor[4:8], "ftyp")
	copy(avifMajor[8:12], "avis")

	tests := []struct {
		name string
		kind Kind
		data []byte
		want bool
	}{
		{"png", PNG, []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}, true},
		{"jpeg", JPEG, []byte{0xff, 0xd8, 0xff, 0xe0}, true},
		{"gif87", GIF, []byte("GIF87a"), true},
		{"gif89", GIF, []byte("GIF89a"), true},
		{"webp", WebP, []byte("RIFF\x00\x00\x00\x00WEBP"), true},
		{"avif-compatible", AVIF, avif, true},
		{"avif-major", AVIF, avifMajor, true},
		{"bmp", BMP, []byte("BM"), true},
		{"ico", ICO, []byte{0, 0, 1, 0}, true},
		{"svg-never-raw", SVG, []byte("<svg/>"), false},
		{"mismatch", PNG, []byte{0xff, 0xd8, 0xff}, false},
		{"truncated-png", PNG, []byte{0x89, 'P', 'N'}, false},
		{"bad-avif-box", AVIF, []byte("\x00\x00\x00\x08ftyp"), false},
		{"truncated-avif", AVIF, avif[:12], false},
		{"unknown", Kind("tiff"), []byte("II*\x00"), false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := Validate(test.kind, test.data); got != test.want {
				t.Errorf("Validate(%q) = %v, want %v", test.kind, got, test.want)
			}
		})
	}
}

func TestKindForMIMEAndExtension(t *testing.T) {
	tests := []struct {
		mime string
		kind Kind
		ok   bool
	}{
		{"image/png", PNG, true},
		{" IMAGE/JPEG; charset=binary", JPEG, true},
		{"image/webp", WebP, true},
		{"image/gif", GIF, true},
		{"image/svg+xml", "", false},
		{"image/avif", "", false},
		{"text/plain", "", false},
		{"", "", false},
	}
	for _, test := range tests {
		kind, ok := KindForMIME(test.mime)
		if kind != test.kind || ok != test.ok {
			t.Errorf("KindForMIME(%q) = %q, %v, want %q, %v", test.mime, kind, ok, test.kind, test.ok)
		}
	}
	if NormalizeMIME(" Image/PNG ; q=1 ") != "image/png" {
		t.Errorf("NormalizeMIME = %q", NormalizeMIME(" Image/PNG ; q=1 "))
	}
	for kind, want := range map[Kind]string{PNG: ".png", JPEG: ".jpg", WebP: ".webp", GIF: ".gif", SVG: ""} {
		if got := ExtensionForKind(kind); got != want {
			t.Errorf("ExtensionForKind(%q) = %q, want %q", kind, got, want)
		}
	}
}
