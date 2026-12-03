package provider

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func buildPlan(t *testing.T, cfg Config) *Plan {
	t.Helper()
	plan, err := Build(cfg)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	return plan
}

func TestRecipeClaude(t *testing.T) {
	cfg := validConfig(Claude)
	cfg.BaseURL = "https://claude.example.com"
	cfg.Model = "claude-model"
	plan := buildPlan(t, cfg)

	if want := []string{"--model", "claude-model"}; !reflect.DeepEqual(plan.args, want) {
		t.Errorf("args = %v, want %v", plan.args, want)
	}
	if len(plan.env) != 7 {
		t.Errorf("env keys = %v, want 7", plan.env.keys())
	}
	checks := map[string]string{
		"ANTHROPIC_BASE_URL":             "https://claude.example.com",
		"ANTHROPIC_MODEL":                "claude-model",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL":  "claude-model",
		"ANTHROPIC_DEFAULT_SONNET_MODEL": "claude-model",
		"ANTHROPIC_DEFAULT_OPUS_MODEL":   "claude-model",
		"ANTHROPIC_AUTH_TOKEN":           cfg.APIKey.reveal(),
		"ANTHROPIC_API_KEY":              "",
	}
	for key, want := range checks {
		if got := plan.env[key]; got != want {
			t.Errorf("env[%s] = %q, want %q", key, got, want)
		}
	}
	if strings.Contains(strings.Join(plan.args, " "), cfg.APIKey.reveal()) {
		t.Error("Claude args contain the key")
	}

	cfg.AuthStyle = apiKeyStyle
	apiKeyPlan := buildPlan(t, cfg)
	if got := apiKeyPlan.env["ANTHROPIC_API_KEY"]; got != cfg.APIKey.reveal() {
		t.Errorf("api_key env = %q", got)
	}
	if got := apiKeyPlan.env["ANTHROPIC_AUTH_TOKEN"]; got != "" {
		t.Errorf("api_key auth token = %q, want empty", got)
	}

	cfg.AuthStyle = authTokenStyle
	tokenPlan := buildPlan(t, cfg)
	if got := tokenPlan.env["ANTHROPIC_AUTH_TOKEN"]; got != cfg.APIKey.reveal() {
		t.Errorf("auth_token env = %q", got)
	}
	if got := tokenPlan.env["ANTHROPIC_API_KEY"]; got != "" {
		t.Errorf("auth_token api key = %q, want empty", got)
	}
}

func TestRecipeCodex(t *testing.T) {
	cfg := validConfig(Codex)
	cfg.BaseURL = "https://codex.example.com/v1"
	cfg.Model = "gpt-model"
	plan := buildPlan(t, cfg)

	wantArgs := []string{
		"-c", `model_provider="icode"`,
		"-c", `model="gpt-model"`,
		"-c", `model_providers.icode.name="iCode"`,
		"-c", `model_providers.icode.base_url="https://codex.example.com/v1"`,
		"-c", `model_providers.icode.wire_api="responses"`,
		"-c", `model_providers.icode.env_key="ICODE_PROVIDER_API_KEY"`,
	}
	if !reflect.DeepEqual(plan.args, wantArgs) {
		t.Errorf("args = %v, want %v", plan.args, wantArgs)
	}
	if got := plan.env[providerKeyEnv]; got != cfg.APIKey.reveal() {
		t.Errorf("env key = %q", got)
	}
	if len(plan.env) != 1 {
		t.Errorf("env keys = %v, want one", plan.env.keys())
	}
	if strings.Contains(strings.Join(plan.args, " "), cfg.APIKey.reveal()) {
		t.Error("Codex args contain the key")
	}
}

func TestTomlString(t *testing.T) {
	if got, want := tomlString("plain"), `"plain"`; got != want {
		t.Errorf("tomlString(plain) = %q, want %q", got, want)
	}
	got := tomlString("a\\b\"c\nd\re")
	want := `"a\\b\"c\nd\re"`
	if got != want {
		t.Errorf("tomlString(escaped) = %q, want %q", got, want)
	}
}

