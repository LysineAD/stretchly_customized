import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'

const folder = resolve(process.argv[2] || 'dist/win-unpacked')
const profile = resolve('.scratch/debt-reset-check')
const data = join(profile, 'Data')
mkdirSync(data, { recursive: true })
writeFileSync(join(data, 'config.json'), JSON.stringify({ isFirstRun: false, language: 'en', checkNewVersion: false, notifyNewVersion: false, naturalBreaks: false, microbreakInterval: 3600000 }))
const date = new Date()
const key = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
const days = { [key]: { breakMs: 120000, breaks: 3, withoutDelay: 2, workMs: 600000, stretchTotalMs: 500000, stretchCount: 2 } }
const path = join(data, 'stretchly-statistics.json')
writeFileSync(path, JSON.stringify({ version: 2, days, debt: { modelVersion: 4, amount: 300000, work: 120000, cycleWork: 240000 } }))
const server = createServer()
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
await new Promise(resolve => server.close(resolve))
const child = spawn(join(folder, 'Stretchly Customized.exe'), ['--inspect=127.0.0.1:' + port], { windowsHide: true, env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile }, stdio: 'ignore' })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let socket
try {
  let target
  for (let attempt = 0; attempt < 60; attempt++) {
    try { target = (await (await fetch('http://127.0.0.1:' + port + '/json')).json())[0] } catch {}
    if (target) break
    await sleep(100)
  }
  assert.ok(target, 'Isolated packaged app should start')
  socket = new globalThis.WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject) })
  let id = 0
  const pending = new Map()
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    if (message.error) request.reject(new Error(message.error.message))
    else request.resolve(message.result)
  })
  const evaluate = async expression => {
    const result = await new Promise((resolve, reject) => {
      const current = ++id
      pending.set(current, { resolve, reject })
      socket.send(JSON.stringify({ id: current, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
    })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }
  await evaluate(`(() => {
    const { Menu } = process.getBuiltinModule('module').createRequire(process.execPath)('electron')
    const build = Menu.buildFromTemplate
    Menu.buildFromTemplate = function (template) {
      globalThis.debtResetMenu = template
      return build.call(this, template)
    }
    return true
  })()`)
  for (let attempt = 0; attempt < 60; attempt++) {
    const forward = spawn(join(folder, 'Stretchly Customized.exe'), ['pause'], { windowsHide: true, env: { ...process.env, PORTABLE_EXECUTABLE_DIR: profile }, stdio: 'ignore' })
    await new Promise(resolve => forward.on('exit', resolve))
    if (await evaluate('Boolean(globalThis.debtResetMenu?.some(item => item.label === "Reset time debt"))')) break
    await sleep(100)
  }
  await sleep(5200)
  const before = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(before.debt.amount, 300000)
  assert.equal(await evaluate(`(() => {
    const item = globalThis.debtResetMenu?.find(item => item.label === 'Reset time debt')
    if (!item || item.enabled === false) return false
    item.click()
    return true
  })()`), true, 'Reset time debt should be usable while paused')
  for (let attempt = 0; attempt < 40; attempt++) {
    if (JSON.parse(readFileSync(path, 'utf8')).debt.amount === 0 && JSON.parse(readFileSync(path + '.bak', 'utf8')).debt.amount === 0) break
    await sleep(100)
  }
  const after = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(after.debt.amount, 0)
  assert.equal(after.debt.work, 0)
  assert.equal(after.debt.cycleWork, 0)
  assert.deepEqual(after.days, before.days, 'Reset must preserve recorded statistics')
  assert.equal(JSON.parse(readFileSync(path + '.bak', 'utf8')).debt.amount, 0)
  writeFileSync(join(profile, 'results.json'), JSON.stringify({ app: folder, trayResetWhilePaused: true, persistedDebt: 0, statisticsPreserved: true }, null, 2))
  console.log('Packaged tray debt reset, immediate persistence, backup and statistics preservation passed.')
} finally {
  socket?.close()
  child.kill()
}
