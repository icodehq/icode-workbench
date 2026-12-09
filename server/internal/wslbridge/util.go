package wslbridge

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
)

var unsafeDistroChars = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

var profileScopePattern = regexp.MustCompile(`^[0-9a-f]{12}$`)

// resolveProfileScope returns the legacy profile scope used under
// ~/.icode/host and ~/.icode/worktrees. It is sha256(resolve(profileDir))'s
// first 12 hex characters, matching the old Electron app's profileSocketScope.
func resolveProfileScope(scope, profileDir string) (string, error) {
	if requested := strings.TrimSpace(scope); requested != "" {
		if !profileScopePattern.MatchString(requested) {
			return "", fmt.Errorf("wslbridge: invalid profile scope %q", requested)
		}
		return requested, nil
	}
	dir := strings.TrimSpace(profileDir)
	if dir == "" {
		return "", fmt.Errorf("wslbridge: --scope or --profile-dir is required")
	}
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(absolute))
	return hex.EncodeToString(sum[:])[:12], nil
}

func safeDistroName(name string) string {
	base := strings.Trim(unsafeDistroChars.ReplaceAllString(name, "_"), "._-")
	if base == "" {
		base = "distro"
	}
	if len(base) > 40 {
		base = base[:40]
	}
	sum := sha256.Sum256([]byte(name))
	return base + "-" + hex.EncodeToString(sum[:4])
}

func displayName(distro string) string {
	name := strings.TrimSpace(distro) + " (WSL)"
	if len(name) > 80 {
		name = name[:80]
	}
	return name
}

func decodeWSLUTF16(data []byte) string {
	if len(data) >= 2 && data[0] == 0xff && data[1] == 0xfe {
		data = data[2:]
	}
	if len(data)%2 != 0 {
		data = data[:len(data)-1]
	}
	units := make([]uint16, 0, len(data)/2)
	for i := 0; i < len(data); i += 2 {
		units = append(units, binary.LittleEndian.Uint16(data[i:i+2]))
	}
	return string(utf16.Decode(units))
}

// decodeWSLOutput handles both UTF-16LE and UTF-8 output from wsl.exe. List
// commands are historically UTF-16LE even when piped; later versions may use
// UTF-8.
func decodeWSLOutput(data []byte) string {
	if len(data) >= 2 && data[0] == 0xff && data[1] == 0xfe {
		return decodeWSLUTF16(data)
	}
	if len(data) >= 2 && len(data)%2 == 0 {
		utf16Like := true
		for i := 1; i < len(data); i += 2 {
			if data[i] != 0 {
				utf16Like = false
				break
			}
		}
		if utf16Like {
			return decodeWSLUTF16(data)
		}
	}
	return string(data)
}

// parseDistroTable parses the `wsl.exe -l -v` table. The distro name can
// contain spaces, so the last two fields are treated as state and version.
func parseDistroTable(text string) (names []string, defaultName string) {
	seen := make(map[string]struct{})
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if line == "" || strings.HasPrefix(strings.ToUpper(line), "NAME") {
			continue
		}
		isDefault := strings.HasPrefix(line, "*")
		if isDefault {
			line = strings.TrimSpace(strings.TrimPrefix(line, "*"))
		}
		fields := strings.Fields(line)
		if len(fields) < 3 {
			continue
		}
		name := strings.Join(fields[:len(fields)-2], " ")
		if name == "" {
			continue
		}
		if _, ok := seen[name]; ok {
			continue
		}
		seen[name] = struct{}{}
		names = append(names, name)
		if isDefault && defaultName == "" {
			defaultName = name
		}
	}
	return names, defaultName
}

func parseDistroList(text string) []string {
	var names []string
	seen := make(map[string]struct{})
	for _, raw := range strings.Split(text, "\n") {
		name := strings.TrimSpace(strings.TrimSuffix(raw, "\r"))
		if name == "" {
			continue
		}
		if _, ok := seen[name]; ok {
			continue
		}
		seen[name] = struct{}{}
		names = append(names, name)
	}
	return names
}

func mapArch(value string) (string, error) {
	switch strings.TrimSpace(value) {
	case "x86_64", "amd64":
		return "amd64", nil
	case "aarch64", "arm64":
		return "arm64", nil
	default:
		return "", fmt.Errorf("wslbridge: unsupported guest architecture %q", strings.TrimSpace(value))
	}
}

func guestBinaryName(arch string) string {
	return "icodelet-linux-" + arch
}

func parseReady(line string) (int, error) {
	line = strings.TrimSpace(line)
	if !strings.HasPrefix(line, "READY ") {
		return 0, fmt.Errorf("wslbridge: not a ready line")
	}
	port, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "READY ")))
	if err != nil || port <= 0 || port > 65535 {
		return 0, fmt.Errorf("wslbridge: invalid bridge port")
	}
	return port, nil
}
