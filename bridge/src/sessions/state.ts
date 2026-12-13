export type SessionState =
  | 'creating'
  | 'active'
  | 'waiting_input'
  | 'closing'
  | 'closed'
  | 'failed'

export type TurnState =
  | 'pending'
  | 'streaming'
  | 'waiting_input'
  | 'completed'
  | 'cancelled'
  | 'failed'

export type RequestState = 'pending' | 'answered' | 'expired' | 'cancelled'

export interface TurnRecord {
  id: string
  state: TurnState
  startedAt: number
  endedAt: number | null
}

export class SessionStateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionStateError'
  }
}
