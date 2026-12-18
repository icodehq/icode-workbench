import { DEMO_FINGERPRINT, DEMO_HOST, handleDemoRequest, openDemoSocket } from '../preview/demo'
import type { Transport } from './types'

/**
 * Web preview transport. Browsers cannot pin peer certificates, so real
 * desktop pairing stays native-only; the H5 preview serves the demo desktop.
 */
export const nativeTransport: Transport = {
  request: async (input) => {
    const host = new URL(input.url).hostname
    if (host === DEMO_HOST || input.fingerprint === DEMO_FINGERPRINT) {
      return handleDemoRequest(input)
    }
    throw new Error(
      'Web preview cannot pin a desktop certificate. Use the demo desktop, or run the native app to pair with your computer.',
    )
  },
  openSocket: (input, handlers) => {
    if (new URL(input.url).hostname === DEMO_HOST || input.fingerprint === DEMO_FINGERPRINT) {
      return openDemoSocket(input.url, handlers)
    }
    setTimeout(() => {
      handlers.onError?.('Web preview cannot open a pinned desktop socket. Use the demo desktop, or run the native app.')
      handlers.onClose?.()
    }, 0)
    return () => undefined
  },
}
