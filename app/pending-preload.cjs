const { ipcRenderer } = require('electron')

window.addEventListener('click', event => {
  if (event.target.closest('button')) ipcRenderer.send('start-pending-break')
})
