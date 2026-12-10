const electron = require('electron')
const fs = require('fs')
const fsPromises = require("fs/promises")
const path = require('path')

const {
  app, // Module to control application life.
  protocol, // Module to control protocol handling
  BaseWindow, // Module to create native browser window.
  BrowserWindow,
  webContents,
  session,
  ipcMain: ipc,
  Menu, MenuItem,
  crashReporter,
  dialog,
  nativeTheme,
  shell,
  net,
  WebContentsView,
  clipboard,
  ClipboardItem
} = electron

const isDevelopmentMode = process.argv.some(arg => arg === '--development-mode')
const testProfile = (isDevelopmentMode || !app.isPackaged) && process.env.MXCHAT_MIN_DEV_PROFILE
const isWindowsPortable = app.isPackaged && process.platform === 'win32' &&
  fs.existsSync(path.join(process.resourcesPath, 'mxchat-portable'))

function windowsPortableProfile () {
  const besideExe = path.join(path.dirname(app.getPath('exe')), 'User Data')
  try {
    fs.mkdirSync(besideExe, { recursive: true })
    // fs.access on Windows does not check directory ACLs; verify an actual write.
    fs.closeSync(fs.openSync(path.join(besideExe, '.portable-profile'), 'a'))
    return besideExe
  } catch {
    const fallback = path.join(app.getPath('appData'), 'mxchat Min-portable')
    fs.mkdirSync(fallback, { recursive: true })
    return fallback
  }
}

if (testProfile && path.isAbsolute(testProfile)) {
  fs.mkdirSync(testProfile, { recursive: true })
  app.setPath('userData', testProfile)
} else if (isDevelopmentMode) {
  app.setPath('userData', path.join(app.getPath('appData'), 'mxchat Min-development'))
} else if (isWindowsPortable) {
  // Keep both the profile and Electron's single-instance lock separate from installed Min.
  app.setPath('userData', windowsPortableProfile())
} else {
  // Keep the existing profile when updating older builds of this browser.
  app.setPath('userData', path.join(app.getPath('appData'), 'mxchat Min'))
}

crashReporter.start({
  submitURL: 'https://minbrowser.org/',
  uploadToServer: false,
  compress: true
})

if (process.argv.some(arg => arg === '-v' || arg === '--version')) {
  console.log('Min: ' + app.getVersion())
  console.log('Chromium: ' + process.versions.chrome)
  process.exit()
}

let isInstallerRunning = false
const isDebuggingEnabled = process.argv.some(arg => arg === '--debug-browser')

function clamp (n, min, max) {
  return Math.max(Math.min(n, max), min)
}

if (process.platform === 'win32') {
  (async function () {
    app.setAppUserModelId(isWindowsPortable ? 'com.mxchat.min.portable' : 'com.mxchat.min')
    var squirrelCommand = process.argv[1]
    if (squirrelCommand === '--squirrel-install' || squirrelCommand === '--squirrel-updated') {
      isInstallerRunning = true
      await registryInstaller.install()
    }
    if (squirrelCommand === '--squirrel-uninstall') {
      isInstallerRunning = true
      await registryInstaller.uninstall()
    }
    if (require('electron-squirrel-startup')) {
      app.quit()
    }
  })()
}

// workaround for flicker when focusing app (https://github.com/electron/electron/issues/17942)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows', 'true')

var userDataPath = app.getPath('userData')

settings.initialize(userDataPath)

app.commandLine.appendSwitch('lang', settings.get('userSelectedLanguage') || 'zh-CN')

const browserPage = 'min://app/index.html'

var mainMenu = null
var secondaryMenu = null
var isFocusMode = false
var appIsReady = false

const isFirstInstance = app.requestSingleInstanceLock()

if (!isFirstInstance) {
  app.quit()
  return
}

const browserMinWidth = process.platform === 'win32' ? 400 : 320
const browserMinHeight = 350

