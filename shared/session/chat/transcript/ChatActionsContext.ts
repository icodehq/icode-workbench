import { createContext, useContext } from 'react'

export interface ChatActionsContextValue {
  scrollMessageToTop: (element: HTMLElement | null) => void
}

const noopScroll = (): void => undefined

export const ChatActionsContext = createContext<ChatActionsContextValue>({
  scrollMessageToTop: noopScroll,
})

export function useChatActionsContext(): ChatActionsContextValue {
  return useContext(ChatActionsContext)
}
