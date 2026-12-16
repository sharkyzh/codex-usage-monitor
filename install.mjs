import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { homedir } from 'node:os'

const marketplace = 'usage-monitor-local'
const plugin = 'plugins/usage-monitor'
const files = ['.codex-plugin/plugin.json', '.mcp.json', 'server.cjs', 'panel.html']

function codexJson(command) {
  return JSON.parse(execSync(command, { encoding:'utf8', stdio:['ignore','pipe','inherit'] }))
}

function installBundle(root) {
  const paths = ['.agents/plugins/marketplace.json', ...files.map(file => join(plugin, file))]
  // 先读取完整安装包，避免解压不全时覆盖原有版本。
  const entries = paths.map(path => [path, readFileSync(path)])
  for (const [path, data] of entries) {
    const dest = join(root, path)
    mkdirSync(dirname(dest), { recursive:true })
    writeFileSync(dest, data)
  }
  process.chdir(root)
}

try {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 16)) throw new Error('请安装 Node.js 22.16 或更高版本。')
  process.chdir(import.meta.dirname)
  const source = existsSync('package.json')
  if (!['win32', 'darwin'].includes(process.platform)) throw new Error('仅支持 Windows 和 macOS。')
  const data = process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : process.env.LOCALAPPDATA
  if (!source && !data) throw new Error('找不到本地应用数据目录。')
  const root = source ? process.cwd() : join(data, 'CodexUsageMonitor', 'marketplace')
  const { marketplaces } = codexJson('codex plugin marketplace list --json')
  const existing = marketplaces.find(m => m.name === marketplace)
  if (existing && (!existsSync(existing.root) || !existsSync(root) ||
      relative(realpathSync.native(existing.root), realpathSync.native(root)) !== '')) {
    throw new Error('同名市场已指向 ' + existing.root + '。请沿用原安装方式更新，未更改市场配置。')
  }

  if (source) {
    if (!existsSync('node_modules')) {
      console.log('正在安装项目依赖…')
      execSync('npm ci --ignore-scripts --no-audit --no-fund', { stdio:'inherit' })
    }
    execSync('npm run build', { stdio:'inherit' })
  }
  const { version } = JSON.parse(readFileSync(join(plugin, '.codex-plugin/plugin.json'), 'utf8'))
  if (!source) installBundle(root)
  if (!existing) {
    console.log('正在注册本地市场…')
    codexJson('codex plugin marketplace add . --json')
  }
  console.log('正在安装或更新 Usage Monitor ' + version + '…')
  const result = codexJson('codex plugin add usage-monitor@usage-monitor-local --json')
  if (result.version !== version) {
    throw new Error('安装版本不一致，预期 ' + version + '，实际 ' + result.version)
  }
  for (const file of files) {
    const original = readFileSync(join(import.meta.dirname, plugin, file))
    if (!original.equals(readFileSync(join(result.installedPath, file)))) {
      throw new Error('安装文件与构建结果不一致，文件为 ' + file)
    }
  }
  console.log('已安装并验证 Usage Monitor ' + version + '\n' + result.installedPath)
  console.log('请重新启动 Codex 桌面客户端以加载新版本。')
} catch (error) {
  console.error('安装未完成。' + error.message)
  process.exitCode = 1
}