function normalBrowserBounds (bounds, area) {
  const screenSized = bounds.width >= area.width * 0.95 && bounds.height >= area.height * 0.95
  const legacyWindowsSize = process.platform === 'win32' &&
    Math.abs(bounds.width - area.width * 0.76) < 5 && Math.abs(bounds.height - area.height * 0.76) < 5
  const useDefault = screenSized || legacyWindowsSize
  const scale = Math.min(1, area.width * 0.8 / 1340, area.height * 0.8 / 950)
  const defaultWidth = process.platform === 'win32' ? 1340 * scale : area.width * 0.76
  const defaultHeight = process.platform === 'win32' ? 950 * scale : area.height * 0.76
  const width = Math.min(area.width, Math.max(browserMinWidth, useDefault ? Math.round(defaultWidth) : bounds.width))
  const height = Math.min(area.height, Math.max(browserMinHeight, useDefault ? Math.round(defaultHeight) : bounds.height))
  return {
    x: useDefault ? area.x + Math.round((area.width - width) / 2) : clamp(bounds.x, area.x, area.x + area.width - width),
    y: useDefault ? area.y + Math.round((area.height - height) / 2) : clamp(bounds.y, area.y, area.y + area.height - height),
    width,
    height
  }
}

function saveWindowBounds (win) {
  const bounds = win.getNormalBounds()
  fs.writeFileSync(path.join(userDataPath, 'windowBounds.json'), JSON.stringify({ ...bounds, maximized: win.isMaximized() }))
}

function sendIPCToWindow (window, action, data) {
  const existing = Boolean(window)
  if (!window) window = createWindow()
  if (window.isDestroyed()) return
  const contents = getWindowWebContents(window)
  const send = () => {
    if (!window.isDestroyed() && contents && !contents.isDestroyed()) contents.send(action, data || {})
  }
  if (!contents || contents.isDestroyed()) return
  if (!existing) {
    contents.once('did-finish-load', send)
  } else if (contents.isLoadingMainFrame()) {
    // immediately after a did-finish-load event, isLoading can still be true,
    // so wait a bit to confirm that the page is really loading
    setTimeout(function() {
      if (window.isDestroyed() || contents.isDestroyed()) return
      if (contents.isLoadingMainFrame()) {
        contents.once('did-finish-load', send)
      } else {
        send()
      }
    }, 0)
  } else {
    send()
  }
}

function openTabInWindow (url) {
  sendIPCToWindow(windows.getCurrent(), 'addTab', {
    url: url
  })
}

function handleCommandLineArguments (argv) {
  // the "ready" event must occur before this function can be used
  if (argv) {
    argv.forEach(function (arg, idx) {
      if (arg && arg.toLowerCase() !== __dirname.toLowerCase()) {
        // URL
        if (arg.indexOf('://') !== -1) {
          sendIPCToWindow(windows.getCurrent(), 'addTab', {
            url: arg
          })
        } else if (idx > 0 && argv[idx - 1] === '-s') {
          // search
          sendIPCToWindow(windows.getCurrent(), 'addTab', {
            url: arg
          })
        } else if (/\.(m?ht(ml)?|pdf)$/.test(arg) && fs.existsSync(arg)) {
          // local files (.html, .mht, mhtml, .pdf)
          sendIPCToWindow(windows.getCurrent(), 'addTab', {
            url: 'file://' + path.resolve(arg)
          })
        }
      }
    })
  }
}

function createWindow (customArgs = {}) {
  var bounds;

  try {
    var data = fs.readFileSync(path.join(userDataPath, 'windowBounds.json'), 'utf-8')
    bounds = JSON.parse(data)
  } catch (e) {}

  if (!bounds || !['x', 'y', 'width', 'height'].every(key => Number.isInteger(bounds[key])) || bounds.width <= 0 || bounds.height <= 0) {
    bounds = { ...electron.screen.getPrimaryDisplay().workArea, maximized: true }
  }

  // make the bounds fit inside a currently-active screen
  // (since the screen Min was previously open on could have been removed)
  // see: https://github.com/minbrowser/min/issues/904
  var containingRect = electron.screen.getDisplayMatching(bounds).workArea

  return createWindowWithBounds({ ...normalBrowserBounds(bounds, containingRect), maximized: bounds.maximized === true }, customArgs)
}

