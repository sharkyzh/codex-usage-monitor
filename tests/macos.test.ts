import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { expect, test, vi } from 'vitest'
import { passwordPrompt, seal, unseal } from '../src/macos'

// Simulate the two system commands without opening a dialog or touching a keychain.
const calls: { file: string, args: string[], input: string }[] = []
let reply: (args: string[], input: string) => string | number
vi.mock('node:child_process', () => ({
  execFile(file: string, args: string[], _: unknown, done: (error: unknown, output: string) => void) {
    return { stdin: {
      once() {},
      end(input: string) {
        calls.push({ file, args, input })
        const result = reply(args, input)
        if (typeof result === 'number') done({ code:result }, '')
        else done(null, result)
      }
    } }
  }
}))

test('native dialog keeps account details out of argv, preserves password whitespace and supports cancellation', async () => {
  const password = '  模拟密码 $ " \t '
  reply = () => Buffer.from(password).toString('base64') + '\n'
  expect(await passwordPrompt('https://test.invalid', 'fixture-user')).toBe(password)
  const { file, args, input } = calls.at(-1)!
  expect(file).toBe('/usr/bin/osascript')
  expect(input).toContain('https://test.invalid\nfixture-user')
  expect(input).toContain('密码仅用于本次登录')
  expect(await passwordPrompt('https://test.invalid', 'fixture-user', true)).toBe(password)
  expect(calls.at(-1)!.input).toContain('加密保存密码')
  expect(args.join(' ')).not.toMatch(/test\.invalid|fixture-user/)
  expect(args[1]).toContain('hidden answer')
  if (process.platform === 'darwin') {
    const { execFileSync } = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    await mkdir('artifacts', { recursive:true })
    execFileSync('/usr/bin/osacompile', ['-o', 'artifacts/dialog-' + randomUUID() + '.scpt', ...args])
  }
  reply = () => ''
  expect(await passwordPrompt('https://test.invalid', 'fixture-user')).toBe('')
  reply = () => 1
  await expect(passwordPrompt('https://test.invalid', 'fixture-user')).rejects.toMatchObject({ problem:'storage' })
})

test('macOS encrypts each session with a fresh nonce and rejects tampering and missing keys', async () => {
  calls.length = 0
  let key = ''
  reply = (args, input) => {
    if (args[0] === 'find-generic-password') return key || 44
    if (args[0] !== '-i') return 1
    key = input.match(/ -w ([0-9a-f]{64})\n$/)?.[1] ?? ''
    return ''
  }
  const session = '模拟会话/fixture-session'
  const dir = '/tmp/fixture dir'
  const encrypted = await seal(session, dir, true)
  expect(encrypted).not.toContain('fixture')
  expect(await seal(session, dir, false)).not.toBe(encrypted)
  expect(await unseal(encrypted, dir)).toBe(session)
  expect(calls.filter(c => c.input)).toHaveLength(1)
  expect(calls.every(c => c.file === '/usr/bin/security' && !c.args.join(' ').includes(key))).toBe(true)
  const bytes = Buffer.from(encrypted, 'base64')
  bytes[28] ^= 1
  await expect(unseal(bytes.toString('base64'), dir)).rejects.toThrow()
  calls.length = 0
  key = ''
  await expect(unseal(encrypted, dir)).rejects.toMatchObject({ problem:'storage' })
  await expect(seal(session, dir, false)).rejects.toMatchObject({ problem:'storage' })
  for (const invalid of [1, '', 'invalid-key']) {
    reply = () => invalid
    await expect(seal(session, dir, true)).rejects.toMatchObject({ problem:'storage' })
  }
  expect(calls.every(c => c.args[0] === 'find-generic-password')).toBe(true)
})
