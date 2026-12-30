//go:build !windows && !darwin

package runtime

import (
	"fmt"
	"os"
)

// VerifyPlatformSignature verifies the payload signature on platforms without
// a native signing gate. Linux relies on the manifest SHA256 plus the
// electron-updater packager signature; callers that require an explicit
// platform gate can set ICODE_REQUIRE_RUNTIME_SIGNATURE=1.
func VerifyPlatformSignature(payloadDir string, manifest Manifest) error {
	if os.Getenv("ICODE_REQUIRE_RUNTIME_SIGNATURE") == "1" {
		return fmt.Errorf("runtime: platform signature verification is unavailable on this OS")
	}
	_ = payloadDir
	_ = manifest
	return nil
}
