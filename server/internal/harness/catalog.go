package harness

const (
	groupPrimary   = "primary"
	groupSecondary = "secondary"
	groupTerminal  = "terminal"

	resumeToken = "token"
	resumeNone  = "none"
)

// managedHookProviders mirrors MANAGED_HOOK_PROVIDER_IDS from
// src/shared/domain/managed-hook-providers.ts. It is capability data only; the
// activity module owns hook formats, paths, and installers.
var managedHookProviders = map[string]bool{
	"gemini":       true,
	"qwen-code":    true,
	"cursor":       true,
	"copilot":      true,
	"grok":         true,
	"kimi":         true,
	"amp":          true,
	"droid":        true,
	"openclaude":   true,
	"qoder":        true,
	"qoder-cn":     true,
	"codebuddy":    true,
	"antigravity":  true,
	"command-code": true,
	"devin":        true,
	"muse":         true,
	"zcode":        true,
	"kiro":         true,
	"dsh":          true,
	"jcode":        true,
	"hermes":       true,
}

// catalogEntries is the launch catalog in picker order: primary entries, then
// the community tail, then the terminal. Capabilities are derived by
// buildCatalog so adding an agent stays one data entry.
var catalogEntries = []Definition{
	{
		ID: "claude", Label: "Claude Code", Group: groupPrimary, Executable: "claude",
		ResumeArgs: []string{"--resume", "$TOKEN"}, FallbackArgs: []string{"--continue"},
	},
	{
		ID: "openclaude", Label: "OpenClaude", Group: groupPrimary, Executable: "openclaude",
	},
	{
		ID: "codex", Label: "Codex", Group: groupPrimary, Executable: "codex",
		ResumeArgs: []string{"resume", "$TOKEN"}, FallbackArgs: []string{"resume", "--last"},
	},
	{
		ID: "grok", Label: "Grok", Group: groupPrimary, Executable: "grok",
		ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "copilot", Label: "GitHub Copilot", Group: groupPrimary, Executable: "copilot",
		ResumeArgs: []string{"--resume=$TOKEN"},
	},
	{
		ID: "opencode2", Label: "OpenCode 2", Group: groupPrimary, Executable: "opencode2",
		LaunchArgs: []string{"--standalone"}, ResumeArgs: []string{"--session", "$TOKEN"},
	},
	{
		ID: "opencode", Label: "OpenCode", Group: groupPrimary, Executable: "opencode",
		ResumeArgs: []string{"--session", "$TOKEN"}, FallbackArgs: []string{"--continue"},
	},
	{
		ID: "mimo-code", Label: "MiMo Code", Group: groupPrimary, Executable: "mimo",
		ResumeArgs: []string{"--session", "$TOKEN"},
	},
	{
		ID: "ante", Label: "Ante", Group: groupPrimary, Executable: "ante",
	},
	{
		ID: "trae", Label: "Trae", Group: groupPrimary, Executable: "traecli",
	},
	{
		ID: "muse", Label: "Muse", Group: groupPrimary, Executable: "muse",
		ResumeArgs: []string{"resume", "$TOKEN"},
	},
	{
		ID: "dsh", Label: "DeepSeek Harness", Group: groupPrimary, Executable: "dsh-tui",
		Aliases:       []string{"dst"},
		Requires:      []string{"dsh"},
		LaunchArgs:    []string{"."},
		SearchAliases: []string{"deepseek", "dsh", "dst", "deepseek harness"},
		ResumeArgs:    []string{"--backend=dsh", "--resume", "$TOKEN"},
	},
	{
		ID: "qoder", Label: "Qoder CLI", Group: groupPrimary, Executable: "qodercli",
		Aliases: []string{"qoder"}, ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "qoder-cn", Label: "Qoder CLI China", Group: groupPrimary, Executable: "qoderclicn",
		Aliases: []string{"qodercn"}, ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "zcode", Label: "ZCode", Group: groupPrimary, Executable: "zcode",
		ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "pi", Label: "Pi", Group: groupPrimary, Executable: "pi",
		ResumeArgs: []string{"--session", "$TOKEN"},
	},
	{
		ID: "omp", Label: "OMP", Group: groupPrimary, Executable: "omp",
		SearchAliases: []string{"oh-my-pi", "oh my pi"},
		ResumeArgs:    []string{"--resume", "$TOKEN"},
	},
	{
		ID: "prime-agent", Label: "Prime Agent", Group: groupPrimary, Executable: "prime-agent",
		ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "gemini", Label: "Gemini", Group: groupPrimary, Executable: "gemini",
		ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "antigravity", Label: "Antigravity", Group: groupPrimary, Executable: "agy",
		SearchAliases: []string{"agy"}, ResumeArgs: []string{"--conversation", "$TOKEN"},
	},
	{
		ID: "aider", Label: "Aider", Group: groupSecondary, Executable: "aider",
	},
	{
		ID: "goose", Label: "Goose", Group: groupSecondary, Executable: "goose",
	},
	{
		ID: "amp", Label: "Amp", Group: groupSecondary, Executable: "amp",
	},
	{
		ID: "kilo", Label: "Kilocode", Group: groupSecondary, Executable: "kilo",
	},
	{
		ID: "kiro", Label: "Kiro", Group: groupSecondary, Executable: "kiro-cli",
		LaunchArgs: []string{"chat", "--tui"}, ResumeArgs: []string{"--resume-id", "$TOKEN"},
	},
	{
		ID: "crush", Label: "Charm", Group: groupSecondary, Executable: "crush",
	},
	{
		ID: "aug", Label: "Auggie", Group: groupSecondary, Executable: "auggie",
	},
	{
		ID: "autohand", Label: "Autohand Code", Group: groupSecondary, Executable: "autohand",
	},
	{
		ID: "cline", Label: "Cline", Group: groupSecondary, Executable: "cline",
	},
	{
		ID: "codebuff", Label: "Codebuff", Group: groupSecondary, Executable: "codebuff",
	},
	{
		ID: "freebuff", Label: "Freebuff", Group: groupSecondary, Executable: "freebuff",
	},
	{
		ID: "command-code", Label: "Command Code", Group: groupSecondary, Executable: "command-code",
	},
	{
		ID: "continue", Label: "Continue", Group: groupSecondary, Executable: "cn",
	},
	{
		ID: "cursor", Label: "Cursor", Group: groupSecondary, Executable: "cursor-agent",
		ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "droid", Label: "Droid", Group: groupSecondary, Executable: "droid",
		ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "kimi", Label: "Kimi", Group: groupSecondary, Executable: "kimi",
		Aliases: []string{"kimi-code"}, ResumeArgs: []string{"--session", "$TOKEN"},
	},
	{
		ID: "mistral-vibe", Label: "Mistral Vibe", Group: groupSecondary, Executable: "vibe",
		Aliases: []string{"mistral-vibe"},
	},
	{
		ID: "qwen-code", Label: "Qwen Code", Group: groupSecondary, Executable: "qwen",
		ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "rovo", Label: "Rovo Dev", Group: groupSecondary, Executable: "acli",
		LaunchArgs: []string{"rovodev", "run"},
	},
	{
		ID: "hermes", Label: "Hermes", Group: groupSecondary, Executable: "hermes",
		LaunchArgs: []string{"--tui"}, ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "devin", Label: "Devin", Group: groupSecondary, Executable: "devin",
		ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "openclaw", Label: "OpenClaw", Group: groupSecondary, Executable: "openclaw",
	},
	{
		ID: "codebuddy", Label: "CodeBuddy", Group: groupSecondary, Executable: "codebuddy",
		Aliases: []string{"cbc"}, ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "jcode", Label: "Jcode", Group: groupSecondary, Executable: "jcode",
		ResumeArgs: []string{"--resume", "$TOKEN"},
	},
	{
		ID: "shell", Label: "Shell", Group: groupTerminal, UserShell: true,
	},
}