function createWindowWithBounds (bounds, customArgs) {
  const newWin = new BaseWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: browserMinWidth,
    minHeight: browserMinHeight,
    titleBarStyle: settings.get('useSeparateTitlebar') ? 'default' : 'hidden',
    trafficLightPosition: { x: 12, y: 10 },
    icon: __dirname + '/icons/icon256.png',
    frame: settings.get('useSeparateTitlebar'),
    alwaysOnTop: settings.get('windowAlwaysOnTop'),
    backgroundColor: '#fff', // the value of this is ignored, but setting it seems to work around https://github.com/electron/electron/issues/10559
  })

  // windows and linux always use a menu button in the upper-left corner instead
  // if frame: false is set, this won't have any effect, but it does apply on Linux if "use separate titlebar" is enabled
  if (process.platform !== 'darwin') {
    newWin.setMenuBarVisibility(false)
  }

  const mainView = new WebContentsView({
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      nodeIntegrationInWorker: true, // used by ProcessSpawner
      additionalArguments: [
        '--user-data-path=' + userDataPath,
        '--app-version=' + app.getVersion(),
        '--app-name=' + app.getName(),
        ...((isDevelopmentMode ? ['--development-mode'] : [])),
        '--window-id=' + windows.nextId,
        ...((windows.getAll().length === 0 ? ['--initial-window'] : [])),
        ...(windows.hasEverCreatedWindow ? [] : ['--launch-window']),
        ...(customArgs.initialTask ? ['--initial-task=' + customArgs.initialTask] : [])
      ]
    }
  })
  mainView.webContents.loadURL(browserPage)

  if (bounds.maximized) {
    newWin.maximize()

    mainView.webContents.once('did-finish-load', function () {
      sendIPCToWindow(newWin, 'maximize')
    })
  }

  const winBounds = newWin.getContentBounds()

  mainView.setBounds({x: 0, y: 0, width: winBounds.width, height: winBounds.height})
  newWin.contentView.addChildView(mainView)

  // sometimes getContentBounds doesn't provide correct bounds until after the window has finished loading
  mainView.webContents.once('did-finish-load', function () {
    const winBounds = newWin.getContentBounds()
    mainView.setBounds({x: 0, y: 0, width: winBounds.width, height: winBounds.height})
  })

  mainView.webContents.ipc.on('set-window-title', function(e, title) {
    newWin.title = title
  })

  newWin.on('resize', function () {
    // The result of getContentBounds doesn't update until the next tick
    setTimeout(function () {
      if (newWin.isDestroyed()) return
      const winBounds = newWin.getContentBounds()
      mainView.setBounds({x: 0, y: 0, width: winBounds.width, height: winBounds.height})
    }, 0)
  })

  newWin.on('close', function () {
    // save the window size for the next launch of the app
    saveWindowBounds(newWin)
    if (customArgs.closeTaskWithWindow && customArgs.initialTask) {
      const other = windows.getAll().find(win => win !== newWin)
      if (other) sendIPCToWindow(other, 'min:close-moved-task', customArgs.initialTask)
    }
  })

  newWin.on('focus', function () {
    if (!windows.getState(newWin).isMinimized) {
      sendIPCToWindow(newWin, 'windowFocus')
    }
  })

  newWin.on('minimize', function () {
    sendIPCToWindow(newWin, 'minimize')
    windows.getState(newWin).isMinimized = true
  })

  newWin.on('restore', function () {
    windows.getState(newWin).isMinimized = false
  })

  newWin.on('maximize', function () {
    sendIPCToWindow(newWin, 'maximize')
  })

  newWin.on('unmaximize', function () {
    sendIPCToWindow(newWin, 'unmaximize')
  })
  
  newWin.on('focus', function () {
    sendIPCToWindow(newWin, 'focus')
  })

  newWin.on('blur', function () {
    // if the devtools for this window are focused, this check will be false, and we keep the focused class on the window
    if (BaseWindow.getFocusedWindow() !== newWin) {
      sendIPCToWindow(newWin, 'blur')
    }
  })

  newWin.on('enter-full-screen', function () {
    sendIPCToWindow(newWin, 'enter-full-screen')
  })

  newWin.on('leave-full-screen', function () {
    sendIPCToWindow(newWin, 'leave-full-screen')
    // https://github.com/minbrowser/min/issues/1093
    newWin.setMenuBarVisibility(false)
  })

  newWin.on('enter-html-full-screen', function () {
    sendIPCToWindow(newWin, 'enter-html-full-screen')
  })

  newWin.on('leave-html-full-screen', function () {
    sendIPCToWindow(newWin, 'leave-html-full-screen')
    // https://github.com/minbrowser/min/issues/952
    newWin.setMenuBarVisibility(false)
  })

  /*
  Handles events from mouse buttons
  Unsupported on macOS, and on Linux, there is a default handler already,
  so registering a handler causes events to happen twice.
  See: https://github.com/electron/electron/issues/18322
  */
  if (process.platform === 'win32') {
    newWin.on('app-command', function (e, command) {
      if (command === 'browser-backward') {
        sendIPCToWindow(newWin, 'goBack')
      } else if (command === 'browser-forward') {
        sendIPCToWindow(newWin, 'goForward')
      }
    })
  }

  // prevent remote pages from being loaded using drag-and-drop, since they would have node access
  mainView.webContents.on('will-navigate', function (e, url) {
    if (url !== browserPage) {
      e.preventDefault()
    }
  })

  mainView.webContents.on('before-input-event', function(e, input) {
    sendIPCToWindow(newWin, 'before-input-event', input)
  })

  newWin.setTouchBar(buildTouchBar())

  windows.addWindow(newWin)

  return newWin
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
app.on('ready', function () {
  settings.set('restartNow', false)
  appIsReady = true

  /* the installer launches the app to install registry items and shortcuts,
  but if that's happening, we shouldn't display anything */
  if (isInstallerRunning) {
    return
  }

  registerBundleProtocol(session.defaultSession)

  const newWin = createWindow()

  getWindowWebContents(newWin).on('did-finish-load', function () {
    // if a URL was passed as a command line argument (probably because Min is set as the default browser on Linux), open it.
    handleCommandLineArguments(process.argv)

    // there is a URL from an "open-url" event (on Mac)
    if (global.URLToOpen) {
      // if there is a previously set URL to open (probably from opening a link on macOS), open it
      sendIPCToWindow(newWin, 'addTab', {
        url: global.URLToOpen
      })
      global.URLToOpen = null
    }
  })

  mainMenu = buildAppMenu()
  Menu.setApplicationMenu(mainMenu)
  createDockMenu()
})