func TestRecipeOpenCode(t *testing.T) {
	cfg := validConfig(OpenCode)
	cfg.BaseURL = "https://opencode.example.com/v1"
	cfg.Model = "chat-model"
	plan := buildPlan(t, cfg)

	if len(plan.args) != 0 {
		t.Errorf("args = %v, want none", plan.args)
	}
	raw := plan.env["OPENCODE_CONFIG_CONTENT"]
	if raw == "" {
		t.Fatal("missing OPENCODE_CONFIG_CONTENT")
	}
	var config map[string]any
	if err := json.Unmarshal([]byte(raw), &config); err != nil {
		t.Fatalf("config JSON: %v", err)
	}
	if config["$schema"] != "https://opencode.ai/config.json" {
		t.Errorf("$schema = %v", config["$schema"])
	}
	if config["model"] != "icode/chat-model" {
		t.Errorf("model = %v", config["model"])
	}
	providerValue, ok := config["provider"].(map[string]any)["icode"].(map[string]any)
	if !ok {
		t.Fatalf("provider.icode = %#v", config["provider"])
	}
	if providerValue["npm"] != "@ai-sdk/openai-compatible" || providerValue["name"] != "iCode" {
		t.Errorf("provider = %#v", providerValue)
	}
	options := providerValue["options"].(map[string]any)
	if options["baseURL"] != "https://opencode.example.com/v1" || options["apiKey"] != cfg.APIKey.reveal() {
		t.Errorf("options = %#v", options)
	}
	models := providerValue["models"].(map[string]any)
	if _, ok := models["chat-model"]; !ok {
		t.Errorf("models = %#v", models)
	}
	if strings.Contains(strings.Join(plan.args, " "), cfg.APIKey.reveal()) {
		t.Error("OpenCode args contain the key")
	}
}

func TestRecipePi(t *testing.T) {
	cfg := validConfig(Pi)
	cfg.BaseURL = "https://pi.example.com/v1/"
	cfg.Model = "pi-model"
	plan := buildPlan(t, cfg)

	if want := []string{"--provider", "icode", "--model", "pi-model"}; !reflect.DeepEqual(plan.args, want) {
		t.Errorf("args = %v, want %v", plan.args, want)
	}
	if got := plan.env["ICODE_PROVIDER_API_KEY"]; got != cfg.APIKey.reveal() {
		t.Errorf("plan env key = %q", got)
	}
	if len(plan.env) != 1 {
		t.Errorf("plan env = %v, want one key", plan.env.keys())
	}
	if plan.home == nil {
		t.Fatal("Pi plan has no home")
	}
	if plan.home.pathEnv != "PI_CODING_AGENT_DIR" {
		t.Errorf("pathEnv = %q", plan.home.pathEnv)
	}
	if len(plan.home.files) != 1 || plan.home.files[0].relativePath != "models.json" {
		t.Fatalf("home files = %+v", plan.home.files)
	}
	var config map[string]any
	if err := json.Unmarshal(plan.home.files[0].contents, &config); err != nil {
		t.Fatalf("models.json: %v", err)
	}
	providerValue := config["providers"].(map[string]any)["icode"].(map[string]any)
	if providerValue["baseUrl"] != "https://pi.example.com/v1" {
		t.Errorf("baseUrl = %v", providerValue["baseUrl"])
	}
	if providerValue["api"] != "openai-completions" || providerValue["apiKey"] != "$ICODE_PROVIDER_API_KEY" {
		t.Errorf("provider = %#v", providerValue)
	}
	models := providerValue["models"].([]any)
	if len(models) != 1 || models[0].(map[string]any)["id"] != "pi-model" {
		t.Errorf("models = %#v", models)
	}

	seed := plan.home.seed
	if seed == nil || seed.merge == nil || seed.merge.target != "models.json" {
		t.Fatalf("seed = %+v", seed)
	}
	if len(seed.copy) != 1 || seed.copy[0].target != "settings.json" {
		t.Errorf("copy seed = %+v", seed.copy)
	}
	if len(seed.link) != 1 || seed.link[0].target != "extensions" {
		t.Errorf("link seed = %+v", seed.link)
	}
	if strings.Contains(strings.Join(plan.args, " "), cfg.APIKey.reveal()) {
		t.Error("Pi args contain the key")
	}
}

func TestHarnessRegistry(t *testing.T) {
	want := []Harness{Claude, Codex, OpenCode, Pi}
	if got := Harnesses(); !reflect.DeepEqual(got, want) {
		t.Errorf("Harnesses() = %v, want %v", got, want)
	}
	for _, harness := range want {
		if !Supported(harness) {
			t.Errorf("%s not supported", harness)
		}
		if _, ok := ProtocolFor(harness); !ok {
			t.Errorf("%s has no protocol", harness)
		}
	}
	if Supported("unknown") {
		t.Error("unknown harness is supported")
	}
	if _, ok := ProtocolFor("unknown"); ok {
		t.Error("unknown harness has a protocol")
	}
}

func TestBuildRejectsInvalid(t *testing.T) {
	cfg := validConfig(Claude)
	cfg.APIKey = Secret{}
	if _, err := Build(cfg); err == nil {
		t.Fatal("Build accepted a config without a key")
	}
}
