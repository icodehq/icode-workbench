//go:build windows

package wslbridge

import "testing"

func TestNodePathFromLoginOutput(t *testing.T) {
	output := "This message is shown once a day.\r\n/home/olive/.nvm/versions/node/v24.15.0/bin/node\r\n"
	if got := nodePathFromLoginOutput(output); got != "/home/olive/.nvm/versions/node/v24.15.0/bin/node" {
		t.Fatalf("node path = %q", got)
	}
	if got := nodePathFromLoginOutput("no node here\n"); got != "" {
		t.Fatalf("missing node = %q", got)
	}
	if got := nodePathFromLoginOutput("/usr/local/bin/nodejs\n"); got != "/usr/local/bin/nodejs" {
		t.Fatalf("nodejs path = %q", got)
	}
}
