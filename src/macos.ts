import { execFile } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { MonitorError } from './core'

// Keep prompts and secrets out of argv. Never forward the child process error or stderr.
function run(file: string, args: string[], input: string, timeout: number, allowMissing = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new MonitorError('storage'))
    const child = execFile(file, args, { timeout, encoding: 'utf8' }, (error, stdout) => {
      if (!error) {
        if (allowMissing && !stdout.trim()) return fail()
        return resolve(stdout.trim())
      }
      // errSecItemNotFound (-25300), truncated to the process exit status.
      if (allowMissing && error.code === 44) return resolve('')
      fail()
    })
    child.stdin!.once('error', fail)
    child.stdin!.end(input)
  })
}

const dialog = `
  use framework "Foundation"
  use scripting additions
  set inputStream to current application's NSFileHandle's fileHandleWithStandardInput()
  set promptData to inputStream's readDataToEndOfFile()
  set promptText to current application's NSString's alloc()'s initWithData:promptData encoding:(current application's NSUTF8StringEncoding)
  try
    set answerRecord to display dialog (promptText as text) with title "Usage Monitor" default answer "" with hidden answer buttons {"取消", "登录"} default button 2 cancel button 1 giving up after 120
    if gave up of answerRecord then return ""
    set secret to current application's NSString's stringWithString:(text returned of answerRecord)
    return ((secret's dataUsingEncoding:(current application's NSUTF8StringEncoding))'s base64EncodedStringWithOptions:0) as text
  on error number -128
    return ""
  end try
`

export async function passwordPrompt(address: string, username: string, autoLogin = false) {
  const prompt = '确认登录地址和账号后输入密码\n' + address + '\n' + username + '\n' +
    (autoLogin ? '登录成功后将在本机加密保存密码，用于自动登录。' : '密码仅用于本次登录。')
  const result = await run('/usr/bin/osascript', ['-e', dialog], prompt, 125_000)
  return Buffer.from(result, 'base64').toString()
}

async function keychainKey(dir: string, create: boolean) {
  const security = '/usr/bin/security'
  const account = createHash('sha256').update(dir).digest('hex')
  const item = ['-s', 'CodexUsageMonitor', '-a', account]
  const find = ['find-generic-password', ...item, '-w']
  let value = await run(security, find, '', 4000, create)
  if (!value && create) {
    // Only fixed labels and hex strings enter interactive mode. Never replace an existing key.
    const key = randomBytes(32).toString('hex')
    await run(security, ['-i'], `add-generic-password ${item.join(' ')} -w ${key}\n`, 4000)
    value = await run(security, find, '', 4000)
  }
  if (!/^[0-9a-f]{64}$/.test(value)) throw new MonitorError('storage')
  return Buffer.from(value, 'hex')
}

export async function seal(text: string, dir: string, create: boolean) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', await keychainKey(dir, create), nonce)
  const data = Buffer.concat([cipher.update(text), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64')
}

export async function unseal(cipher: string, dir: string) {
  const bytes = Buffer.from(cipher, 'base64')
  if (bytes.length < 28) throw new MonitorError('storage')
  const key = await keychainKey(dir, false)
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()
}
