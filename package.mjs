import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import pkg from './package.json' with { type: 'json' }

const files = [
  'install.cmd', 'install.mjs', 'README.md', 'docs/preview.png',
  '.agents/plugins/marketplace.json',
  'plugins/usage-monitor/.codex-plugin/plugin.json',
  'plugins/usage-monitor/.mcp.json',
  'plugins/usage-monitor/server.cjs',
  'plugins/usage-monitor/panel.html'
]
const name = 'usage-monitor-v' + pkg.version + '.zip'
const zip = join('artifacts', name)
mkdirSync('artifacts', { recursive:true })
// 两个平台都使用系统 bsdtar。通过 mtree 在 Windows 打包时也保留 Mac 入口的执行位。
const tar = process.platform === 'darwin' ? '/usr/bin/tar' : join(process.env.SystemRoot, 'System32', 'tar.exe')
execFileSync(tar, ['-a', '-cf', zip, ...files, '@-'], {
  input: '#mtree\ninstall.command type=file mode=0755 contents=install.command\n',
  stdio: ['pipe', 'inherit', 'inherit']
})
const hash = createHash('sha256').update(readFileSync(zip)).digest('hex')
writeFileSync(zip + '.sha256', hash + '  ' + name + '\n')
console.log('安装包已生成：' + zip + '\nSHA-256：' + hash)
