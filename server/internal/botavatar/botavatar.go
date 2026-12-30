// Package botavatar holds the Prompt Sprite identity rules shared by the host
// and API servers. It mirrors shared/bot/identity.ts; keep the hash, ordering
// and tables in sync (shared/bot/identity-vectors.json guards parity in tests).
package botavatar

import "strings"

// Identity is one resolved Bot avatar: a sprite id plus a matte accent id.
type Identity struct {
	Sprite string
	Accent string
}

// SpriteIDs is the ordered sprite catalog. The order participates in the
// legacy hash modulo, so it must match SPRITE_IDS in shared/bot/identity.ts.
var SpriteIDs = []string{
	"chevron", "plus", "query", "at", "glob", "tilde",
	"hash", "slash", "cursor", "brace", "bang", "percent",
}

// AccentIDs is the ordered accent catalog.
var AccentIDs = []string{"cobalt", "teal", "plum", "terracotta", "rosewood", "slate"}

// SpriteDefaultAccent is used when a sprite is chosen without an accent.
var SpriteDefaultAccent = map[string]string{
	"chevron": "cobalt",
	"plus":    "cobalt",
	"query":   "teal",
	"at":      "teal",
	"glob":    "plum",
	"tilde":   "plum",
	"hash":    "terracotta",
	"slash":   "rosewood",
	"cursor":  "rosewood",
	"brace":   "slate",
	"bang":    "terracotta",
	"percent": "slate",
}

// KnownCrew maps the five named crew members to their sprites.
var KnownCrew = map[string]Identity{
	"yancy":  {Sprite: "chevron", Accent: "cobalt"},
	"scout":  {Sprite: "query", Accent: "teal"},
	"nova":   {Sprite: "glob", Accent: "plum"},
	"forge":  {Sprite: "hash", Accent: "terracotta"},
	"verity": {Sprite: "cursor", Accent: "rosewood"},
}

var knownCrewOrder = []string{"yancy", "scout", "nova", "forge", "verity"}

type roleHint struct {
	keywords []string
	phrases  []string
	identity Identity
}

var roleHints = []roleHint{
	{keywords: []string{"coordinator", "lead", "manager", "chief"}, phrases: []string{"chief of staff"}, identity: KnownCrew["yancy"]},
	{keywords: []string{"scout", "recon", "research", "investigate", "researcher"}, identity: KnownCrew["scout"]},
	{keywords: []string{"idea", "ideas", "creative", "design", "designer", "brainstorm"}, identity: KnownCrew["nova"]},
	{keywords: []string{"build", "builder", "implement", "implementer", "engineer", "dev"}, identity: KnownCrew["forge"]},
	{keywords: []string{"review", "reviewer", "verify", "verifier", "qa", "audit", "auditor"}, identity: KnownCrew["verity"]},
}

var legacyColorToAccent = map[string]string{
	"cobalt": "cobalt",
	"teal":   "teal",
	"plum":   "plum",
	"slate":  "slate",
	"clay":   "terracotta",
	"amber":  "terracotta",
	"rose":   "rosewood",
	"moss":   "teal",
}

var accentToLegacyColor = map[string]string{
	"cobalt":     "cobalt",
	"teal":       "teal",
	"plum":       "plum",
	"terracotta": "clay",
	"rosewood":   "rose",
	"slate":      "slate",
}

// spriteToLegacyShape mirrors what old clients see; any valid legacy shape works.
var spriteToLegacyShape = map[string]string{
	"chevron": "hex",
	"plus":    "squircle",
	"query":   "drop",
	"at":      "orb",
	"glob":    "bloom",
	"tilde":   "cloud",
	"hash":    "squircle",
	"slash":   "drop",
	"cursor":  "capsule",
	"brace":   "hex",
	"bang":    "capsule",
	"percent": "orb",
}

// Hash is FNV-1a 32-bit over UTF-8 bytes; matches fnv1a() in shared/bot/identity.ts.
func Hash(text string) uint32 {
	hash := uint32(2166136261)
	for index := 0; index < len(text); index++ {
		hash ^= uint32(text[index])
		hash *= 16777619
	}
	return hash
}

func IsSprite(value string) bool {
	_, ok := SpriteDefaultAccent[value]
	return ok
}

func IsAccent(value string) bool {
	for _, accent := range AccentIDs {
		if accent == value {
			return true
		}
	}
	return false
}

