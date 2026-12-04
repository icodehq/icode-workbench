package workspace

import (
	"context"
	"os/exec"
	"strings"
	"testing"
)

func TestParseSSHHost(t *testing.T) {
	cases := []struct {
		input string
		host  string
		port  int
		ok    bool
	}{
		{"git@github.com:org/repo.git", "github.com", 22, true},
		{"ssh://git@example.com:2222/org/repo.git", "example.com", 2222, true},
		{"git+ssh://git@example.com/org/repo.git", "example.com", 22, true},
		{"https://example.com/repo", "", 0, false},
		{"git@github.com", "", 0, false},
	}
	for _, tc := range cases {
		host, port, err := parseSSHHost(tc.input)
		if tc.ok {
			if err != nil || host != tc.host || port != tc.port {
				t.Fatalf("%s => %q %d %v", tc.input, host, port, err)
			}
		} else if err == nil {
			t.Fatalf("%s unexpectedly parsed as %q %d", tc.input, host, port)
		}
	}
}

func TestSSHGenerateAndStatus(t *testing.T) {
	service, _ := newTestService(t)
	if _, err := exec.LookPath("ssh-keygen"); err != nil {
		t.Skip("ssh-keygen is unavailable")
	}
	attempt := "test-attempt"
	status, err := service.SSHStatus(context.Background(), "", attempt)
	if err != nil {
		t.Fatal(err)
	}
	if !status.SSHAvailable || !status.KeygenAvailable {
		t.Skip("ssh tools are unavailable")
	}
	if status.KeyExists {
		t.Fatalf("key unexpectedly exists: %+v", status)
	}
	result, err := service.SSHGenerate(context.Background(), "", attempt, true)
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "created" || !strings.HasPrefix(result.PublicKey, "ssh-ed25519") {
		t.Fatalf("generate = %+v", result)
	}
	after, err := service.SSHStatus(context.Background(), "", attempt)
	if err != nil {
		t.Fatal(err)
	}
	if !after.KeyExists || len(after.Keys) != 1 || after.Keys[0].Fingerprint == "" {
		t.Fatalf("status after generate = %+v", after)
	}
	options, err := service.sshCloneOptions(attempt)
	if err != nil {
		t.Fatal(err)
	}
	command := options.Env["GIT_SSH_COMMAND"]
	if !strings.Contains(command, "UserKnownHostsFile=") || !strings.Contains(command, "-i") {
		t.Fatalf("ssh command = %q", command)
	}
}
