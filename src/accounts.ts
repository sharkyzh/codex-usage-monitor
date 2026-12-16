import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { MonitorError, type Snapshot } from './core'
import * as windows from './windows'
import * as macos from './macos'

const credentials = process.platform === 'darwin' ? macos : windows
export const passwordPrompt = credentials.passwordPrompt

export type Account = {
  id: string, provider: string, username: string, address: string, session: string, group?: string, password?: string
}
export type AccountInput = Omit<Account, 'id'> & { id?: string }
export type AccountState = { activeId: string | null, accounts: Account[] }

const maxAccounts = 20
const validId = /^[0-9a-f]{16}$/
const emptyState: AccountState = { activeId: null, accounts: [] }

function canonicalAddress(address: string) {
  const trimmed = address.trim()
  try { return new URL(trimmed).href.replace(/\/+$/, '') }
  catch { return trimmed.replace(/\/+$/, '') }
}

export function accountId(provider: string, address: string, username: string) {
  return createHash('sha256')
    .update(JSON.stringify([provider, canonicalAddress(address), username]))
    .digest('hex')
    .slice(0, 16)
}

function parseAccount(raw: unknown): Account {
  if (!raw || typeof raw !== 'object') throw new MonitorError('storage')
  const item = raw as Record<string, unknown>
  if (typeof item.provider !== 'string' || typeof item.username !== 'string' ||
      typeof item.address !== 'string' || typeof item.session !== 'string') {
    throw new MonitorError('storage')
  }
  const id = typeof item.id === 'string' && validId.test(item.id)
    ? item.id : accountId(item.provider, item.address, item.username)
  const group = typeof item.group === 'string' && item.group ? item.group : undefined
  return {
    id, provider: item.provider, username: item.username, address: item.address, session: item.session,
    ...(group ? { group } : {}),
    ...(typeof item.password === 'string' && item.password ? { password: item.password } : {})
  }
}

function parseState(raw: unknown): AccountState {
  if (!raw || typeof raw !== 'object') throw new MonitorError('storage')
  const data = raw as Record<string, unknown>
  if (!Array.isArray(data.accounts)) {
    const account = parseAccount(data)
    return { activeId: account.id, accounts: [account] }
  }
  const seen = new Set<string>()
  const accounts: Account[] = []
  for (const item of data.accounts) {
    const account = parseAccount(item)
    if (seen.has(account.id)) continue
    seen.add(account.id)
    accounts.push(account)
  }
  const activeId = typeof data.activeId === 'string' && seen.has(data.activeId)
    ? data.activeId : accounts[0]?.id ?? null
  return { activeId, accounts }
}

// Bind the disposable cache to the protected session, independent of the selected group.
function snapshotKey({ provider, username, address, session }: Omit<Account, 'id'>) {
  return createHash('sha256').update(JSON.stringify([provider, username, address, session])).digest()
}

export class AccountStore {
  private cipher?: string
  private state: AccountState = emptyState
  constructor(private readonly dir = join(
    process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
      : process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
    'CodexUsageMonitor'
  )) {}

  private snapshotPath(id: string) {
    if (!validId.test(id)) throw new MonitorError('invalid')
    return join(this.dir, `snapshot-${id}.dat`)
  }

  private async decryptSnapshot(path: string, account: Account): Promise<Snapshot | undefined> {
    try {
      const bytes = await readFile(path)
      if (bytes.length < 28) return
      const decipher = createDecipheriv('aes-256-gcm', snapshotKey(account), bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString())
    } catch { return undefined }
  }

  async readSnapshot(account: Account): Promise<Snapshot | undefined> {
    const id = validId.test(account.id) ? account.id : accountId(account.provider, account.address, account.username)
    return (await this.decryptSnapshot(this.snapshotPath(id), account))
      ?? (await this.decryptSnapshot(join(this.dir, 'snapshot.dat'), account))
  }

