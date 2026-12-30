//go:build windows

package runtime

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// VerifyPlatformSignature enforces Authenticode on signed release payloads.
// Development builds opt out with ICODE_ALLOW_UNSIGNED_RUNTIME=1.
func VerifyPlatformSignature(payloadDir string, manifest Manifest) error {
	if os.Getenv("ICODE_ALLOW_UNSIGNED_RUNTIME") == "1" {
		return nil
	}
	for name, component := range manifest.Components {
		target, err := SafeJoin(payloadDir, component.Path)
		if err != nil {
			return err
		}
		info, err := os.Stat(target)
		if err != nil {
			return err
		}
		if info.IsDir() || !(strings.HasSuffix(strings.ToLower(target), ".exe") || strings.HasPrefix(name, "bin/")) {
			continue
		}
		script := fmt.Sprintf(`$s = Get-AuthenticodeSignature -LiteralPath '%s'; if ($s.Status -ne 'Valid') { exit 1 }`,
			strings.ReplaceAll(target, "'", "''"))
		cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
		out, err := cmd.CombinedOutput()
		if err != nil {
			return fmt.Errorf("runtime: authenticode verification failed for %s: %v %s", name, err, strings.TrimSpace(string(out)))
		}
	}
	return nil
}
