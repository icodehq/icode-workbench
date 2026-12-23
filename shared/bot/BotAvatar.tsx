import type { CSSProperties, ReactNode } from 'react'
import { useT } from '@shared/i18n'
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_SHAPES,
  type BotAvatarColor,
  type BotAvatarShape,
} from '@shared/client/types/bot'
import './bot.css'

export type BotAvatarState = 'idle' | 'working' | 'needs' | 'stopped'

const SHAPE_MARKUP: Record<BotAvatarShape, { eyeY: number; body: ReactNode }> = {
  orb: {
    eyeY: 24,
    body: <circle cx="24" cy="24" r="16.2" />,
  },
  squircle: {
    eyeY: 24,
    body: <rect x="8.3" y="8.3" width="31.4" height="31.4" rx="11.2" />,
  },
  hex: {
    eyeY: 24,
    body: <path d="M28.5 9.1L34.65 12.65Q39.16 15.25 39.16 20.45L39.16 27.55Q39.16 32.75 34.65 35.35L28.5 38.9Q24 41.5 19.5 38.9L13.35 35.35Q8.84 32.75 8.84 27.55L8.84 20.45Q8.84 15.25 13.35 12.65L19.5 9.1Q24 6.5 28.5 9.1Z" />,
  },
  drop: {
    eyeY: 26.2,
    body: <path d="M24 7.4C30.4 14.2 36.2 20.6 36.2 27.6 36.2 34.5 30.7 40 24 40S11.8 34.5 11.8 27.6C11.8 20.6 17.6 14.2 24 7.4Z" />,
  },
  cloud: {
    eyeY: 25,
    body: (
      <>
        <circle cx="17" cy="25.8" r="9" />
        <circle cx="25.6" cy="20.4" r="9.8" />
        <circle cx="32.8" cy="26.6" r="8.1" />
        <rect x="12" y="24.8" width="23.5" height="12" rx="6" />
      </>
    ),
  },
  capsule: {
    eyeY: 24.3,
    body: <rect x="8.5" y="12.5" width="31" height="23" rx="11.5" transform="rotate(-18 24 24)" />,
  },
  ghost: {
    eyeY: 23.2,
    body: <path d="M24 7.6C32.8 7.6 39.8 14.6 39.8 23.4V32.3C39.8 35.7 35.9 37.6 33.1 35.6L32.3 35C31.2 34.2 29.6 34.2 28.5 35L26.8 36.3C24.9 37.7 22.4 37.7 20.6 36.3L18.9 35C17.8 34.2 16.2 34.2 15.1 35L14.3 35.6C11.5 37.6 7.6 35.7 7.6 32.3V23.4C7.6 14.6 15.2 7.6 24 7.6Z" />,
  },
  bloom: {
    eyeY: 24.6,
    body: (
      <>
        <circle cx="17.8" cy="17.8" r="8.4" />
        <circle cx="30.2" cy="17.8" r="8.4" />
        <circle cx="17.8" cy="30.2" r="8.4" />
        <circle cx="30.2" cy="30.2" r="8.4" />
        <circle cx="24" cy="24" r="9.4" />
      </>
    ),
  },
}

const COLOR_STYLES: Record<BotAvatarColor, { body: string; eye: string }> = {
  ink: { body: 'var(--ic-text)', eye: 'var(--bot-avatar-ink-eye)' },
  graphite: { body: '#444851', eye: '#f7f8fa' },
  slate: { body: '#5d6b7d', eye: '#f7f9fb' },
  cobalt: { body: '#3e6fdf', eye: '#f8faff' },
  teal: { body: '#268b81', eye: '#f5fbfa' },
  moss: { body: '#4d7c58', eye: '#f6faf6' },
  amber: { body: '#c68a2e', eye: '#fffaf0' },
  clay: { body: '#c76540', eye: '#fff7f3' },
  rose: { body: '#bb5878', eye: '#fff5f8' },
  plum: { body: '#82539a', eye: '#faf5fd' },
}

function normalizedShape(shape: string): BotAvatarShape {
  return shape in SHAPE_MARKUP ? shape as BotAvatarShape : 'orb'
}

