package protocol

import (
	"fmt"
	"strings"
	"testing"
)

func TestRepoCloneAuthRedactsFormatting(t *testing.T) {
	auth := RepoCloneAuth{Kind: "https", Username: "alice", Password: "super-secret-token"}
	for _, text := range []string{
		fmt.Sprintf("%v", auth),
		fmt.Sprintf("%+v", auth),
		fmt.Sprintf("%#v", auth),
		fmt.Sprintf("%s", auth),
		auth.String(),
	} {
		if strings.Contains(text, "super-secret-token") {
			t.Fatalf("formatted auth leaked the password: %q", text)
		}
	}
}
