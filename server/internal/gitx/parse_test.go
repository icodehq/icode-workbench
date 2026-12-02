package gitx

import (
	"errors"
	"strings"
	"testing"
)

func TestProgressAssembler(t *testing.T) {
	var events []Progress
	assembler := newProgressAssembler(func(progress Progress) { events = append(events, progress) })
	if err := assembler.Write([]byte("Receiving objects:  45% (45/100)\rCloning into '\xe4")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if err := assembler.Write([]byte("\xbd\xa0'\r")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if len(events) != 2 {
		t.Fatalf("events = %+v", events)
	}
	receiving := events[0]
	if receiving.Phase != "receiving" || receiving.Percent == nil || *receiving.Percent != 45 {
		t.Fatalf("receiving = %+v", receiving)
	}
	if receiving.ObjectsDone == nil || *receiving.ObjectsDone != 45 ||
		receiving.ObjectsTotal == nil || *receiving.ObjectsTotal != 100 {
		t.Fatalf("objects = %+v", receiving)
	}
	if events[1].Phase != "starting" || !strings.Contains(events[1].Detail, "你") {
		t.Fatalf("starting detail = %q", events[1].Detail)
	}

	var endless []Progress
	assembler = newProgressAssembler(func(progress Progress) { endless = append(endless, progress) })
	if err := assembler.Write([]byte(strings.Repeat("x", 9000))); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if err := assembler.Write([]byte("\rendless")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if len(endless) != 0 {
		t.Fatalf("endless line emitted %d events", len(endless))
	}
	if len(assembler.pending) > maxProgressPending {
		t.Fatalf("pending grew to %d", len(assembler.pending))
	}
}

func TestClassifyNetworkFailure(t *testing.T) {
	cmdErr := func(stderr string) error {
		return &CommandError{Class: ClassNetwork, Op: "push", ExitCode: 128, Stderr: stderr}
	}
	cases := []struct {
		err  error
		op   string
		want error
	}{
		{cmdErr("fatal: Authentication failed for 'https://example.com/r.git/'"), "push", ErrAuth},
		{cmdErr("Received HTTP code 407 from proxy after CONNECT"), "fetch", ErrProxy},
		{cmdErr("fatal: Not possible to fast-forward, aborting."), "pull", ErrDiverged},
		{cmdErr("! [rejected] main -> main (non-fast-forward)"), "push", ErrPushRejected},
		{cmdErr("fatal: Could not resolve host: example.com"), "fetch", ErrNetwork},
	}
	for _, tc := range cases {
		err := classifyNetworkFailure(tc.err, tc.op)
		if !errors.Is(err, tc.want) {
			t.Fatalf("classify(%q) = %v, want %v", tc.err.(*CommandError).Stderr, err, tc.want)
		}
	}
}
