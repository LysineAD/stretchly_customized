import { pressShortcut } from './press-shortcut.mjs'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createServer } from 'node:net'

const folder = resolve(process.argv[2] || 'dist/win-unpacked')
const moving = process.argv.includes('--moving')
const sweep = moving || process.argv.includes('--sweep')
const off = process.argv.includes('--off')
const shortcut = process.argv.includes('--shortcut')
const type = process.argv[3] || 'Mini'
assert.ok(['Mini', 'Long', 'Extended'].includes(type))
const output = resolve('.scratch/pending-check', type)
const data = join(output, 'Data')
mkdirSync(data, { recursive: true })
writeFileSync(join(data, 'stretchly-statistics.json'), JSON.stringify({ version: 2, days: {} }))
writeFileSync(join(data, 'config.json'), JSON.stringify({ isFirstRun: false, bubbleSweepDuration: sweep ? 2400 : off ? 0 : undefined, startLargerBreakShortcut: shortcut ? 'Ctrl+Alt+F24' : '', naturalBreaks: false, monitorDnd: false, allScreens: false, compactBreaks: true, silentNotifications: true, microbreakInterval: 1500, microbreak: type === 'Mini', breakInterval: 1, extendedBreakInterval: type === 'Extended' ? 1 : 3, checkNewVersion: false, notifyNewVersion: false }))
const server = createServer()
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
await new Promise(resolve => server.close(resolve))
const source = process.argv[2] === 'source'
const executable = source ? resolve('node_modules/electron/dist/electron.exe') : join(folder, 'Stretchly Customized.exe')
const child = spawn(executable, [...(source ? ['.'] : []), '--remote-debugging-port=' + port], {
  windowsHide: true,
  env: { ...process.env, PORTABLE_EXECUTABLE_DIR: output },
  stdio: 'ignore'
})
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
let socket
try {
  let target
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(250)
    try {
      const targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json()
      target = targets.find(target => target.title === type + ' break')
      if (target) break
    } catch {}
  }
  assert.ok(target, 'Pending bubble should start in the isolated profile')
  let nextId = 0
  const pending = new Map()
  const connect = async () => {
    socket = new globalThis.WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject) })
    const connection = socket
    connection.addEventListener('close', () => {
      for (const [id, request] of pending) {
        if (request.socket !== connection) continue
        pending.delete(id)
        if (request.press) request.resolve()
        else request.reject(new Error('Test window closed during request'))
      }
    })
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      const request = pending.get(message.id)
      if (!request) return
      pending.delete(message.id)
      if (message.error) request.reject(new Error(message.error.message))
      else request.resolve(message.result)
    })
  }
  await connect()
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject, socket, press: params.type === 'mousePressed' })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result.value
  }
  const targets = async () => (await fetch('http://127.0.0.1:' + port + '/json')).json()
  const isBreak = tab => /\/(microbreak|break)\.html/.test(tab.url)
  const duration = sweep ? 2400 : off ? 0 : 600
  assert.equal(await evaluate('Number(new URLSearchParams(location.search).get("duration"))'), duration)
  let clickX = 24
  if (sweep) {
    const sample = () => evaluate(`(() => {
      const button = document.querySelector('button')
      const { x, y, height } = button.getBoundingClientRect()
      return { x, y, height, width: innerWidth, duration: button.getAnimations()[0]?.effect.getTiming().duration }
    })()`)
    let first = await sample()
    for (let i = 0; i < 20 && !first.duration; i++) {
      await sleep(50)
      first = await sample()
    }
    console.log('Sweep start', first)
    assert.equal(first.duration, duration)
    await sleep(500)
    const middle = await sample()
    assert.ok(first.x > middle.x && middle.x > 0)
    assert.equal(middle.y, 0)
    assert.equal(middle.height, 46)
    if (moving) {
      // Hold a real mid-sweep frame so the test can aim without racing the compositor.
      await evaluate('document.getAnimations().forEach(animation => animation.pause())')
      await sleep(100)
      clickX = (await sample()).x + 24
      assert.ok(clickX > 54)
    }
    const frame = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(output, 'sweep.png'), Buffer.from(frame.data, 'base64'))
  }
  await sleep(3400)
  if (!moving) {
    const settled = await evaluate('[innerWidth, innerHeight, document.getAnimations().length, document.body.className]')
    console.log('Settled window', settled)
    // At 125% DPI Windows rounds the initial window to 56 × 48 and the resized one to 55 × 47.
    assert.ok(settled[0] >= 54 && settled[0] <= 56 && settled[1] >= 46 && settled[1] <= 48)
    assert.deepEqual(settled.slice(2), [0, ''])
    assert.deepEqual(await evaluate('[document.querySelector("button").offsetWidth, document.querySelector("button").offsetHeight]'), [54, 46])
  }
  if (process.argv.includes('--fullscreen')) {
    const result = execFileSync('powershell.exe', ['-NoProfile', '-File', resolve('scripts/check-notice-order.ps1'), '-NoticeProcess', String(child.pid)], { windowsHide: true })
    console.log(result.toString().trim())
  }
  const before = await targets()
  assert.equal(before.some(isBreak), false)
  assert.ok(before.some(tab => tab.id === target.id))
  const bubbles = before.filter(tab => tab.title === type + ' break')
  if (process.platform === 'win32') {
    const count = Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens.Count'], { windowsHide: true }))
    assert.equal(bubbles.length, count)
    const original = target
    const corners = new Set()
    for (const bubble of bubbles) {
      socket.close()
      target = bubble
      await connect()
      const [x, y, left, top] = await evaluate('[screenX, screenY, screen.availLeft, screen.availTop]')
      console.log('Bubble', x, y, 'on screen starting at', left, top)
      assert.ok(Math.abs(x - left - 12) <= 2 && Math.abs(y - top - 12) <= 2)
      corners.add([left, top].join(','))
    }
    assert.equal(corners.size, count)
    if (target !== original) {
      socket.close()
      target = original
      await connect()
    }
    console.log('Testing input at', await evaluate('[screenX, screenY]'))
  }
  if (!moving) {
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(output, 'bubble.png'), Buffer.from(shot.data, 'base64'))
  }
  if (process.argv.includes('--ripple')) {
    const sample = await evaluate(`new Promise((resolve, reject) => {
      const button = document.querySelector('button')
      const timeout = setTimeout(() => reject(new Error('No minute ripple')), 65000)
      button.addEventListener('animationstart', event => {
        if (event.animationName !== 'ripple' || event.target !== button.querySelector('.arc')) return
        clearTimeout(timeout)
        const at = performance.now()
        setTimeout(() => {
          const style = getComputedStyle(event.target)
          const ends = Array.from(button.querySelectorAll('.arc'), arc => arc.getAnimations()[0].effect.getComputedTiming().endTime)
          resolve({ at, ends, opacity: Number(style.opacity), input: style.pointerEvents, fill: style.backgroundColor, button: button.offsetWidth, width: innerWidth, height: innerHeight })
        }, 835)
      })
    })`)
    console.log('Minute ripple', sample)
    assert.ok(sample.at >= 60000 && sample.at < 63000)
    assert.deepEqual(sample.ends.map(Math.round), [1400, 1700, 2000, 2300, 2600, 2900, 3200])
    assert.ok(sample.opacity > 0.48 && sample.opacity <= 0.7)
    assert.equal(sample.input, 'none')
    assert.equal(sample.fill, 'rgba(0, 0, 0, 0)')
    assert.equal(sample.button, 54)
    assert.ok(sample.width >= 254 && sample.width <= 256 && sample.height >= 250 && sample.height <= 252)
    const ripple = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(output, 'ripple.png'), Buffer.from(ripple.data, 'base64'))
    const fade = await evaluate(`(async () => {
      const arc = document.querySelector('.arc:last-child')
      const animation = arc.getAnimations()[0]
      const at = ms => new Promise(done => setTimeout(() => done(Number(getComputedStyle(arc).opacity)), Math.max(0, ms - animation.currentTime)))
      return [await at(2200), await at(3000)]
    })()`)
    console.log('Final wave opacity after emission', fade)
    assert.ok(fade[0] > fade[1] && fade[1] > 0)
    await sleep(450)
    assert.ok(await evaluate('innerWidth <= 56 && innerHeight <= 48 && !document.querySelector(".ripple") && !document.getAnimations().length'))
    assert.equal((await targets()).some(isBreak), false)
  }
  if (shortcut) {
    await pressShortcut()
  } else {
    for (const type of ['mouseMoved', 'mousePressed']) {
      await send('Input.dispatchMouseEvent', { type, x: clickX, y: 22, button: 'left', clickCount: 1 })
    }
  }
  socket.close()
  for (let i = 0; i < 50; i++) {
    await sleep(100)
    const tabs = await targets()
    target = tabs.find(isBreak)
    if (target) break
  }
  assert.ok(target, 'Click should open the break')
  const after = await targets()
  assert.equal(after.filter(isBreak).length, 1)
  assert.ok(!after.some(tab => bubbles.some(bubble => bubble.id === tab.id)))
  assert.equal(target.url.endsWith('/microbreak.html'), type === 'Mini')
  await connect()
  for (let i = 0; i < 30; i++) {
    if (await evaluate('document.querySelector("#start")?.classList.contains("hidden")')) break
    await sleep(100)
  }
  assert.ok(await evaluate('document.querySelector("#start")?.classList.contains("hidden")'))
  const current = await evaluate('window.breaks.statistics().then(s => s.current)')
  assert.equal(current.kind, type + ' break')
  assert.ok(current.debtTotal > 0)
  if (type !== 'Mini') assert.ok(current.debtPayment > 0)
  console.log(type, shortcut ? 'shortcut' : 'click', 'passed pending, countdown and late debt checks')
} finally {
  socket?.close()
  child.kill()
}
