import { it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'

const preload = readFileSync(new URL('../app/pending-preload.cjs', import.meta.url), 'utf8')
const html = readFileSync(new URL('../app/pending.html', import.meta.url), 'utf8')

it.each(['microbreak', 'break', 'extendedBreak'])('ripples around %s once each minute until the notice closes', async type => {
  const { window } = new JSDOM(html, { url: 'file:///pending.html?duration=0&type=' + type })
  const ipcRenderer = { send: vi.fn() }
  vi.useFakeTimers()
  try {
    runInNewContext(preload, { window, document: window.document, URLSearchParams, setInterval, clearInterval, require: () => ({ ipcRenderer }) })
    await new Promise(resolve => window.addEventListener('DOMContentLoaded', resolve))
    const button = window.document.querySelector('button')
    for (let minute = 1; minute <= 3; minute++) {
      vi.advanceTimersByTime(59999)
      expect(button.classList.contains('ripple')).toBe(false)
      vi.advanceTimersByTime(1)
      expect(button.classList.contains('ripple')).toBe(true)
      expect(ipcRenderer.send).toHaveBeenLastCalledWith('corner-ripple', true)
      const arcs = button.querySelectorAll('.arc')
      expect(Array.from(arcs, arc => arc.style.getPropertyValue('--delay'))).toEqual([
        '0ms', '300ms', '600ms', '900ms', '1200ms', '1500ms', '1800ms'
      ])
      for (const arc of arcs) {
        expect(button.classList.contains('ripple')).toBe(true)
        arc.dispatchEvent(Object.assign(new window.Event('animationend'), { animationName: 'ripple' }))
      }
      expect(ipcRenderer.send).toHaveBeenLastCalledWith('corner-ripple', false)
    }
    window.dispatchEvent(new window.Event('pagehide'))
    vi.advanceTimersByTime(60000)
    expect(ipcRenderer.send).toHaveBeenCalledTimes(6)
    expect(button.classList.contains('ripple')).toBe(false)
  } finally {
    window.close()
    vi.useRealTimers()
  }
})