function normalizedColor(color: string): BotAvatarColor {
  return color in COLOR_STYLES ? color as BotAvatarColor : 'ink'
}

function blinkDelay(seed: string): number {
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) % 997
  }
  return 1.8 + ((hash % 520) / 100)
}

export interface BotAvatarProps {
  shape: BotAvatarShape | string
  color: BotAvatarColor | string
  state?: BotAvatarState
  /** Stable seed (usually the bot ID) so each avatar blinks out of phase. */
  seed?: string
  className?: string
}

export function BotAvatar({
  shape,
  color,
  state = 'idle',
  seed,
  className = '',
}: BotAvatarProps) {
  const safeShape = normalizedShape(shape)
  const safeColor = normalizedColor(color)
  const data = SHAPE_MARKUP[safeShape]
  const palette = COLOR_STYLES[safeColor]
  const style = {
    '--avatar-color': palette.body,
    '--avatar-eye-color': palette.eye,
    '--avatar-blink-delay': `${blinkDelay(seed ?? `${safeShape}:${safeColor}`).toFixed(2)}s`,
  } as CSSProperties
  const stateClass = state === 'idle' ? 'is-idle' : `is-${state}`
  return (
    <span
      className={`bot-avatar ${stateClass} ${className}`}
      style={style}
      data-shape={safeShape}
      data-color={safeColor}
      data-state={state}
      aria-hidden="true"
    >
      <svg className="bot-avatar-svg" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
        <g className="bot-avatar-body">{data.body}</g>
        <g className="bot-avatar-eyes">
          {[-3.5, 3.5].map((dx) => (
            <g key={dx} transform={`translate(${(24 + dx).toFixed(1)} ${data.eyeY})`}>
              <g className="bot-avatar-eye-tilt">
                <rect className="bot-avatar-eye" x="-2.35" y="-3.45" width="4.7" height="6.9" rx="2.35" />
              </g>
            </g>
          ))}
        </g>
      </svg>
    </span>
  )
}

export interface BotAvatarEditorProps {
  shape: BotAvatarShape
  color: BotAvatarColor
  onChange: (next: { shape: BotAvatarShape; color: BotAvatarColor }) => void
  compact?: boolean
  disabled?: boolean
}

export function BotAvatarEditor({
  shape,
  color,
  onChange,
  compact = false,
  disabled = false,
}: BotAvatarEditorProps) {
  const t = useT()
  const palette = COLOR_STYLES[color]
  const style = {
    '--avatar-color': palette.body,
    '--avatar-eye-color': palette.eye,
  } as CSSProperties
  return (
    <div className={`bot-avatar-editor ${compact ? 'is-compact' : ''}`} style={style}>
      <div className="bot-avatar-preview" aria-hidden="true">
        <BotAvatar shape={shape} color={color} seed="editor-preview" />
      </div>
      <div className="bot-avatar-controls">
        <div className="bot-avatar-control-row">
          <span className="bot-avatar-control-label">{t('Shape')}</span>
          <div className="bot-avatar-shapes" role="radiogroup" aria-label={t('Avatar shape')}>
            {BOT_AVATAR_SHAPES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={shape === entry.id}
                aria-label={t(entry.label)}
                title={t(entry.label)}
                disabled={disabled}
                className="bot-avatar-shape"
                onClick={() => onChange({ shape: entry.id, color })}
              >
                <BotAvatar shape={entry.id} color={color} seed={`shape-${entry.id}`} />
              </button>
            ))}
          </div>
        </div>
        <div className="bot-avatar-control-row">
          <span className="bot-avatar-control-label">{t('Color')}</span>
          <div className="bot-avatar-colors" role="radiogroup" aria-label={t('Avatar color')}>
            {BOT_AVATAR_COLORS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={color === entry.id}
                aria-label={t(entry.label)}
                title={t(entry.label)}
                disabled={disabled}
                className="bot-avatar-color"
                onClick={() => onChange({ shape, color: entry.id })}
              >
                <span
                  className="bot-avatar-color-dot"
                  style={{ '--dot': COLOR_STYLES[entry.id].body } as CSSProperties}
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
