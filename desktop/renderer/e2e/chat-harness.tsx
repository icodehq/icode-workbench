import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { dispatchChatEvents } from '@shared/chat/events'
import type { ChatEvent } from '@shared/client/types/chat'
import { applyMotionPreference } from '@shared/motion/motion-preference'
import { ChatSessionPane } from '@shared/session/chat/ChatSessionPane'
import type { SessionStatusLabels } from '@shared/session/SessionStatusView'
import type { SessionTranslate } from '@shared/session/session-status'
import '../src/styles.css'
import './harness.css'
import 'katex/dist/katex.min.css'

const params = new URLSearchParams(window.location.search)
const hostId = params.get('hostId') ?? 'hst_e2e'
const sessionId = params.get('sessionId') ?? 'ses_e2e'
const workspaceRoot = params.get('workspaceRoot') ?? undefined
applyMotionPreference()
const theme = params.get('theme')
if (theme === 'light' || theme === 'dark') {
  document.documentElement.dataset.theme = theme
}

const labels: SessionStatusLabels = {
  loading: 'Loading',
  loadFailedTitle: 'Load failed',
  restartFresh: 'Restart',
  closeTab: 'Close',
  moreActions: 'More',
  retry: 'Retry',
  remove: 'Remove',
  stop: 'Stop',
  resume: 'Resume',
  hostOffline: 'Host offline',
}

const translate: SessionTranslate = (key: string, vars?: Record<string, string | number>) => {
  if (vars === undefined) return key
  return key.replace(/\{(\w+)\}/g, (match, name: string) =>
    vars[name] === undefined ? match : String(vars[name]))
}

function Harness() {
  const [visible, setVisible] = useState(params.get('visible') !== '0')
  const showControls = params.get('controls') === '1'
  useEffect(() => {
    let cancelled = false
    let since = 0
    const poll = async (): Promise<void> => {
      try {
        const response = await fetch(
          `/v1/e2e/events?hostId=${encodeURIComponent(hostId)}&sessionId=${encodeURIComponent(sessionId)}&since=${since}`,
        )
        if (response.ok) {
          const body = await response.json() as { seq: number; events: ChatEvent[] }
          if (body.events.length > 0) {
            since = body.seq
            dispatchChatEvents(hostId, body.events)
          }
        }
      } catch {
        // The fixture may be restarting; keep polling.
      }
      if (!cancelled) window.setTimeout(() => void poll(), 60)
    }
    void poll()
    return () => { cancelled = true }
  }, [])

  return (
    <>
      {showControls ? (
        <button type="button" onClick={() => setVisible((value) => !value)}>
          {visible ? 'Hide pane' : 'Show pane'}
        </button>
      ) : null}
      <div className={visible ? 'flex h-dvh min-h-0 flex-col bg-canvas' : 'hidden'}>
        <ChatSessionPane
          hostId={hostId}
          sessionId={sessionId}
          title="E2E chat"
          visible={visible}
          isAdmin
          {...(workspaceRoot === undefined ? {} : { workspaceRoot })}
          labels={labels}
          translate={translate}
          onSessionSnapshot={() => undefined}
          onAction={() => undefined}
        />
      </div>
    </>
  )
}

const root = document.getElementById('root')
if (root === null) throw new Error('missing #root')
createRoot(root).render(<Harness />)
