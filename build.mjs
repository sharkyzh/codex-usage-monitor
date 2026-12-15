import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'
import pkg from './package.json' with { type: 'json' }

const dest = 'plugins/usage-monitor/'
const { version } = pkg
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)) {
  throw new Error('请检查 package.json 中的版本号，例如 1.1.3')
}

async function syncVersion(path, update) {
  const original = await readFile(path, 'utf8')
  const newline = original.includes('\r\n') ? '\r\n' : '\n'
  const updated = update(original).replace(/\r?\n/g, newline)
  if (updated !== original) await writeFile(path, updated)
}

function updatePackage(text) {
  const data = JSON.parse(text)
  data.version = version
  if (data.packages) data.packages[''].version = version
  return JSON.stringify(data, null, 2) + '\n'
}

const common = { bundle: true, minify: true, legalComments: 'eof' }
await build({ ...common, entryPoints: ['src/server.ts'], platform: 'node', target: 'node22',
  format: 'cjs', outfile: dest + 'server.cjs' })
const client = await build({ ...common, entryPoints: ['src/ui/main.ts'], platform: 'browser',
  format: 'iife', write: false })
const page = await readFile('src/ui/index.html', 'utf8')
const css = await readFile('src/ui/style.css', 'utf8')
await writeFile(dest + 'panel.html', page.replace('/*styles*/', () => css)
  .replace('/*bundle*/', () => client.outputFiles[0].text))
await syncVersion('package-lock.json', updatePackage)
await syncVersion('README.md', text => text.replace(/^# Usage Monitor \S+/, '# Usage Monitor ' + version))
await syncVersion(dest + '.codex-plugin/plugin.json', updatePackage)
console.log('Usage Monitor ' + version + ' 构建完成')
