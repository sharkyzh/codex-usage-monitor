import type { ProviderDefinition } from '../core'
import { proxy } from './proxy'

export const providers = new Map<string, ProviderDefinition>([
  ['codex-proxy-rs', proxy]
])
