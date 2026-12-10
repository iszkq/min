const path = require('node:path')
const { ipcMain, WebContentsView } = require('electron')

const controls = new Map()
const stripPath = path.join(__dirname, 'native', 'window-strip.html')
const supported = ['win32', 'darwin'].includes(process.platform)
const sizes = { chat: 34, controls: 48, tool: 29 }
const previewStripModes = new Set(['preview', 'controls', 'tool', 'utility', 'utility-with-close'])

function createStrip (win, mode, title = '') {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'native', 'window-strip-preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  })
  const contents = view.webContents
  const id = contents.id
  const context = { win, mode, title, glass: false, color: null }
  view.setBackgroundColor('#00000000')
  controls.set(id, context)
  function update () {
    if (!contents.isDestroyed() && !win.isDestroyed()) contents.send('mxchat-strip:state', state(context))
  }
  const events = ['focus', 'blur', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'always-on-top-changed']
  for (const event of events) win.on(event, update)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  win.contentView.addChildView(view)
  contents.once('destroyed', () => {
    controls.delete(id)
    for (const event of events) win.removeListener(event, update)
  })
  win.once('closed', () => {
    controls.delete(id)
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
  })
  const ready = contents.loadFile(stripPath).catch(error => {
    if (!win.isDestroyed()) console.warn('Unable to load window controls:', error.message)
  })
  return {
    ready,
    fit (bounds, visible) {
      if (visible) view.setBounds(bounds)
      view.setVisible(visible)
    },
    update (mode, title, color = null) {
      if (context.mode === mode && context.title === title && context.color === color) return
      Object.assign(context, { mode, title, color })
      update()
    },
    setBackdrop (glass) {
      if (context.glass === glass) return
      context.glass = glass
      update()
    }
  }
}

function getStrip (event) {
  const context = controls.get(event.sender.id)
  if (!context || context.win.isDestroyed() || event.senderFrame !== event.sender.mainFrame) return null
  return context
}

function state ({ win, mode, title, glass, color }) {
  return { mode, title, glass, color, focused: win.isFocused(), pinned: win.isAlwaysOnTop(), maximized: win.isMaximized() || win.isFullScreen() }
}

ipcMain.handle('mxchat-strip:get', event => {
  const context = getStrip(event)
  return context ? state(context) : null
})
ipcMain.on('mxchat-strip:action', (event, action) => {
  const context = getStrip(event)
  if (!context) return
  const { win, mode } = context
  if (mode === 'drag') return
  if (action === 'pin' && ['pin', 'preview'].includes(mode)) win.setAlwaysOnTop(!win.isAlwaysOnTop())
  if (mode === 'pin') return
  if (action === 'minimize') win.minimize()
  else if (action === 'maximize') {
    if (win.isFullScreen()) win.setFullScreen(false)
    else if (win.isMaximized()) win.unmaximize()
    else if (process.platform === 'darwin' && previewStripModes.has(mode) && win.isResizable()) {
      // Electron's isMaximizable() reads the hidden Cocoa zoom button on
      // macOS. That indicator can be disabled after restoring a frameless
      // window from the Dock, even though the custom title bar can zoom it.
      win.maximize()
    } else if (win.isMaximizable()) win.maximize()
  } else if (action === 'close') win.close()
})

module.exports = { createStrip, supported, sizes }
