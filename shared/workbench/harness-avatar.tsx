import { useId } from 'react'

/**
 * Harness identity for session rows. The core agents and the shell use their
 * own marks; any other harness (the catalog keeps growing) falls back to a
 * letter tile, so a new agent never renders an empty hole.
 *
 * Claude and Codex artwork comes from the frozen workbench prototype
 * (design/workbench-v2.html); the marks are used only to identify the tools
 * they belong to (see NOTICE).
 */

const HARNESS_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'Pi',
  antigravity: 'Antigravity',
  shell: 'Shell',
}

/** Brand colors match the marks; they are identity, not theme tokens. */
const BRAND_TILES: Record<string, string> = {
  opencode: '#9a86ff',
  pi: '#62b89a',
  shell: 'var(--ic-muted)',
}

const CLAUDE_TILE_BACKGROUND =
  'radial-gradient(120% 120% at 30% 18%, #fffaf5 0, #f3e7dc 58%, #e7d4c5 100%)'

export interface HarnessAvatarProps {
  harness: string
  size?: number
  className?: string
}

export function harnessLabel(harness: string): string {
  return HARNESS_LABELS[harness] ?? (harness || 'Unknown')
}

function ClaudeMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#D97757"
        fillRule="nonzero"
        d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
      />
    </svg>
  )
}

function CodexMark({ size }: { size: number }) {
  const gradientId = `harness-codex-${useId().replace(/:/g, '')}`
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#fff"
        d="M19.503 0H4.496A4.496 4.496 0 000 4.496v15.007A4.496 4.496 0 004.496 24h15.007A4.496 4.496 0 0024 19.503V4.496A4.496 4.496 0 0019.503 0z"
      />
      <path
        fill={`url(#${gradientId})`}
        d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"
      />
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21">
          <stop stopColor="#B1A7FF" />
          <stop offset=".5" stopColor="#7A9DFF" />
          <stop offset="1" stopColor="#3941FF" />
        </linearGradient>
      </defs>
    </svg>
  )
}

function AntigravityMark({ size }: { size: number }) {
  const gradientId = `harness-antigravity-${useId().replace(/:/g, '')}`
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient
          id={gradientId}
          x1="8"
          y1="60"
          x2="56"
          y2="8"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#2F7DF6" />
          <stop offset="0.2" stopColor="#22B8D8" />
          <stop offset="0.38" stopColor="#7CCB4A" />
          <stop offset="0.52" stopColor="#F6C344" />
          <stop offset="0.64" stopColor="#F26B3A" />
          <stop offset="0.76" stopColor="#E43F58" />
          <stop offset="0.88" stopColor="#A855F7" />
          <stop offset="1" stopColor="#3B82F6" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${gradientId})`}
        d="M4 63.5C4 62.6 4.4 61.2 4.9 59.8L17.3 20.2C20.3 10 25.4 3 32 3C38.6 3 43.7 10 46.7 20.2L59.1 59.8C59.6 61.2 60 62.6 60 63.5C60 63.8 59.8 64 59.5 64H46.2C45.8 64 45.5 63.8 45.3 63.4L32 37.5L18.7 63.4C18.5 63.8 18.2 64 17.8 64H4.5C4.2 64 4 63.8 4 63.5Z"
      />
    </svg>
  )
}

function GlyphMark({ harness, size }: { harness: string; size: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: '#fff',
    strokeWidth: 2.2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }
  if (harness === 'opencode') {
    return (
      <svg {...common}>
        <path d="m8 6-5 6 5 6M16 6l5 6-5 6M13.5 5l-3 14" />
      </svg>
    )
  }
  if (harness === 'pi') {
    return (
      <svg {...common}>
        <path d="M6.5 7.5h11M9.5 7.5V17M14.5 7.5V17" />
      </svg>
    )
  }
  return (
    <svg {...common}>
      <path d="m7 8 4.5 4L7 16M13.5 16H17" />
    </svg>
  )
}

export function HarnessAvatar({ harness, size = 20, className = '' }: HarnessAvatarProps) {
  const label = harnessLabel(harness)
  const radius = Math.round(size * 0.3)
  const shell = {
    width: size,
    height: size,
    borderRadius: radius,
  } as const

  if (harness === 'claude') {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={`inline-flex shrink-0 items-center justify-center ${className}`}
        style={{
          ...shell,
          backgroundImage: CLAUDE_TILE_BACKGROUND,
          boxShadow: 'inset 0 0 0 1px rgba(80, 45, 25, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.6)',
        }}
      >
        <ClaudeMark size={Math.round(size * 0.8)} />
      </span>
    )
  }

  if (harness === 'codex') {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={`inline-flex shrink-0 items-center justify-center ${className}`}
        style={shell}
      >
        <CodexMark size={size} />
      </span>
    )
  }

  if (harness === 'antigravity') {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={`inline-flex shrink-0 items-center justify-center ${className}`}
        style={{
          ...shell,
          backgroundColor: '#ffffff',
          boxShadow: 'inset 0 0 0 1px rgba(20, 30, 50, 0.1)',
        }}
      >
        <AntigravityMark size={Math.round(size * 0.84)} />
      </span>
    )
  }

  const tile = BRAND_TILES[harness]
  if (tile !== undefined) {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={`inline-flex shrink-0 items-center justify-center ${className}`}
        style={{ ...shell, backgroundColor: tile }}
      >
        <GlyphMark harness={harness} size={Math.round(size * 0.62)} />
      </span>
    )
  }

  const initial = (harness.trim().charAt(0) || '?').toUpperCase()
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-flex shrink-0 items-center justify-center font-bold text-white ${className}`}
      style={{
        ...shell,
        backgroundColor: 'var(--ic-muted)',
        fontSize: Math.max(9, Math.round(size * 0.45)),
        lineHeight: 1,
      }}
    >
      {initial}
    </span>
  )
}
