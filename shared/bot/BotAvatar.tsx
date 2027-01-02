import type { CSSProperties, KeyboardEvent } from 'react'
import { useT } from '@shared/i18n'
import {
  ACCENT_HEX,
  ACCENT_IDS,
  ACCENT_LABEL,
  SPRITE_DEFAULT_ACCENT,
  SPRITE_IDS,
  SPRITE_LABEL,
  resolveBotAvatar,
  type AccentId,
  type SpriteId,
} from './identity'
import { SPRITE_COMPACT, SPRITE_FULL } from './sprites/generated'
import './bot.css'

export type BotAvatarVariant = 'compact' | 'full'

export interface BotAvatarProps {
  /** Prompt Sprite id. Missing or invalid values fall back deterministically. */
  sprite?: string | null
  /** Matte accent id (cobalt/teal/plum/terracotta/rosewood/slate). */
  accent?: string | null
  /** Legacy shape/color, used when an old host or old row has no sprite. */
  shape?: string | null
  color?: string | null
  name?: string | null
  role?: string | null
  /** Stable seed (usually the bot id / member botId) for blink phase + legacy hash. */
  seed?: string | null
  /** compact for 18–28px rows, full for 40px+ and the 112px picker preview. */
  variant?: BotAvatarVariant
  className?: string
  /** Placement inside a cluster (group faces); merged with the sprite variables. */
  style?: CSSProperties
}

function blinkDelay(seed: string): number {
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) % 997
  }
  return 1.8 + ((hash % 520) / 100)
}

/**
 * One Prompt Sprite identity. The sprite never changes with runtime state and
 * never fades when stopped: row status is expressed by the separate dot and
 * label, while the sprite keeps its full contrast and only blinks gently.
 */
export function BotAvatar({
  sprite,
  accent,
  shape,
  color,
  name,
  role,
  seed,
  variant = 'compact',
  className = '',
  style: placementStyle,
}: BotAvatarProps) {
  const resolved = resolveBotAvatar({ id: seed, name, role, sprite, accent, shape, color })
  const Art = variant === 'full' ? SPRITE_FULL[resolved.sprite] : SPRITE_COMPACT[resolved.sprite]
  const style = {
    '--sprite-accent': ACCENT_HEX[resolved.accent],
    '--sprite-blink-delay': `${blinkDelay(seed ?? `${resolved.sprite}:${resolved.accent}`).toFixed(2)}s`,
    ...placementStyle,
  } as CSSProperties
  return (
    <span
      className={`bot-avatar bot-sprite bot-sprite-${variant} ${className}`.trim()}
      style={style}
      data-sprite={resolved.sprite}
      data-accent={resolved.accent}
      data-variant={variant}
      aria-hidden="true"
    >
      <Art />
    </span>
  )
}

function handleRadioKeys<T extends string>(
  event: KeyboardEvent<HTMLDivElement>,
  values: readonly T[],
  current: T,
  choose: (value: T) => void,
): void {
  const index = Math.max(0, values.indexOf(current))
  let next = index
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      next = (index + 1) % values.length
      break
    case 'ArrowLeft':
    case 'ArrowUp':
      next = (index - 1 + values.length) % values.length
      break
    case 'Home':
      next = 0
      break
    case 'End':
      next = values.length - 1
      break
    default:
      return
  }
  const value = values[next]
  if (value === undefined) return
  event.preventDefault()
  choose(value)
  const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')
  buttons[next]?.focus()
}

export interface BotAvatarPickerProps {
  sprite: SpriteId | string
  accent: AccentId | string
  onChange: (next: { sprite: SpriteId; accent: AccentId }) => void
  compact?: boolean
  disabled?: boolean
}

/**
 * Flat, single-layer sprite picker: a 112px full preview, the whole sprite
 * grid and the matte accent swatches. No nested popovers; keyboard arrows
 * move within each radiogroup.
 */
export function BotAvatarPicker({
  sprite,
  accent,
  onChange,
  compact = false,
  disabled = false,
}: BotAvatarPickerProps) {
  const t = useT()
  const current = resolveBotAvatar({ sprite, accent })
  const chooseSprite = (next: SpriteId): void => {
    if (!disabled) onChange({ sprite: next, accent: current.accent })
  }
  const chooseAccent = (next: AccentId): void => {
    if (!disabled) onChange({ sprite: current.sprite, accent: next })
  }
  return (
    <div className={`bot-avatar-picker ${compact ? 'is-compact' : ''}`}>
      <div className="bot-avatar-picker-preview" aria-hidden="true">
        <BotAvatar
          sprite={current.sprite}
          accent={current.accent}
          variant="full"
          seed="editor-preview"
          className="bot-avatar-picker-preview-art"
        />
      </div>
      <div className="bot-avatar-picker-controls">
        <div className="bot-avatar-picker-row">
          <span className="bot-avatar-picker-label">{t('Sprite')}</span>
          <div
            className="bot-avatar-picker-grid"
            role="radiogroup"
            aria-label={t('Avatar sprite')}
            onKeyDown={(event) => handleRadioKeys(event, SPRITE_IDS, current.sprite, chooseSprite)}
          >
            {SPRITE_IDS.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={current.sprite === id}
                aria-label={t(SPRITE_LABEL[id])}
                title={t(SPRITE_LABEL[id])}
                tabIndex={current.sprite === id ? 0 : -1}
                disabled={disabled}
                className="bot-avatar-picker-sprite"
                onClick={() => chooseSprite(id)}
              >
                <BotAvatar
                  sprite={id}
                  accent={id === current.sprite ? current.accent : SPRITE_DEFAULT_ACCENT[id]}
                  variant="full"
                  seed={`sprite-${id}`}
                />
              </button>
            ))}
          </div>
        </div>
        <div className="bot-avatar-picker-row">
          <span className="bot-avatar-picker-label">{t('Accent')}</span>
          <div
            className="bot-avatar-picker-accents"
            role="radiogroup"
            aria-label={t('Avatar accent')}
            onKeyDown={(event) => handleRadioKeys(event, ACCENT_IDS, current.accent, chooseAccent)}
          >
            {ACCENT_IDS.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={current.accent === id}
                aria-label={t(ACCENT_LABEL[id])}
                title={t(ACCENT_LABEL[id])}
                tabIndex={current.accent === id ? 0 : -1}
                disabled={disabled}
                className="bot-avatar-picker-accent"
                onClick={() => chooseAccent(id)}
              >
                <span
                  className="bot-avatar-picker-accent-dot"
                  style={{ background: ACCENT_HEX[id] }}
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
