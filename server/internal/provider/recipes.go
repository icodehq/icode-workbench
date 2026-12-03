package provider

import (
	"bytes"
	"encoding/json"
	"strings"
)

const (
	providerRouteID  = "icode"
	providerKeyEnv   = "ICODE_PROVIDER_API_KEY"
	anthropicVersion = "2023-06-01"
)

// Build validates cfg and produces the opaque recipe plan. It performs no
// disk, network, or process-environment I/O.
func Build(cfg Config) (*Plan, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	switch cfg.Harness {
	case Claude:
		return buildClaude(cfg)
	case Codex:
		return buildCodex(cfg)
	case OpenCode:
		return buildOpenCode(cfg)
	case Pi:
		return buildPi(cfg)
	default:
		return nil, configError("Harness", "unsupported harness")
	}
}

func buildClaude(cfg Config) (*Plan, error) {
	env := Env{
		"ANTHROPIC_BASE_URL":             cfg.BaseURL,
		"ANTHROPIC_MODEL":                cfg.Model,
		"ANTHROPIC_DEFAULT_HAIKU_MODEL":  cfg.Model,
		"ANTHROPIC_DEFAULT_SONNET_MODEL": cfg.Model,
		"ANTHROPIC_DEFAULT_OPUS_MODEL":   cfg.Model,
	}
	key := cfg.APIKey.reveal()
	if cfg.effectiveAuthStyle() == apiKeyStyle {
		env["ANTHROPIC_API_KEY"] = key
		env["ANTHROPIC_AUTH_TOKEN"] = ""
	} else {
		env["ANTHROPIC_AUTH_TOKEN"] = key
		env["ANTHROPIC_API_KEY"] = ""
	}
	return newPlan(cfg, []string{"--model", cfg.Model}, env, nil), nil
}

func buildCodex(cfg Config) (*Plan, error) {
	args := []string{
		"-c", "model_provider=" + tomlString(providerRouteID),
		"-c", "model=" + tomlString(cfg.Model),
		"-c", "model_providers." + providerRouteID + ".name=" + tomlString("iCode"),
		"-c", "model_providers." + providerRouteID + ".base_url=" + tomlString(cfg.BaseURL),
		"-c", "model_providers." + providerRouteID + ".wire_api=" + tomlString("responses"),
		"-c", "model_providers." + providerRouteID + ".env_key=" + tomlString(providerKeyEnv),
	}
	env := Env{providerKeyEnv: cfg.APIKey.reveal()}
	return newPlan(cfg, args, env, nil), nil
}

type openCodeOptions struct {
	BaseURL string `json:"baseURL"`
	APIKey  string `json:"apiKey"`
}

type openCodeModel struct {
	Name string `json:"name"`
}

type openCodeProvider struct {
	NPM     string                   `json:"npm"`
	Name    string                   `json:"name"`
	Options openCodeOptions          `json:"options"`
	Models  map[string]openCodeModel `json:"models"`
}

type openCodeConfig struct {
	Schema   string                      `json:"$schema"`
	Provider map[string]openCodeProvider `json:"provider"`
	Model    string                      `json:"model"`
}

func buildOpenCode(cfg Config) (*Plan, error) {
	config := openCodeConfig{
		Schema: "https://opencode.ai/config.json",
		Provider: map[string]openCodeProvider{
			providerRouteID: {
				NPM:  "@ai-sdk/openai-compatible",
				Name: "iCode",
				Options: openCodeOptions{
					BaseURL: cfg.BaseURL,
					APIKey:  cfg.APIKey.reveal(),
				},
				Models: map[string]openCodeModel{
					cfg.Model: {Name: cfg.Model},
				},
			},
		},
		Model: providerRouteID + "/" + cfg.Model,
	}
	data, err := marshalJSON(config, false)
	if err != nil {
		return nil, err
	}
	return newPlan(cfg, nil, Env{"OPENCODE_CONFIG_CONTENT": string(data)}, nil), nil
}

type piModel struct {
	ID string `json:"id"`
}

type piProvider struct {
	BaseURL string    `json:"baseUrl"`
	API     string    `json:"api"`
	APIKey  string    `json:"apiKey"`
	Models  []piModel `json:"models"`
}

type piConfig struct {
	Providers map[string]piProvider `json:"providers"`
}

func buildPi(cfg Config) (*Plan, error) {
	config := piConfig{
		Providers: map[string]piProvider{
			providerRouteID: {
				BaseURL: trimBaseURL(cfg.BaseURL),
				API:     "openai-completions",
				APIKey:  "$ICODE_PROVIDER_API_KEY",
				Models:  []piModel{{ID: cfg.Model}},
			},
		},
	}
	data, err := marshalJSON(config, true)
	if err != nil {
		return nil, err
	}
	home := &homePlan{
		pathEnv: "PI_CODING_AGENT_DIR",
		files: []filePlan{{
			relativePath: "models.json",
			contents:     data,
			mode:         0o600,
		}},
		seed: piSeed(data),
	}
	args := []string{"--provider", providerRouteID, "--model", cfg.Model}
	env := Env{"ICODE_PROVIDER_API_KEY": cfg.APIKey.reveal()}
	return newPlan(cfg, args, env, home), nil
}

func piSeed(modelsJSON []byte) *seedSpec {
	source := func(segments ...string) seedSource {
		return seedSource{
			env:         "PI_CODING_AGENT_DIR",
			envSegments: append([]string(nil), segments...),
			homePaths:   [][]string{append([]string{".pi", "agent"}, segments...)},
		}
	}
	return &seedSpec{
		copy: []seedCopy{
			{source: source("settings.json"), target: "settings.json"},
		},
		link: []seedLink{
			{source: source("extensions"), target: "extensions"},
		},
		merge: &seedMerge{
			source:    source("models.json"),
			target:    "models.json",
			generated: modelsJSON,
		},
	}
}

func tomlString(value string) string {
	replacer := strings.NewReplacer(
		`\`, `\\`,
		`"`, `\"`,
		"\n", `\n`,
		"\r", `\r`,
	)
	return `"` + replacer.Replace(value) + `"`
}

func trimBaseURL(value string) string {
	return strings.TrimRight(value, "/")
}

func marshalJSON(value any, indent bool) ([]byte, error) {
	var buf bytes.Buffer
	encoder := json.NewEncoder(&buf)
	encoder.SetEscapeHTML(false)
	if indent {
		encoder.SetIndent("", "  ")
	}
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	out := buf.Bytes()
	if !indent {
		out = bytes.TrimSuffix(out, []byte("\n"))
	}
	return out, nil
}