// DefaultAccent returns the default accent for a valid sprite, or "".
func DefaultAccent(sprite string) string {
	return SpriteDefaultAccent[sprite]
}

func tokens(value string) []string {
	out := make([]string, 0, 4)
	var b strings.Builder
	flush := func() {
		if b.Len() > 0 {
			out = append(out, b.String())
			b.Reset()
		}
	}
	for _, r := range strings.ToLower(value) {
		if r >= 'a' && r <= 'z' {
			b.WriteRune(r)
		} else {
			flush()
		}
	}
	flush()
	return out
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

func nameMatchesCrew(name, key string) bool {
	lower := strings.ToLower(strings.TrimSpace(name))
	if lower == key {
		return true
	}
	return contains(tokens(lower), key)
}

func knownCrew(name, role string) (Identity, bool) {
	trimmedName := strings.TrimSpace(name)
	if trimmedName != "" {
		for _, key := range knownCrewOrder {
			if nameMatchesCrew(trimmedName, key) {
				return KnownCrew[key], true
			}
		}
	}
	lowerRole := strings.ToLower(strings.TrimSpace(role))
	if lowerRole == "" {
		return Identity{}, false
	}
	roleTokens := tokens(lowerRole)
	for _, hint := range roleHints {
		for _, keyword := range hint.keywords {
			if contains(roleTokens, keyword) {
				return hint.identity, true
			}
		}
		for _, phrase := range hint.phrases {
			if strings.Contains(lowerRole, phrase) {
				return hint.identity, true
			}
		}
	}
	return Identity{}, false
}

func legacyColorAccent(color string) (string, bool) {
	accent, ok := legacyColorToAccent[strings.ToLower(strings.TrimSpace(color))]
	return accent, ok
}

// Resolve mirrors resolveBotAvatar() in shared/bot/identity.ts.
// Precedence: stored sprite/accent (valid) → known name/role → deterministic
// hash of legacy shape/color + id. Never returns an empty identity.
func Resolve(storedSprite, storedAccent, shape, color, name, role, id string) Identity {
	sprite := strings.TrimSpace(storedSprite)
	accent := strings.TrimSpace(storedAccent)
	shape = strings.ToLower(strings.TrimSpace(shape))
	color = strings.ToLower(strings.TrimSpace(color))
	id = strings.TrimSpace(id)
	known, hasKnown := knownCrew(name, role)

	var resolvedSprite string
	switch {
	case IsSprite(sprite):
		resolvedSprite = sprite
	case hasKnown:
		resolvedSprite = known.Sprite
	default:
		key := "sprite|" + shape + "|" + color + "|" + id
		resolvedSprite = SpriteIDs[int(Hash(key))%len(SpriteIDs)]
	}

	var resolvedAccent string
	switch {
	case IsAccent(accent):
		resolvedAccent = accent
	case IsSprite(sprite):
		resolvedAccent = SpriteDefaultAccent[sprite]
	default:
		if mapped, ok := legacyColorAccent(color); ok {
			resolvedAccent = mapped
		} else if hasKnown {
			resolvedAccent = known.Accent
		} else {
			key := "accent|" + shape + "|" + color + "|" + id
			resolvedAccent = AccentIDs[int(Hash(key))%len(AccentIDs)]
		}
	}
	return Identity{Sprite: resolvedSprite, Accent: resolvedAccent}
}

// Default is the deterministic identity for a new Bot that did not choose one.
func Default(name, role, id string) Identity {
	if known, ok := knownCrew(name, role); ok {
		return known
	}
	base := strings.TrimSpace(id)
	if base == "" {
		base = strings.TrimSpace(name) + "|" + strings.TrimSpace(role)
	}
	return Identity{
		Sprite: SpriteIDs[int(Hash("sprite|new|"+base))%len(SpriteIDs)],
		Accent: AccentIDs[int(Hash("accent|new|"+base))%len(AccentIDs)],
	}
}

// LegacyFor mirrors a Prompt Sprite identity onto valid legacy shape/color
// values so old clients keep rendering a coherent avatar.
func LegacyFor(sprite, accent string) (shape string, color string) {
	if !IsSprite(sprite) {
		sprite = "chevron"
	}
	if !IsAccent(accent) {
		accent = SpriteDefaultAccent[sprite]
	}
	return spriteToLegacyShape[sprite], accentToLegacyColor[accent]
}
