package wslbridge

import (
	"testing"
	"unicode/utf16"
)

func TestParseDistroTable(t *testing.T) {
	names, defaultName := parseDistroTable("  NAME            STATE           VERSION\n* Ubuntu 22.04    Running         2\n  Debian          Stopped         2\n")
	if defaultName != "Ubuntu 22.04" {
		t.Fatalf("default = %q", defaultName)
	}
	if len(names) != 2 || names[0] != "Ubuntu 22.04" || names[1] != "Debian" {
		t.Fatalf("names = %#v", names)
	}
}

func TestParseDistroList(t *testing.T) {
	names := parseDistroList("Ubuntu\nDebian\nUbuntu\n")
	if len(names) != 2 || names[0] != "Ubuntu" || names[1] != "Debian" {
		t.Fatalf("names = %#v", names)
	}
}

func TestDecodeWSLUTF16(t *testing.T) {
	units := utf16.Encode([]rune("Ubuntu"))
	data := []byte{0xff, 0xfe}
	for _, unit := range units {
		data = append(data, byte(unit), byte(unit>>8))
	}
	if got := decodeWSLUTF16(data); got != "Ubuntu" {
		t.Fatalf("decode = %q", got)
	}
}

func TestDecodeWSLOutput(t *testing.T) {
	if got := decodeWSLOutput([]byte("Ubuntu\n")); got != "Ubuntu\n" {
		t.Fatalf("utf-8 decode = %q", got)
	}
	units := utf16.Encode([]rune("Ubuntu\n"))
	data := []byte{0xff, 0xfe}
	for _, unit := range units {
		data = append(data, byte(unit), byte(unit>>8))
	}
	if got := decodeWSLOutput(data); got != "Ubuntu\n" {
		t.Fatalf("utf-16 decode = %q", got)
	}
}

func TestMapArch(t *testing.T) {
	for input, want := range map[string]string{
		"x86_64":  "amd64",
		"amd64":   "amd64",
		"aarch64": "arm64",
		"arm64":   "arm64",
	} {
		got, err := mapArch(input)
		if err != nil || got != want {
			t.Fatalf("mapArch(%q) = %q, %v", input, got, err)
		}
	}
	if _, err := mapArch("i686"); err == nil {
		t.Fatal("i686 accepted")
	}
}

func TestParseReady(t *testing.T) {
	port, err := parseReady("READY 43210\r")
	if err != nil || port != 43210 {
		t.Fatalf("parseReady = %d, %v", port, err)
	}
	for _, line := range []string{"", "READY 0", "READY nope", "hello"} {
		if _, err := parseReady(line); err == nil {
			t.Fatalf("%q accepted", line)
		}
	}
}

func TestResolveProfileScope(t *testing.T) {
	scope, err := resolveProfileScope("f0914a6e1c8e", "")
	if err != nil || scope != "f0914a6e1c8e" {
		t.Fatalf("explicit scope = %q, %v", scope, err)
	}
	if _, err := resolveProfileScope("not-a-scope", ""); err == nil {
		t.Fatal("invalid scope accepted")
	}
	if _, err := resolveProfileScope("", ""); err == nil {
		t.Fatal("empty scope and profile dir accepted")
	}
	derived, err := resolveProfileScope("", "/home/u/.config/iCode")
	if err != nil {
		t.Fatal(err)
	}
	if len(derived) != 12 || !profileScopePattern.MatchString(derived) {
		t.Fatalf("derived scope = %q", derived)
	}
}

func TestSafeDistroName(t *testing.T) {
	first := safeDistroName("Ubuntu 22.04")
	second := safeDistroName("Ubuntu 22.04")
	if first != second {
		t.Fatalf("safeDistroName is not deterministic: %q %q", first, second)
	}
	if first == safeDistroName("Ubuntu") {
		t.Fatal("different distros share a data dir")
	}
}
