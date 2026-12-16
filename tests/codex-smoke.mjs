import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { strict as assert } from 'node:assert'
const home = resolve(process.argv.includes('--zip') ? 'artifacts/codex-zip-test' : 'artifacts/codex-test')
const mac = process.platform === 'darwin'
const env = { ...process.env, CODEX_HOME:home, ...(mac ? { HOME:home } : { LOCALAPPDATA:home }) }
const child = spawn(mac ? 'codex' : 'powershell.exe', mac ? ['app-server'] : ['-NoProfile','-Command','codex app-server'],
  {env,windowsHide:true,stdio:['pipe','pipe','pipe']})
child.stderr.on('data', chunk => {
  for (const line of chunk.toString().split('\n')) {
    if (/usage-monitor|server.cjs|Cannot find module/.test(line)) console.error(line.slice(0,450))
  }
})
const send = msg => child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n')
const timer = setTimeout(() => {child.stdin.end();process.exitCode=1}, 20000)
send({id:1,method:'initialize',params:{clientInfo:{name:'local_test',title:'Local test',version:'1.0.0'},capabilities:{experimentalApi:true}}})
let checked = false
try {
  for await (const line of createInterface({input:child.stdout})) {
    if (!line.startsWith('{')) continue
    const msg=JSON.parse(line)
    if(msg.error) throw Error(JSON.stringify(msg.error).slice(0,400))
    if(msg.id===1){
      send({method:'initialized',params:{}})
      send({id:2,method:'mcpServerStatus/list',params:{}})
    }
    if(msg.id===2){
      const entries=msg.result.data.filter(x=>x.name.includes('usage-monitor'))
      console.log(entries.map(x=>[x.name,Object.keys(x.tools)]))
      const tools = entries[0]?.tools
      assert.ok(tools?.show_monitor)
      assert.deepEqual(tools.show_monitor._meta['openai/ui'].entrypoints,[{type:'global'},{type:'thread'}])
      assert.deepEqual(tools.read_monitor._meta.ui.visibility,['app'])
      checked = true
      break
    }
  }
} finally {clearTimeout(timer);child.stdin.end()}
assert.ok(checked, 'Missing MCP server status response')
