import type { ReactNode } from 'react'

import type { ChatBackgroundTaskKind } from '@shared/client/types/chat'

function IconSvg({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <svg
      className={`chat-work-icon${className === undefined ? '' : ' ' + className}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

const SUBAGENT_PATHS = (
  <>
    <rect x="4" y="8" width="16" height="12" rx="2" />
    <path d="M12 8V4H8" />
    <circle cx="9" cy="14" r="1" />
    <circle cx="15" cy="14" r="1" />
  </>
)

export function SubagentIcon({ className }: { className?: string }) {
  return <IconSvg className={className}>{SUBAGENT_PATHS}</IconSvg>
}

export function BackgroundTaskIcon({
  kind,
  className,
}: {
  kind: ChatBackgroundTaskKind
  className?: string
}) {
  if (kind === 'agent') return <SubagentIcon className={className} />
  if (kind === 'command') {
    return (
      <IconSvg className={className}>
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
      </IconSvg>
    )
  }
  if (kind === 'monitor') {
    return (
      <IconSvg className={className}>
        <path d="M3 12h4l2-5 4 10 2-5h6" />
      </IconSvg>
    )
  }
  if (kind === 'workflow') {
    return (
      <IconSvg className={className}>
        <circle cx="6" cy="6" r="2" />
        <circle cx="18" cy="6" r="2" />
        <circle cx="12" cy="18" r="2" />
        <path d="M8 6h8M7.5 8l3.5 8M16.5 8L13 16" />
      </IconSvg>
    )
  }
  return (
    <IconSvg className={className}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l2.5 2" />
    </IconSvg>
  )
}

export function BackIcon({ className }: { className?: string }) {
  return (
    <IconSvg className={className}>
      <polyline points="15 18 9 12 15 6" />
    </IconSvg>
  )
}
