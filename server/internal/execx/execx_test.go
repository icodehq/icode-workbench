package execx

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestValidateRequestRejectsInvalidInput(t *testing.T) {
	dir := t.TempDir()
	valid := Request{Dir: dir, Argv: []string{"echo", "hi"}}
	tests := []struct {
		name  string
		ctx   context.Context
		req   Request
		field string
	}{
		{"nil context", nil, valid, "ctx"},
		{"empty dir", context.Background(), Request{Argv: []string{"echo"}}, "Dir"},
		{"relative dir", context.Background(), Request{Dir: "relative", Argv: []string{"echo"}}, "Dir"},
		{"empty argv", context.Background(), Request{Dir: dir}, "Argv"},
		{"empty program", context.Background(), Request{Dir: dir, Argv: []string{""}}, "Argv[0]"},
		{"nul in argument", context.Background(), Request{Dir: dir, Argv: []string{"echo", "a\x00b"}}, "Argv[1]"},
		{"negative timeout", context.Background(), Request{Dir: dir, Argv: []string{"echo"}, Timeout: -time.Second}, "Timeout"},
		{"negative stdout budget", context.Background(), Request{Dir: dir, Argv: []string{"echo"}, StdoutBudget: -1}, "StdoutBudget"},
		{"negative stderr budget", context.Background(), Request{Dir: dir, Argv: []string{"echo"}, StderrBudget: -1}, "StderrBudget"},
		{"empty env key", context.Background(), Request{Dir: dir, Argv: []string{"echo"}, Env: map[string]string{"": "x"}}, `Env[""]`},
		{"env key with equals", context.Background(), Request{Dir: dir, Argv: []string{"echo"}, Env: map[string]string{"A=B": "x"}}, `Env["A=B"]`},
		{"nul env value", context.Background(), Request{Dir: dir, Argv: []string{"echo"}, Env: map[string]string{"A": "\x00"}}, `Env["A"]`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := validateRequest(tc.ctx, tc.req)
			if err == nil {
				t.Fatal("expected an error")
			}
			if !errors.Is(err, ErrInvalidRequest) {
				t.Fatalf("errors.Is(err, ErrInvalidRequest) = false for %v", err)
			}
			var invalidErr *InvalidRequestError
			if !errors.As(err, &invalidErr) {
				t.Fatalf("errors.As(err, *InvalidRequestError) = false for %v", err)
			}
			if invalidErr.Field != tc.field {
				t.Fatalf("field = %q, want %q", invalidErr.Field, tc.field)
			}
		})
	}
}

func TestValidateRequestAcceptsValidRequest(t *testing.T) {
	err := validateRequest(context.Background(), Request{
		Dir:          t.TempDir(),
		Argv:         []string{"echo", "hi"},
		Env:          map[string]string{"A": "1", "PATH": "/bin"},
		Timeout:      time.Second,
		StdoutBudget: 10,
		StderrBudget: 10,
	})
	if err != nil {
		t.Fatalf("validateRequest: %v", err)
	}
}

func TestNewLocalRejectsNegativeDefaults(t *testing.T) {
	for _, opts := range []Options{
		{DefaultTimeout: -time.Second},
		{DefaultStdoutBudget: -1},
		{DefaultStderrBudget: -1},
	} {
		if _, err := NewLocal(opts); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("NewLocal(%+v) error = %v, want ErrInvalidRequest", opts, err)
		}
	}
}

func TestNewLocalCopiesBaseEnv(t *testing.T) {
	base := []string{"A=1"}
	local, err := NewLocal(Options{BaseEnv: base})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	base[0] = "A=2"
	if local.baseEnv[0] != "A=1" {
		t.Fatalf("BaseEnv was not copied: %q", local.baseEnv[0])
	}
}

func TestNewLocalPreservesEmptyBaseEnv(t *testing.T) {
	local, err := NewLocal(Options{BaseEnv: []string{}})
	if err != nil {
		t.Fatalf("NewLocal: %v", err)
	}
	if local.baseEnv == nil {
		t.Fatal("an empty non-nil BaseEnv must not become nil (nil inherits os.Environ)")
	}
}

func TestErrorClassification(t *testing.T) {
	cause := errors.New("boom")
	cases := []struct {
		err    error
		target error
	}{
		{invalid("Dir", "bad"), ErrInvalidRequest},
		{&StartError{Path: "x", Err: cause}, ErrStart},
		{&TimeoutError{Timeout: time.Second}, ErrTimeout},
		{&CanceledError{Cause: context.Canceled}, ErrCanceled},
		{&InternalError{Err: cause}, ErrInternal},
	}
	for _, tc := range cases {
		if !errors.Is(tc.err, tc.target) {
			t.Fatalf("errors.Is(%v, %v) = false", tc.err, tc.target)
		}
	}
	if !errors.Is(&CanceledError{Cause: context.Canceled}, context.Canceled) {
		t.Fatal("CanceledError must unwrap to context.Canceled")
	}
	if !errors.Is(&TimeoutError{Cause: context.DeadlineExceeded}, context.DeadlineExceeded) {
		t.Fatal("TimeoutError must unwrap to context.DeadlineExceeded")
	}
	if !errors.Is(&StartError{Err: cause}, cause) {
		t.Fatal("StartError must unwrap to its cause")
	}
}

func TestFakeRecordsAndDelegates(t *testing.T) {
	want := Result{Stdout: "ok", ExitCode: 3}
	fake := &Fake{
		Handler: func(context.Context, Request) (Result, error) { return want, nil },
	}
	req := Request{
		Dir:   "/tmp",
		Argv:  []string{"git", "status"},
		Env:   map[string]string{"A": "1"},
		Stdin: []byte("in"),
	}
	got, err := fake.Run(context.Background(), req)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if got != want {
		t.Fatalf("Result = %+v, want %+v", got, want)
	}

	// Mutating the caller's request after Run must not change the record.
	req.Argv[0] = "changed"
	req.Env["A"] = "changed"
	req.Stdin[0] = 'X'

	requests := fake.Requests()
	if len(requests) != 1 {
		t.Fatalf("recorded %d requests, want 1", len(requests))
	}
	recorded := requests[0]
	if recorded.Argv[0] != "git" || recorded.Env["A"] != "1" || string(recorded.Stdin) != "in" {
		t.Fatalf("record was aliased by the caller: %+v", recorded)
	}

	// Mutating the returned copy must not change the record either.
	requests[0].Argv[0] = "mutated"
	if fake.Requests()[0].Argv[0] != "git" {
		t.Fatal("Requests returned an aliased record")
	}
}

func TestFakeNilHandler(t *testing.T) {
	fake := &Fake{}
	res, err := fake.Run(context.Background(), Request{})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res != (Result{}) {
		t.Fatalf("Result = %+v, want zero value", res)
	}
}
