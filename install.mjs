import { execSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'

process.chdir(import.meta.dirname)
const root = process.cwd()
const marketplace = 'usage-monitor-local'

function codexJson(command) {
  return JSON.parse(execSync(command, { encoding:'utf8', stdio:['ignore','pipe','inherit'] }))
}

try {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 16)) throw new Error('请安装 Node.js 22.16 或更高版本。')
  const { marketplaces } = codexJson('codex plugin marketplace list --json')
  const existing = marketplaces.find(m => m.name === marketplace)
  if (existing && (!existsSync(existing.root) ||
      relative(realpathSync.native(existing.root), realpathSync.native(root)) !== '')) {
    throw new Error('同名市场已指向 ' + existing.root + '。请核对目录，未更改市场配置。')
  }

  if (!existsSync('node_modules')) {
    console.log('正在安装项目依赖…')
    execSync('npm ci --ignore-scripts --no-audit --no-fund', { stdio:'inherit' })
  }
  execSync('npm run build', { stdio:'inherit' })
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  if (!existing) {
    console.log('正在注册本地市场…')
    codexJson('codex plugin marketplace add . --json')
  }
  console.log('正在安装或更新 Usage Monitor ' + version + '…')
  const result = codexJson('codex plugin add usage-monitor@usage-monitor-local --json')
  if (result.version !== version) {
    throw new Error('安装版本不一致，预期 ' + version + '，实际 ' + result.version)
  }
  for (const file of ['.codex-plugin/plugin.json', '.mcp.json', 'server.cjs', 'panel.html']) {
    const source = readFileSync(join('plugins/usage-monitor', file))
    if (!source.equals(readFileSync(join(result.installedPath, file)))) {
      throw new Error('安装文件与构建结果不一致，文件为 ' + file)
    }
  }
  console.log('已安装并验证 Usage Monitor ' + version + '\n' + result.installedPath)
  console.log('请重新启动 Codex 桌面客户端以加载新版本。')
} catch (error) {
  console.error('安装未完成。' + error.message)
  process.exitCode = 1
}
