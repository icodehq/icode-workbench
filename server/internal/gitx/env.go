package gitx

// gitIsolationEnv lists environment variables that can redirect every Git
// command. They are removed from the child environment on every invocation.
// GIT_CONFIG_KEY_*/VALUE_* are inert once GIT_CONFIG_COUNT is unset, and
// GIT_CONFIG_GLOBAL/SYSTEM are host configuration, so they are preserved.
var gitIsolationEnv = []string{
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_COMMON_DIR",
	"GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE",
	"GIT_PREFIX",
	"GIT_CONFIG_COUNT",
	"GIT_CONFIG_PARAMETERS",
}

// requestEnv returns the per-command environment overlay for a class.
func (e *Engine) requestEnv(class Class, extra map[string]string) map[string]string {
	env := map[string]string{
		"GIT_TERMINAL_PROMPT":   "0",
		"LC_ALL":                "C",
		"LANG":                  "C",
		"GIT_PAGER":             "cat",
		"GIT_LITERAL_PATHSPECS": "1",
	}
	if class == ClassObserve {
		env["GIT_OPTIONAL_LOCKS"] = "0"
	}
	for key, value := range extra {
		env[key] = value
	}
	return env
}
