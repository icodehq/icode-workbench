package execx

import (
	"reflect"
	"testing"
)

func TestMergeEnvCaseSensitive(t *testing.T) {
	got := mergeEnv([]string{"A=1", "B=2"}, map[string]string{"B": "3", "C": "4", "a": "5"}, false)
	want := []string{"A=1", "B=3", "C=4", "a=5"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("mergeEnv = %q, want %q", got, want)
	}
}

func TestMergeEnvWindowsCaseInsensitive(t *testing.T) {
	got := mergeEnv([]string{`Path=C:\one`, "B=2"}, map[string]string{"PATH": `C:\two`}, true)
	want := []string{`PATH=C:\two`, "B=2"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("mergeEnv = %q, want %q", got, want)
	}
}

func TestMergeEnvDuplicateBaseKeys(t *testing.T) {
	got := mergeEnv([]string{"A=1", "B=2", "A=3"}, nil, false)
	want := []string{"A=3", "B=2"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("mergeEnv = %q, want %q", got, want)
	}
}

func TestMergeEnvKeepsMalformedEntries(t *testing.T) {
	got := mergeEnv([]string{"NOEQUALS", "A=1"}, nil, false)
	want := []string{"NOEQUALS", "A=1"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("mergeEnv = %q, want %q", got, want)
	}
}

func TestMergeEnvIgnoresInvalidOverrideKeys(t *testing.T) {
	got := mergeEnv(nil, map[string]string{"": "x", "A=B": "y", "OK": "1"}, false)
	want := []string{"OK=1"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("mergeEnv = %q, want %q", got, want)
	}
}

func TestMergeEnvEmptyOverrides(t *testing.T) {
	got := mergeEnv([]string{"A=1"}, nil, false)
	want := []string{"A=1"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("mergeEnv = %q, want %q", got, want)
	}
}

func TestLookupEnv(t *testing.T) {
	env := []string{"A=1", "B=2", "A=3"}
	if value, ok := lookupEnv(env, "A", false); !ok || value != "3" {
		t.Fatalf("lookupEnv(A) = %q, %v; want %q, true", value, ok, "3")
	}
	if _, ok := lookupEnv(env, "a", false); ok {
		t.Fatal("case-sensitive lookup matched a differently-cased key")
	}
	if value, ok := lookupEnv([]string{"Path=x"}, "PATH", true); !ok || value != "x" {
		t.Fatalf("case-insensitive lookup = %q, %v; want %q, true", value, ok, "x")
	}
	if _, ok := lookupEnv([]string{"NOEQUALS"}, "NOEQUALS", false); ok {
		t.Fatal("an entry without '=' must not be found")
	}
	if value, ok := lookupEnv([]string{"EMPTY="}, "EMPTY", false); !ok || value != "" {
		t.Fatalf("empty value lookup = %q, %v; want %q, true", value, ok, "")
	}
}

func TestApplyUnsetEnv(t *testing.T) {
	got := applyUnsetEnv([]string{"A=1", "B=2", "A=3"}, []string{"A"}, false)
	want := []string{"B=2"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("applyUnsetEnv = %q, want %q", got, want)
	}

	got = applyUnsetEnv([]string{"Path=x", "B=2"}, []string{"PATH"}, true)
	want = []string{"B=2"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("case-insensitive applyUnsetEnv = %q, want %q", got, want)
	}

	env := []string{"A=1"}
	if got := applyUnsetEnv(env, nil, false); !reflect.DeepEqual(got, env) {
		t.Fatalf("nil unset list changed env: %q", got)
	}
}
