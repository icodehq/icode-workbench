package provider

import (
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"strings"
)

// Env is the environment overlay for one launch. It is sensitive: values may
// contain API keys or inline provider JSON. The redacting methods are for
// diagnostics only; callers must never range-and-log the map.
type Env map[string]string

// Redacted returns the same keys with every value replaced.
func (e Env) Redacted() map[string]string {
	out := make(map[string]string, len(e))
	for key := range e {
		out[key] = redacted
	}
	return out
}

// String lists keys only.
func (e Env) String() string {
	return "env{" + strings.Join(e.keys(), ",") + "}"
}

// GoString covers %#v.
func (e Env) GoString() string { return e.String() }

// Format covers every fmt verb.
func (e Env) Format(f fmt.State, _ rune) {
	_, _ = io.WriteString(f, e.String())
}

// MarshalJSON redacts every value.
func (e Env) MarshalJSON() ([]byte, error) {
	return json.Marshal(e.Redacted())
}

func (e Env) keys() []string {
	keys := make([]string, 0, len(e))
	for key := range e {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// LaunchSpec is the materialized launch overlay. Env is sensitive; never log
// it. String/GoString/Format/JSON expose args and environment keys only.
type LaunchSpec struct {
	Args []string `json:"args"`
	Env  Env      `json:"env"`
}

// RedactedEnv returns a copy with every value replaced.
func (s LaunchSpec) RedactedEnv() map[string]string { return s.Env.Redacted() }

// String exposes args and environment keys only.
func (s LaunchSpec) String() string {
	return fmt.Sprintf("provider.LaunchSpec{Args:%v Env:%s}", s.Args, s.Env)
}

// GoString covers %#v.
func (s LaunchSpec) GoString() string { return s.String() }

// Format covers every fmt verb.
func (s LaunchSpec) Format(f fmt.State, _ rune) {
	_, _ = io.WriteString(f, s.String())
}

// MarshalJSON redacts every environment value.
func (s LaunchSpec) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Args []string          `json:"args"`
		Env  map[string]string `json:"env"`
	}{
		Args: s.Args,
		Env:  s.Env.Redacted(),
	})
}
