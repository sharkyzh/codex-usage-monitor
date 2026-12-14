import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'

const dest = 'plugins/usage-monitor/'
const common = { bundle: true, minify: true, legalComments: 'eof' }
await build({ ...common, entryPoints: ['src/server.ts'], platform: 'node', target: 'node22',
  format: 'cjs', outfile: dest + 'server.cjs' })
const client = await build({ ...common, entryPoints: ['src/ui/main.ts'], platform: 'browser',
  format: 'iife', write: false })
const page = await readFile('src/ui/index.html', 'utf8')
const css = await readFile('src/ui/style.css', 'utf8')
await writeFile(dest + 'panel.html', page.replace('/*styles*/', () => css)
  .replace('/*bundle*/', () => client.outputFiles[0].text))
