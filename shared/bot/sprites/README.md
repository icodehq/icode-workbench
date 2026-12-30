# Prompt Sprites — Bot identity art (Direction A)

12 original vector characters derived from terminal / brand glyphs. Every
sprite ships as:

- **full** — complete character (body + limbs/props + two capsule eyes) for
  40px+ surfaces and the 112px picker preview. `svg/<id>-full.svg` (viewBox
  128×128) + `png/<id>-full.png` (512×512, transparent).
- **compact** — a dedicated 18–28px drawing (core glyph silhouette + eyes,
  limbs/props dropped; not a scaled-down full art). `svg/<id>-compact.svg`
  (viewBox 64×64) + `png/<id>-compact.png` (128×128, transparent).

No text, logo or watermark is baked into any asset. Accent colors are injected
through the `--sprite-accent` CSS custom property in the app; the PNG exports
use each sprite's default accent.

| id | glyph | default accent | full form |
|---|---|---|---|
| `chevron` | `>` | cobalt | chevron standard-bearer + pennant |
| `plus` | `+` | cobalt | diff-add cross + enamel sleeve |
| `query` | `?` | teal | query hook + waypoint dot |
| `at` | `@` | teal | spiral + inner ring + accent tail |
| `glob` | `*` | plum | asterisk rays + hub + spark |
| `tilde` | `~` | plum | wave crest over a face |
| `hash` | `#` | terracotta | hash grid block + mitts |
| `slash` | `/` | rosewood | slash + cursor block |
| `cursor` | `▮` | rosewood | cursor block + tick + diff card |
| `brace` | `{ }` | slate | brace frame around a cursor face |
| `bang` | `!` | terracotta | tapered stem + accent dot |
| `percent` | `%` | slate | face ball + accent ball + slash |

Accents are matte and stay away from semantic status hues:
Cobalt `#3D63B8` · Teal `#1F7F77` · Plum `#7A4E93` · Terracotta `#B65A3C` ·
Rosewood `#A84A5E` · Slate `#4A5568`.

## Rendering

- Ink `#23262D`, paper `#FFFFFF`; no gradients, no shadows, no white sticker
  halo (the exploration halo made 28px sprites louder than harness marks).
- Eyes are two capsule rectangles tagged `class="bot-sprite-eye"`; the app
  animates a subtle blink on them and respects `html[data-motion="reduced"]`.
- Runtime state never changes the sprite: no eye reshaping for
  working/needs, no opacity fade when stopped.

## Rebuild

```sh
# SVG (source of truth) -> shared/bot/sprites/generated.tsx + PNG exports
node shared/bot/sprites/tools/generate.mjs --png
```

`generated.tsx` is what `shared/bot/BotAvatar.tsx` renders. The PNGs are for
clients that cannot render inline SVG. Identity rules (sprite/accent ids,
legacy mapping, cross-language vectors) live in `shared/bot/identity.ts`,
`shared/bot/identity-vectors.json` and `server/internal/botavatar/`.
