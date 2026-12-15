import type { Problem, Snapshot } from './core'

export interface AccountSummary {
  id: string
  username: string
  address: string
  provider: string
  group?: string
}

export interface PanelState {
  sources: { id: string, name: string }[]
  account?: AccountSummary
  accounts?: AccountSummary[]
  snapshot?: Snapshot
  error?: Problem
}
