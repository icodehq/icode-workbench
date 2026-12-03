package provider

// Harness identifies one of the four first-class agents.
type Harness string

const (
	Claude   Harness = "claude"
	Codex    Harness = "codex"
	OpenCode Harness = "opencode"
	Pi       Harness = "pi"
)

// Harnesses returns the supported harnesses in catalog order.
func Harnesses() []Harness {
	return []Harness{Claude, Codex, OpenCode, Pi}
}

// Supported reports whether h has a provider recipe.
func Supported(h Harness) bool {
	switch h {
	case Claude, Codex, OpenCode, Pi:
		return true
	default:
		return false
	}
}

// Protocol is the wire protocol a recipe uses for its connectivity probe.
type Protocol string

const (
	ProtocolAnthropic       Protocol = "anthropic"
	ProtocolOpenAIChat      Protocol = "openai-chat"
	ProtocolOpenAIResponses Protocol = "openai-responses"
)

// ProtocolFor returns the probe protocol for a harness.
func ProtocolFor(h Harness) (Protocol, bool) {
	switch h {
	case Claude:
		return ProtocolAnthropic, true
	case Codex:
		return ProtocolOpenAIResponses, true
	case OpenCode, Pi:
		return ProtocolOpenAIChat, true
	default:
		return "", false
	}
}

// Metadata is the API/UI-facing view of a provider. It never contains a key or
// ciphertext.
type Metadata struct {
	ID        string  `json:"id"`
	Harness   Harness `json:"harness"`
	Name      string  `json:"name"`
	BaseURL   string  `json:"baseUrl"`
	Model     string  `json:"model"`
	AuthStyle string  `json:"authStyle"`
	HasKey    bool    `json:"hasKey"`
}
