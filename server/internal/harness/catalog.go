package harness

const (
	groupPrimary = "primary"

	resumeToken = "token"
	resumeNone  = "none"
)

// catalogEntries is the first-class catalog. It is deliberately small: five
// agents with end-to-end support. Other agents are custom definitions until
// promoted; promoting one is a data entry, not a code path.
var catalogEntries = []Definition{
	{
		ID: "claude", Label: "Claude Code", Group: groupPrimary, Executable: "claude",
		ResumeArgs: []string{"--resume", "$TOKEN"}, FallbackArgs: []string{"--continue"},
	},
	{
		ID: "codex", Label: "Codex", Group: groupPrimary, Executable: "codex",
		ResumeArgs: []string{"resume", "$TOKEN"}, FallbackArgs: []string{"resume", "--last"},
	},
	{
		ID: "opencode", Label: "OpenCode", Group: groupPrimary, Executable: "opencode",
		ResumeArgs: []string{"--session", "$TOKEN"}, FallbackArgs: []string{"--continue"},
	},
	{
		ID: "pi", Label: "Pi", Group: groupPrimary, Executable: "pi",
		ResumeArgs: []string{"--session", "$TOKEN"},
		CreateArgs: []string{"--session-id", "$TOKEN"}, AssignsResumeToken: true,
		SessionDirEnv: "PI_CODING_AGENT_SESSION_DIR",
	},
	{
		ID: "antigravity", Label: "Antigravity", Group: groupPrimary, Executable: "agy",
		SearchAliases: []string{"google", "agy"},
		ResumeArgs:    []string{"--conversation", "$TOKEN"}, FallbackArgs: []string{"--continue"},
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
	case "pi":
		def.Capabilities.Program = true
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
	clone.CreateArgs = cloneStrings(def.CreateArgs)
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
