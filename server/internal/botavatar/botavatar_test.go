package botavatar

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

type parityFixture struct {
	Resolve []struct {
		Input struct {
			StoredSprite string `json:"storedSprite"`
			StoredAccent string `json:"storedAccent"`
			Shape        string `json:"shape"`
			Color        string `json:"color"`
			Name         string `json:"name"`
			Role         string `json:"role"`
			ID           string `json:"id"`
		} `json:"input"`
		Expected Identity `json:"expected"`
	} `json:"resolve"`
	Default []struct {
		Input struct {
			Name string `json:"name"`
			Role string `json:"role"`
			ID   string `json:"id"`
		} `json:"input"`
		Expected Identity `json:"expected"`
	} `json:"default"`
	Legacy []struct {
		Input struct {
			Sprite string `json:"sprite"`
			Accent string `json:"accent"`
		} `json:"input"`
		Expected struct {
			Shape string `json:"shape"`
			Color string `json:"color"`
		} `json:"expected"`
	} `json:"legacy"`
}

func loadParityFixture(t *testing.T) parityFixture {
	t.Helper()
	path := filepath.Join("..", "..", "..", "shared", "bot", "identity-vectors.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read parity fixture %s: %v", path, err)
	}
	var fixture parityFixture
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatalf("decode parity fixture: %v", err)
	}
	if len(fixture.Resolve) == 0 || len(fixture.Default) == 0 {
		t.Fatalf("parity fixture is empty")
	}
	return fixture
}

// TestParityWithSharedIdentity keeps the Go host mapping identical to the
// TypeScript mapping used by clients talking to older hosts.
func TestParityWithSharedIdentity(t *testing.T) {
	fixture := loadParityFixture(t)
	for _, tc := range fixture.Resolve {
		got := Resolve(tc.Input.StoredSprite, tc.Input.StoredAccent, tc.Input.Shape, tc.Input.Color, tc.Input.Name, tc.Input.Role, tc.Input.ID)
		if got != tc.Expected {
			t.Errorf("Resolve(%+v) = %+v, want %+v", tc.Input, got, tc.Expected)
		}
	}
	for _, tc := range fixture.Default {
		got := Default(tc.Input.Name, tc.Input.Role, tc.Input.ID)
		if got != tc.Expected {
			t.Errorf("Default(%+v) = %+v, want %+v", tc.Input, got, tc.Expected)
		}
	}
	for _, tc := range fixture.Legacy {
		shape, color := LegacyFor(tc.Input.Sprite, tc.Input.Accent)
		if shape != tc.Expected.Shape || color != tc.Expected.Color {
			t.Errorf("LegacyFor(%q, %q) = (%q, %q), want (%q, %q)", tc.Input.Sprite, tc.Input.Accent, shape, color, tc.Expected.Shape, tc.Expected.Color)
		}
	}
}

func TestResolveValidStoredWins(t *testing.T) {
	got := Resolve("brace", "rosewood", "orb", "ink", "Yancy", "Chief of Staff", "bot_yancy")
	if got.Sprite != "brace" || got.Accent != "rosewood" {
		t.Fatalf("stored identity should win: %+v", got)
	}
	// Stored sprite without accent keeps that sprite's default accent.
	got = Resolve("slash", "", "orb", "ink", "Yancy", "", "bot_yancy")
	if got != (Identity{Sprite: "slash", Accent: "rosewood"}) {
		t.Fatalf("sprite-only fallback = %+v", got)
	}
}

func TestResolveInvalidValuesNeverEmpty(t *testing.T) {
	got := Resolve("nope", "nope", "bogus", "bogus", "", "", "")
	if !IsSprite(got.Sprite) || !IsAccent(got.Accent) {
		t.Fatalf("invalid input resolved to invalid identity: %+v", got)
	}
}

func TestLegacyBotsDoNotAllCollide(t *testing.T) {
	seen := map[string]bool{}
	for index := 0; index < 20; index++ {
		id := "bot_" + string(rune('a'+index))
		got := Resolve("", "", "orb", "ink", "Operator", "", id)
		if !IsSprite(got.Sprite) || !IsAccent(got.Accent) {
			t.Fatalf("legacy bot resolved invalid identity: %+v", got)
		}
		seen[got.Sprite] = true
	}
	if len(seen) < 4 {
		t.Fatalf("20 legacy bots with identical shape/color produced only %d sprites", len(seen))
	}
}

func TestKnownCrewAndRoles(t *testing.T) {
	cases := []struct {
		name string
		role string
		want Identity
	}{
		{"Yancy", "", KnownCrew["yancy"]},
		{"Nova Bot", "", KnownCrew["nova"]},
		{"", "Release coordinator", KnownCrew["yancy"]},
		{"", "Recon specialist", KnownCrew["scout"]},
		{"", "QA", KnownCrew["verity"]},
		{"", "Builder", KnownCrew["forge"]},
		{"", "Ideas", KnownCrew["nova"]},
	}
	for _, tc := range cases {
		if got := Default(tc.name, tc.role, "bot_x"); got != tc.want {
			t.Errorf("Default(%q, %q) = %+v, want %+v", tc.name, tc.role, got, tc.want)
		}
	}
}

func TestAccentHonoursLegacyColor(t *testing.T) {
	got := Resolve("", "", "orb", "teal", "Patch", "", "bot_patch")
	if got.Accent != "teal" {
		t.Fatalf("legacy teal should map to teal accent: %+v", got)
	}
	got = Resolve("", "", "orb", "clay", "Patch", "", "bot_patch")
	if got.Accent != "terracotta" {
		t.Fatalf("legacy clay should map to terracotta: %+v", got)
	}
}