type catalogData struct {
	definitions []Definition
	byID        map[string]Definition
}

var catalog = buildCatalog()

func buildCatalog() catalogData {
	definitions := make([]Definition, len(catalogEntries))
	for i := range catalogEntries {
		def := cloneDefinition(catalogEntries[i])
		if len(def.ResumeArgs) > 0 || len(def.FallbackArgs) > 0 {
			def.Capabilities.ResumeMode = resumeToken
		} else {
			def.Capabilities.ResumeMode = resumeNone
		}
		applyCapabilityOverrides(&def)
		if managedHookProviders[def.ID] {
			def.Capabilities.Hook = true
		}
		definitions[i] = def
	}
	byID := make(map[string]Definition, len(definitions))
	for _, def := range definitions {
		byID[def.ID] = def
	}
	return catalogData{definitions: definitions, byID: byID}
}

func applyCapabilityOverrides(def *Definition) {
	switch def.ID {
	case "claude":
		def.Capabilities.Hook = true
		def.Capabilities.Program = true
		def.Capabilities.Title = true
		def.Capabilities.TerminalTaskCompletion = true
	case "codex":
		def.Capabilities.Program = true
		def.Capabilities.Title = true
		def.Capabilities.TerminalTaskCompletion = true
	case "opencode":
		def.Capabilities.Plugin = true
	}
}

// Definitions returns the catalog in picker order. The result and its slices
// are copies; callers cannot mutate the catalog.
func Definitions() []Definition {
	out := make([]Definition, len(catalog.definitions))
	for i := range catalog.definitions {
		out[i] = cloneDefinition(catalog.definitions[i])
	}
	return out
}

// Lookup returns one definition by ID. The result is a copy.
func Lookup(id string) (Definition, bool) {
	def, ok := catalog.byID[id]
	if !ok {
		return Definition{}, false
	}
	return cloneDefinition(def), true
}

func cloneDefinition(def Definition) Definition {
	clone := def
	clone.Aliases = cloneStrings(def.Aliases)
	clone.Requires = cloneStrings(def.Requires)
	clone.LaunchArgs = cloneStrings(def.LaunchArgs)
	clone.SearchAliases = cloneStrings(def.SearchAliases)
	clone.ResumeArgs = cloneStrings(def.ResumeArgs)
	clone.FallbackArgs = cloneStrings(def.FallbackArgs)
	return clone
}

func cloneStrings(values []string) []string {
	if values == nil {
		return nil
	}
	out := make([]string, len(values))
	copy(out, values)
	return out
}
