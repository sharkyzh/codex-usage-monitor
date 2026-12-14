import type { Problem, Snapshot } from './core'

export interface PanelState {
  sources: { id: string, name: string }[]
  account?: { username: string, address: string, provider: string, group?: string }
  snapshot?: Snapshot
  error?: Problem
}
