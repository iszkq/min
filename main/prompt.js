/* Simple input prompt. */

const activePrompts = new Map()

function createPrompt (options, callback) {
  const { parent, width = 360, height = 140 } = options

  const promptWindow = new BrowserWindow({
    width: width,
    height: height,
    parent: parent != null ? parent : windows.getCurrent(),
    show: false,
    modal: true,
    alwaysOnTop: true,
    title: options.title || app.getName(),
    autoHideMenuBar: true,
    frame: false,
    webPreferences: {
      nodeIntegration: false,
      sandbox: true,
      contextIsolation: true,
      preload:  __dirname + '/pages/prompt/prompt.js'
    }
  })

  const contents = promptWindow.webContents
  const prompt = { options, answer: null }
  activePrompts.set(contents, prompt)
  promptWindow.on('closed', () => {
    activePrompts.delete(contents)
    callback(prompt.answer)
  })

  // Load the HTML dialog box
  promptWindow.loadURL('min://app/pages/prompt/index.html').catch(() => {
    if (!promptWindow.isDestroyed()) promptWindow.destroy()
  })
  promptWindow.once('ready-to-show', () => {
    if (promptWindow.isDestroyed()) return
    promptWindow.show()
    if (options.foreground) promptWindow.focus()
  })
  return promptWindow
}

ipc.on('show-prompt', function (options, callback) {
  createPrompt(options, callback)
})

ipc.on('open-prompt', function (event) {
  const options = activePrompts.get(event.sender)?.options
  if (!options) {
    event.returnValue = '{}'
    return
  }
  event.returnValue = JSON.stringify({
    title: options.title,
    label: options.text,
    rows: options.rows,
    okLabel: options.ok,
    values: options.values,
    cancelLabel: options.cancel,
    focusCancel: options.focusCancel === true,
    originLabel: options.origin,
    darkMode: nativeTheme.shouldUseDarkColors
  })
})

ipc.on('close-prompt', function (event, data) {
  const prompt = activePrompts.get(event.sender)
  if (prompt) prompt.answer = data
})

ipc.on('prompt', function (event, data) {
  createPrompt(data, function (result) {
    event.returnValue = result
  })
})
