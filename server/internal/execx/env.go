package execx

import (
	"runtime"
	"sort"
	"strings"
)

// MergeEnv overlays overrides on base and returns a new environment slice.
//
// Base order is preserved. A duplicate base key keeps its first position with
// the last value. Overrides replace matching keys in place; new keys are
// appended in sorted order so the result is deterministic. On Windows keys
// compare case-insensitively and the override's spelling is used. Entries
// without '=' are passed through untouched; overrides with an invalid key
// (empty, containing '=' or NUL) are ignored.
func MergeEnv(base []string, overrides map[string]string) []string {
	return mergeEnv(base, overrides, runtime.GOOS == "windows")
}

// LookupEnv returns the value of key in env. The last occurrence wins. On
// Windows keys compare case-insensitively.
func LookupEnv(env []string, key string) (string, bool) {
	return lookupEnv(env, key, runtime.GOOS == "windows")
}

func mergeEnv(base []string, overrides map[string]string, caseInsensitive bool) []string {
	keyOf := func(name string) string {
		if caseInsensitive {
			return strings.ToUpper(name)
		}
		return name
	}
	out := make([]string, 0, len(base)+len(overrides))
	index := make(map[string]int, len(base)+len(overrides))
	for _, entry := range base {
		name, value, ok := strings.Cut(entry, "=")
		if !ok {
			// Not a KEY=VALUE entry; keep it verbatim and unindexed.
			out = append(out, entry)
			continue
		}
		key := keyOf(name)
		if pos, seen := index[key]; seen {
			out[pos] = name + "=" + value
			continue
		}
		index[key] = len(out)
		out = append(out, name+"="+value)
	}

	names := make([]string, 0, len(overrides))
	for name := range overrides {
		if validEnvKey(name) {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	for _, name := range names {
		entry := name + "=" + overrides[name]
		key := keyOf(name)
		if pos, seen := index[key]; seen {
			out[pos] = entry
			continue
		}
		index[key] = len(out)
		out = append(out, entry)
	}
	return out
}

func lookupEnv(env []string, key string, caseInsensitive bool) (string, bool) {
	for i := len(env) - 1; i >= 0; i-- {
		name, value, ok := strings.Cut(env[i], "=")
		if !ok {
			continue
		}
		if envKeysEqual(name, key, caseInsensitive) {
			return value, true
		}
	}
	return "", false
}

func envKeysEqual(a, b string, caseInsensitive bool) bool {
	if caseInsensitive {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// applyUnsetEnv removes the named variables from env. env must be a freshly
// built slice (as returned by mergeEnv); it is filtered in place.
func applyUnsetEnv(env []string, names []string, caseInsensitive bool) []string {
	if len(names) == 0 {
		return env
	}
	out := env[:0]
	for _, entry := range env {
		name, _, ok := strings.Cut(entry, "=")
		if ok && envNameMatchesAny(name, names, caseInsensitive) {
			continue
		}
		out = append(out, entry)
	}
	return out
}

func envNameMatchesAny(name string, names []string, caseInsensitive bool) bool {
	for _, want := range names {
		if envKeysEqual(name, want, caseInsensitive) {
			return true
		}
	}
	return false
}

func validEnvKey(key string) bool {
	return key != "" && strings.IndexByte(key, '=') < 0 && strings.IndexByte(key, 0) < 0
}
