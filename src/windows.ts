import { spawn } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { MonitorError, type Snapshot } from './core'

// Only fixed scripts run. Inputs, including the session, travel over anonymous pipes.
function run(script: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new MonitorError('storage'))
    const shell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const child = spawn(shell, ['-NoProfile', '-STA', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); " + script
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    const fail = () => reject(new MonitorError('storage'))
    child.once('error', fail)
    child.stdin.once('error', fail)
    let result = ''
    child.stdout.on('data', part => result += part)
    child.once('close', code => code === 0 ? resolve(result.trim()) : fail())
    child.stdin.end(Buffer.from(input).toString('base64'))
  })
}

export async function passwordPrompt(address: string, username: string) {
  const result = await run(String.raw`
    Add-Type -AssemblyName PresentationFramework
    $w = New-Object Windows.Window
    $w.Title = 'Usage Monitor'
    $w.SizeToContent = 'Height'
    $w.Width = 420
    $w.WindowStartupLocation = 'CenterScreen'
    $w.ResizeMode = 'NoResize'
    $w.Topmost = $true
    $p = New-Object Windows.Controls.StackPanel
    $p.Margin = '20'
    $w.Content = $p
    $label = New-Object Windows.Controls.TextBlock
    $label.TextWrapping = 'Wrap'
    $label.Text = [Text.Encoding]::UTF8.GetString($bytes)
    [void]$p.Children.Add($label)
    $box = New-Object Windows.Controls.PasswordBox
    $box.Margin = '0,12,0,16'
    $box.Padding = '6'
    [void]$p.Children.Add($box)
    $ok = New-Object Windows.Controls.Button
    $ok.Content = 'Sign in'
    $ok.IsDefault = $true
    $ok.Padding = '10,6'
    $ok.Add_Click({ $w.DialogResult = $true })
    [void]$p.Children.Add($ok)
    $w.Add_ContentRendered({ [void]$box.Focus() })
    if ($w.ShowDialog()) { [Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($box.Password))) }
  `, '确认登录地址和账号后输入密码\n' + address + '\n' + username + '\n密码仅用于本次登录。')
  return Buffer.from(result, 'base64').toString()
}

const dpapi = 'Add-Type -AssemblyName System.Security; $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser; '
export async function seal(text: string) {
  return run(dpapi + '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes,$null,$scope)))', text)
}
export async function unseal(cipher: string) {
  const value = await run(dpapi + '$payload=[Convert]::FromBase64String([Text.Encoding]::UTF8.GetString($bytes)); [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($payload,$null,$scope)))', cipher)
  return Buffer.from(value, 'base64').toString()
}

export type Account = { provider: string, username: string, address: string, session: string, group?: string }

// Bind the disposable cache to the DPAPI-protected session, independent of the selected group.
function snapshotKey({ provider, username, address, session }: Account) {
  return createHash('sha256').update(JSON.stringify([provider, username, address, session])).digest()
}

export class AccountStore {
  private cipher?: string
  private current?: Account
  constructor(private readonly dir = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'CodexUsageMonitor')) {}

  async readSnapshot(account: Account): Promise<Snapshot | undefined> {
    try {
      const bytes = await readFile(join(this.dir, 'snapshot.dat'))
      if (bytes.length < 28) return
      const decipher = createDecipheriv('aes-256-gcm', snapshotKey(account), bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString())
    } catch { return undefined }
  }

  async saveSnapshot(account: Account, snapshot: Snapshot) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', snapshotKey(account), nonce)
    const data = Buffer.concat([cipher.update(JSON.stringify(snapshot)), cipher.final()])
    await writeFile(join(this.dir, 'snapshot.dat'), Buffer.concat([nonce, cipher.getAuthTag(), data]))
  }

  async clearSnapshot() {
    await writeFile(join(this.dir, 'snapshot.dat'), '').catch(() => console.error('[usage-monitor] cache clear failed'))
  }

  async read() {
    try {
      const cipher = await readFile(join(this.dir, 'account.dat'), 'utf8')
      if (cipher !== this.cipher) {
        this.current = cipher ? JSON.parse(await unseal(cipher)) : undefined
        this.cipher = cipher
      }
      return this.current
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw new MonitorError('storage')
    }
  }

  async save(account?: Account) {
    try {
      const cipher = account ? await seal(JSON.stringify(account)) : ''
      if (account && !cipher) throw new MonitorError('storage')
      await mkdir(this.dir, { recursive: true })
      const tmp = join(this.dir, randomUUID() + '.tmp')
      await writeFile(tmp, cipher, { flag: 'wx' })
      await rename(tmp, join(this.dir, 'account.dat'))
      if (!account || account.session !== this.current?.session) await this.clearSnapshot()
      this.cipher = cipher
      this.current = account
    } catch { throw new MonitorError('storage') }
  }
}