  async saveSnapshot(account: Account, snapshot: Snapshot) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', snapshotKey(account), nonce)
    const data = Buffer.concat([cipher.update(JSON.stringify(snapshot)), cipher.final()])
    const tmp = join(this.dir, randomUUID() + '.tmp')
    await writeFile(tmp, Buffer.concat([nonce, cipher.getAuthTag(), data]), { flag: 'wx', mode: 0o600 })
    await rename(tmp, this.snapshotPath(account.id))
    await unlink(join(this.dir, 'snapshot.dat')).catch(() => {})
  }

  async clearSnapshot(target?: string | Account) {
    const removeFile = async (path: string) => {
      await unlink(path).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[usage-monitor] cache clear failed')
      })
    }
    if (target) {
      const id = typeof target === 'string' ? target : target.id
      await removeFile(this.snapshotPath(id))
      if (typeof target !== 'string' && await this.decryptSnapshot(join(this.dir, 'snapshot.dat'), target)) {
        await removeFile(join(this.dir, 'snapshot.dat'))
      }
      return
    }
    await removeFile(join(this.dir, 'snapshot.dat'))
    const files = await readdir(this.dir).catch(() => [])
    await Promise.all(files.filter(f => /^snapshot-[0-9a-f]{16}\.dat$/.test(f)).map(f => removeFile(join(this.dir, f))))
  }

  private async withLock<T>(task: () => Promise<T>): Promise<T> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const lock = join(this.dir, 'account.lock')
    for (let attempt = 0; attempt < 200; attempt++) {
      try {
        await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
        try { return await task() }
        finally { await unlink(lock).catch(() => {}) }
      } catch (error) {
        if (error instanceof MonitorError) throw error
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new MonitorError('storage')
        const info = await stat(lock).catch(() => null)
        if (info && Date.now() - info.mtimeMs > 15000) await unlink(lock).catch(() => {})
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    }
    throw new MonitorError('storage')
  }

  private async writeState(state: AccountState) {
    try {
      const cipher = state.accounts.length
        ? await credentials.seal(JSON.stringify({ version: 2, activeId: state.activeId, accounts: state.accounts }), this.dir, !this.cipher)
        : ''
      if (state.accounts.length && !cipher) throw new MonitorError('storage')
      await mkdir(this.dir, { recursive: true, mode: 0o700 })
      const tmp = join(this.dir, randomUUID() + '.tmp')
      await writeFile(tmp, cipher, { flag: 'wx', mode: 0o600 })
      await rename(tmp, join(this.dir, 'account.dat'))
      this.cipher = cipher
      this.state = state
    } catch (error) {
      if (error instanceof MonitorError) throw error
      throw new MonitorError('storage')
    }
  }

  async readState(): Promise<AccountState> {
    try {
      const cipher = await readFile(join(this.dir, 'account.dat'), 'utf8')
      if (cipher !== this.cipher) {
        this.state = cipher ? parseState(JSON.parse(await credentials.unseal(cipher, this.dir))) : emptyState
        this.cipher = cipher
      }
      return this.state
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.cipher = undefined
        this.state = emptyState
        return emptyState
      }
      if (error instanceof MonitorError) throw error
      throw new MonitorError('storage')
    }
  }

  async read(): Promise<Account | undefined> {
    const { activeId, accounts } = await this.readState()
    return activeId ? accounts.find(a => a.id === activeId) : undefined
  }

  async upsert(input: AccountInput): Promise<AccountState> {
    return this.withLock(async () => {
      const current = await this.readState()
      const id = input.id && validId.test(input.id) ? input.id : accountId(input.provider, input.address, input.username)
      const existing = current.accounts.find(a => a.id === id)
      if (!existing && current.accounts.length >= maxAccounts) throw new MonitorError('invalid')
      const group = input.group ?? existing?.group
      const nextAccount: Account = {
        id, provider: input.provider, username: input.username, address: input.address, session: input.session,
        ...(group ? { group } : {}),
        ...(input.password ? { password: input.password } : {})
      }
      const accounts = existing
        ? current.accounts.map(a => a.id === id ? nextAccount : a)
        : [...current.accounts, nextAccount]
      const next: AccountState = { activeId: id, accounts }
      await this.writeState(next)
      if (existing && existing.session !== nextAccount.session) await this.clearSnapshot(existing)
      return next
    })
  }

  // A delayed login must not revive a removed account or undo a manual change.
  async updateLogin(id: string, change: { previous: Account, session: string } | { previous?: Account, forget: true }) {
    return this.withLock(async () => {
      const current = await this.readState()
      const account = current.accounts.find(a => a.id === id)
      if (!account) throw new MonitorError('expired')
      const { previous } = change
      if (previous && (previous.session !== account.session || previous.password !== account.password)) {
        return account
      }
      const updated = { ...account }
      if ('forget' in change) delete updated.password
      else updated.session = change.session
      await this.writeState({ ...current, accounts: current.accounts.map(a => a.id === id ? updated : a) })
      if (updated.session !== account.session) await this.clearSnapshot(account)
      return updated
    })
  }

  async activate(id: string): Promise<AccountState> {
    return this.withLock(async () => {
      const current = await this.readState()
      if (!current.accounts.some(a => a.id === id)) throw new MonitorError('invalid')
      if (current.activeId === id) return current
      const next: AccountState = { activeId: id, accounts: current.accounts }
      await this.writeState(next)
      return next
    })
  }

  async setGroup(id: string, group: string): Promise<AccountState> {
    return this.withLock(async () => {
      const current = await this.readState()
      if (!current.accounts.some(a => a.id === id)) throw new MonitorError('expired')
      const accounts = current.accounts.map(a => a.id === id ? { ...a, group } : a)
      const next: AccountState = { activeId: current.activeId, accounts }
      await this.writeState(next)
      return next
    })
  }

  async remove(id?: string): Promise<AccountState> {
    return this.withLock(async () => {
      if (!id) {
        await this.writeState(emptyState)
        await this.clearSnapshot()
        return emptyState
      }
      const current = await this.readState()
      const index = current.accounts.findIndex(a => a.id === id)
      if (index === -1) return current
      const removed = current.accounts[index]
      const accounts = current.accounts.filter(a => a.id !== id)
      const activeId = current.activeId === id
        ? (accounts[index]?.id ?? accounts[index - 1]?.id ?? null)
        : current.activeId
      const next: AccountState = { activeId, accounts }
      await this.writeState(next)
      await this.clearSnapshot(removed)
      return next
    })
  }

  async save(account?: AccountInput) {
    if (account) await this.upsert(account)
    else await this.remove()
  }
}