app.on('open-url', function (e, url) {
  if (appIsReady) {
    sendIPCToWindow(windows.getCurrent(), 'addTab', {
      url: url
    })
  } else {
    global.URLToOpen = url // this will be handled later in the createWindow callback
  }
})

// handoff support for macOS
app.on('continue-activity', function(e, type, userInfo, details) {
  if (type === 'NSUserActivityTypeBrowsingWeb' && details.webpageURL) {
    e.preventDefault()
    sendIPCToWindow(windows.getCurrent(), 'addTab', {
      url: details.webpageURL
    })
  }
})

app.on('second-instance', function (e, argv) {
  if (!appIsReady || isInstallerRunning) return
  const current = windows.getCurrent()
  if (current) {
    if (current.isMinimized()) current.restore()
    current.show()
    current.focus()
    // add a tab with the new URL
    handleCommandLineArguments(argv)
    return
  }

  const floating = [...floatingViews.values()].map(record => record.floating).find(win => win && !win.isDestroyed())
  if (floating) {
    if (floating.isMinimized()) floating.restore()
    floating.show()
    floating.focus()
  } else {
    // A background process without a registered window must not swallow a new launch.
    const win = createWindow()
    getWindowWebContents(win).once('did-finish-load', () => handleCommandLineArguments(argv))
  }
})

