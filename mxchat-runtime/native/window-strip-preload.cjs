const { ipcRenderer } = require('electron')

window.addEventListener('DOMContentLoaded', () => {
  const pin = document.getElementById('pin')
  const title = document.getElementById('title')
  const buttons = document.getElementById('buttons')
  const maximize = document.getElementById('maximize')
  const close = document.getElementById('close')
  for (const name of ['pin', 'minimize', 'maximize', 'close']) {
    document.getElementById(name).addEventListener('click', () => ipcRenderer.send('mxchat-strip:action', name))
  }
  function update (state) {
    if (!state) return
    const { mode, pinned, maximized, glass, color, focused } = state
    document.body.dataset.mode = mode
    document.body.style.backgroundColor = color || ''
    document.body.classList.toggle('maximized', maximized)
    document.body.classList.toggle('is-glass', glass)
    document.body.classList.toggle('is-focused', focused)
    pin.hidden = !['pin', 'preview'].includes(mode)
    pin.setAttribute('aria-pressed', String(pinned))
    buttons.hidden = ['pin', 'drag'].includes(mode)
    close.hidden = mode === 'utility-with-close'
    title.textContent = state.title
    maximize.title = maximized ? '还原' : '最大化'
    maximize.setAttribute('aria-label', maximize.title + '窗口')
  }
  ipcRenderer.on('mxchat-strip:state', (_event, state) => update(state))
  ipcRenderer.invoke('mxchat-strip:get').then(update).catch(() => {})
}, { once: true })
