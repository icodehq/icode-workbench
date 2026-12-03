package harness

import (
	"errors"
	"reflect"
	"testing"
)

func TestResumePlan(t *testing.T) {
	tests := []struct {
		name    string
		def     Definition
		token   string
		want    []string
		resumes bool
	}{
		{
			name:    "token expands",
			def:     Definition{ResumeArgs: []string{"--resume", "$TOKEN"}},
			token:   "abc",
			want:    []string{"--resume", "abc"},
			resumes: true,
		},
		{
			name:    "token expands inline",
			def:     Definition{ResumeArgs: []string{"--resume=$TOKEN"}},
			token:   "abc",
			want:    []string{"--resume=abc"},
			resumes: true,
		},
		{
			name:    "token is literal",
			def:     Definition{ResumeArgs: []string{"--resume", "$TOKEN"}},
			token:   "a$ b'c",
			want:    []string{"--resume", "a$ b'c"},
			resumes: true,
		},
		{
			name:    "fallback without token",
			def:     Definition{ResumeArgs: []string{"resume", "$TOKEN"}, FallbackArgs: []string{"resume", "--last"}},
			want:    []string{"resume", "--last"},
			resumes: true,
		},
		{
			name:    "token recipe without fallback and no token",
			def:     Definition{ResumeArgs: []string{"--resume", "$TOKEN"}},
			want:    nil,
			resumes: false,
		},
		{
			name:    "no recipe",
			def:     Definition{},
			token:   "abc",
			want:    nil,
			resumes: false,
		},
		{
			name:    "fallback without token args",
			def:     Definition{FallbackArgs: []string{"--continue"}},
			want:    []string{"--continue"},
			resumes: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, resumes := tc.def.ResumePlan(tc.token)
			if resumes != tc.resumes {
				t.Fatalf("resumes = %v, want %v", resumes, tc.resumes)
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("args = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestCreatePlan(t *testing.T) {
	def, ok := Lookup("pi")
	if !ok {
		t.Fatal("pi missing")
	}
	if !def.AssignsResumeToken || def.SessionDirEnv != "PI_CODING_AGENT_SESSION_DIR" {
		t.Fatalf("pi definition = %+v", def)
	}
	args, err := def.CreatePlan("cnv_123")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"--session-id", "cnv_123"}
	if !reflect.DeepEqual(args, want) {
		t.Fatalf("CreatePlan = %v, want %v", args, want)
	}
	if _, err := def.CreatePlan(""); !errors.Is(err, ErrCreateToken) {
		t.Fatalf("empty token = %v", err)
	}
	resume, _ := def.ResumePlan("cnv_123")
	if !reflect.DeepEqual(resume, []string{"--session", "cnv_123"}) {
		t.Fatalf("ResumePlan = %v", resume)
	}
}

func TestResumePlanDoesNotAliasDefinition(t *testing.T) {
	def := Definition{
		ResumeArgs:   []string{"--resume", "$TOKEN"},
		FallbackArgs: []string{"--continue"},
	}
	args, _ := def.ResumePlan("abc")
	args[0] = "mutated"
	if def.ResumeArgs[0] != "--resume" {
		t.Errorf("ResumeArgs mutated through ResumePlan: %v", def.ResumeArgs)
	}

	fallback, _ := def.ResumePlan("")
	fallback[0] = "mutated"
	if def.FallbackArgs[0] != "--continue" {
		t.Errorf("FallbackArgs mutated through ResumePlan: %v", def.FallbackArgs)
	}
}
