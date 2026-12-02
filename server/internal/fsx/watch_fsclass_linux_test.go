//go:build linux

package fsx

import "testing"

func TestWatchAutoFallsBackForWSL(t *testing.T) {
	workspace, _ := newTestWorkspace(t, Options{WatchMode: WatchAuto})
	original := readMountInfo
	readMountInfo = func() ([]byte, error) {
		return []byte("36 25 0:32 / / rw - 9p drvfs rw\n"), nil
	}
	defer func() { readMountInfo = original }()

	sub, err := workspace.Watch(WatchOptions{Mode: WatchAuto})
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	if sub.Mode() != WatchPoll {
		t.Fatalf("Mode = %v, want poll", sub.Mode())
	}
	_ = sub.Close()
}
