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
// 使用 Windows 自带的 bsdtar，避免 Git Bash 中的 GNU tar 生成非 ZIP 格式。
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe')
execFileSync(tar, ['-a', '-cf', zip, ...files], { stdio:'inherit' })
const hash = createHash('sha256').update(readFileSync(zip)).digest('hex')
writeFileSync(zip + '.sha256', hash + '  ' + name + '\n')
console.log('安装包已生成：' + zip + '\nSHA-256：' + hash)
