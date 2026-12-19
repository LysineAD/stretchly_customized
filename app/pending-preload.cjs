const { ipcRenderer } = require('electron')

window.addEventListener('DOMContentLoaded', () => {
  const params = new URLSearchParams(window.location.search)
  const [label, color, bars] = {
    microbreak: ['Mini', '#76e6cc', 1],
    break: ['Long', '#89caff', 2],
    extendedBreak: ['Extended', '#ffc877', 3]
  }[params.get('type')]
  document.title = label + ' break'
  const button = document.querySelector('button')
  button.title = 'Start ' + document.title
  button.style.setProperty('--color', color)
  const marks = document.querySelector('span')
  for (let i = 0; i < bars; i++) marks.append(document.createElement('i'))
  button.append(label === 'Extended' ? 'Ext' : label)
  button.addEventListener('pointerdown', event => {
    if (event.button === 0) ipcRenderer.send('start-pending-break')
  })

  const hover = event => ipcRenderer.send('notice-hover', event.type === 'mouseenter')
  const trackHover = () => {
    button.addEventListener('mouseenter', hover)
    button.addEventListener('mouseleave', hover)
  }
  const stopHover = () => {
    button.removeEventListener('mouseenter', hover)
    button.removeEventListener('mouseleave', hover)
  }
  // Stagger the waves in CSS. Only the final fade closes the ripple area.
  const emitFor = 2000
  const spacing = 300
  let lastArc
  for (let delay = 0; delay < emitFor; delay += spacing) {
    lastArc = document.createElement('b')
    lastArc.className = 'arc'
    lastArc.style.setProperty('--delay', delay + 'ms')
    button.append(lastArc)
  }
  const reminder = setInterval(() => {
    trackHover()
    ipcRenderer.send('corner-ripple', true)
    button.classList.add('ripple')
  }, 60000)
  window.addEventListener('pagehide', () => clearInterval(reminder), { once: true })
  lastArc.addEventListener('animationend', event => {
    if (event.animationName !== 'ripple') return
    button.classList.remove('ripple')
    stopHover()
    ipcRenderer.send('corner-ripple', false)
  })

  const duration = Number(params.get('duration'))
  if (!duration) {
    document.body.className = ''
    return
  }
  trackHover()
  button.addEventListener('animationend', event => {
    if (event.animationName !== 'travel') return
    stopHover()
    document.body.className = ''
    ipcRenderer.send('sweep-finished')
  })
  ipcRenderer.once('sweep', () => {
    button.style.setProperty('--duration', duration + 'ms')
    document.body.className = 'sweeping'
  })
})