/**
 * Emitted when the application is activated, which usually happens when clicks on the applications's dock icon
 * https://github.com/electron/electron/blob/master/docs/api/app.md#event-activate-os-x
 *
 * Opens a new tab when all tabs are closed, and min is still open by clicking on the application dock icon
 */
app.on('activate', function (/* e, hasVisibleWindows */) {
  if (!windows.getCurrent() && appIsReady) { // sometimes, the event will be triggered before the app is ready, and creating new windows will fail
    createWindow()
  }
})

ipc.on('focusMainWebContents', function (event) {
  if (windows.windowFromContents(event.sender)) event.sender.focus()
})

ipc.on('showSecondaryMenu', function (event, data) {
  if (!secondaryMenu) {
    secondaryMenu = buildAppMenu({ secondary: true })
  }
  secondaryMenu.popup({
    x: data.x,
    y: data.y
  })
})

ipc.on('handoffUpdate', function(e, data) {
  if (app.setUserActivity && data.url && data.url.startsWith('http')) {
    app.setUserActivity('NSUserActivityTypeBrowsingWeb', {}, data.url)
  } else if (app.invalidateCurrentActivity) {
    app.invalidateCurrentActivity()
  }
})

ipc.on('quit', function () {
  app.quit()
})

ipc.on('tab-state-change', function(e, events) {
  const sourceWindowId = windows.windowFromContents(e.sender)?.id
  if (!sourceWindowId) {
    console.warn('warning: received tab state update from window after destruction, ignoring')
    return
  }
  windows.getAll().forEach(function(window) {
    if (getWindowWebContents(window).id !== e.sender.id) {
      getWindowWebContents(window).send('tab-state-change-receive', {
        sourceWindowId,
        events
      })
    }
  })
})

ipc.on('request-tab-state', function(e) {
  const otherWindow = windows.getAll().find(w => getWindowWebContents(w).id !== e.sender.id)
  if (!otherWindow) {
    throw new Error('secondary window doesn\'t exist as source for tab state')
  }
  ipc.once('return-tab-state', function(e2, data) {
    e.returnValue = data
  })
  getWindowWebContents(otherWindow).send('read-tab-state')
})

/* places service */

const placesPage = 'file://' + __dirname + '/js/places/placesService.html'

let placesWindow = null
let placesWindowReady = false

app.once('ready', function() {
  placesWindow = new BrowserWindow({
    width: 300,
    height: 300,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  })

  placesWindow.loadURL(placesPage)

  placesWindow.webContents.once('did-finish-load', () => {
    placesWindowReady = true
  })
})

ipc.on('places-connect', function (e) {
  if (placesWindowReady) {
    placesWindow.webContents.postMessage('places-connect', null, e.ports)
  } else {
    placesWindow.webContents.once('did-finish-load', () => {
      placesWindow.webContents.postMessage('places-connect', null, e.ports)
    })
  }
})

function getWindowWebContents (win) {
  return win.getContentView().children[0].webContents
}

/* translate service */

const translatePage = 'min://app/pages/translateService/index.html'
const translatePreload = __dirname + '/pages/translateService/translateServicePreload.js'

app.on('ready', function() {
  ipc.on('page-translation-session-create', function(e) {
    let translateWindow = new BrowserWindow({
      width: 300,
      height: 300,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: translatePreload
      }
    })
  
    translateWindow.loadURL(translatePage)
    // translateWindow.webContents.openDevTools({mode: 'detach'})

    translateWindow.webContents.once('did-finish-load', function() {
      translateWindow.webContents.postMessage('page-translation-session-create', null, e.ports)
    })
  })
})
