//go:build darwin

package runtime

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// VerifyPlatformSignature enforces the fixed macOS code signature identity on
// executable runtime components. Development builds may opt out with
// ICODE_ALLOW_UNSIGNED_RUNTIME=1; release builds must not set it.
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
		if !needsDarwinSignature(name, target, info.Mode().Perm()) {
			continue
		}
		if err := verifyDarwinCodesign(target); err != nil {
			return fmt.Errorf("runtime: signature verification failed for %s: %w", name, err)
		}
	}
	return nil
}

func needsDarwinSignature(name, path string, mode os.FileMode) bool {
	if strings.HasPrefix(name, "bin/") || name == "node" || strings.HasPrefix(name, "node/") {
		return true
	}
	if filepath.Base(path) == "node" || strings.HasSuffix(path, ".dylib") {
		return true
	}
	return mode&0o111 != 0 && !strings.HasSuffix(path, ".mjs") && !strings.HasSuffix(path, ".js")
}

func verifyDarwinCodesign(path string) error {
	cmd := exec.Command("codesign", "--verify", "--deep", "--strict", "--verbose=2", path)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
	}
	info, err := exec.Command("codesign", "-dv", "--verbose=4", path).CombinedOutput()
	if err != nil {
		return err
	}
	// The fixed helper identifier is a release requirement.
	if !strings.Contains(string(info), "Identifier=dev.icode.runtime") &&
		!strings.Contains(string(info), "Identifier=dev.icode.app") {
		// Non-helper binaries (node) may have their upstream identifier; the
		// helper/daemon binaries and launcher must carry the frozen identity.
		base := filepath.Base(path)
		if base == "icode-sessiond" || base == "icode-runtime" || base == "icode-runtime-launcher" {
			return fmt.Errorf("frozen identifier missing (got: %s)", strings.TrimSpace(string(info)))
		}
	}
	return nil
}

// FreezeIdentityManifest is testable metadata for the fixed identity contract.
func FreezeIdentityManifest() string {
	data, _ := json.Marshal(map[string]string{
		"teamId":            "", // filled by release environment, validated in CI
		"helperIdentifier":  "dev.icode.runtime",
		"launchdLabel":      "dev.icode.runtime",
		"mainAppIdentifier": "dev.icode.app",
	})
	return string(data)
}
