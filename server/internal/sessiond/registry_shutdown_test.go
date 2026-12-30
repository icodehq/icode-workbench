package sessiond

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWriteRegistryDoesNotRecreateFileAfterShutdown(t *testing.T) {
	dir := t.TempDir()
	daemon, err := New(Options{
		HostDataDir: filepath.Join(dir, "host"),
		RuntimeRoot: filepath.Join(dir, "runtime"),
		SlotID:      "slot_test",
	})
	if err != nil {
		t.Fatal(err)
	}
	daemon.shutdown("test")
	if err := daemon.writeRegistry(); err != nil {
		t.Fatalf("writeRegistry after shutdown: %v", err)
	}
	if _, err := os.Stat(SlotRegistryPath(daemon.opts.HostDataDir, daemon.opts.SlotID)); !os.IsNotExist(err) {
		t.Fatalf("slot registry was recreated after shutdown: %v", err)
	}
}
