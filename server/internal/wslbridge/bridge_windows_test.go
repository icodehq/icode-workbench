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

func TestAPIProxyTarget(t *testing.T) {
	cases := []struct {
		url  string
		want string
	}{
		{"https://127.0.0.1:60916", "127.0.0.1:60916"},
		{"https://127.0.0.1", "127.0.0.1:443"},
		{"http://localhost:8787/prefix", "localhost:8787"},
	}
	for _, tc := range cases {
		got, err := apiProxyTarget(tc.url)
		if err != nil || got != tc.want {
			t.Fatalf("apiProxyTarget(%q) = %q, %v; want %q", tc.url, got, err, tc.want)
		}
	}
	if _, err := apiProxyTarget("not a url"); err == nil {
		t.Fatal("expected invalid URL error")
	}
}
