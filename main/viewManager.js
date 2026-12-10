var viewMap = {} // id: view
var viewStateMap = {} // id: view state

var temporaryPopupViews = {} // id: view
const mxchatRuntime = require('./mxchat-runtime/session.cjs')
const mxchatViews = new Map()
const floatingViews = new Map()
const privateViewCounts = new Map()
let installingMxchatModels = false

function showModelPrompt (host, options) {
  return new Promise(resolve => createPrompt({
    parent: host, width: 432, height: options.rows ? 224 : 165, cancel: false, ...options
  }, resolve))
}

async function checkMxchatModels (window) {
  const host = window && !window.isDestroyed() ? window : windows.getCurrent()
  if (!host || !['win32', 'darwin'].includes(process.platform) || installingMxchatModels) return
  installingMxchatModels = true
  try {
    const models = mxchatRuntime.modelStore()
    const [dictation, transcription] = await Promise.all([models.active('streaming'), models.active('sensevoice')])
    if (host.isDestroyed()) return
    const allInstalled = dictation && transcription
    const result = await showModelPrompt(host, {
      title: '离线模型',
      rows: [
        { name: '语音输入 · Zipformer', ready: Boolean(dictation) },
        { name: '语音转写 · SenseVoice', ready: Boolean(transcription) }
      ],
      ok: allInstalled ? '完成' : '安装缺少的模型',
      cancel: allInstalled ? false : '取消'
    })
    if (!result || allInstalled || host.isDestroyed()) return
    await require('./mxchat-runtime/install-models.cjs').installModels(models)
    if (!host.isDestroyed()) await showModelPrompt(host, { title: '离线模型已就绪', ok: '完成' })
  } catch (error) {
    if (!host.isDestroyed()) await showModelPrompt(host, { title: '模型检测或安装失败', text: error.message, ok: '关闭' })
  } finally { installingMxchatModels = false }
}

async function popOutCurrentPage (window) {
  const host = window && windows.getAll().includes(window) ? window : windows.getCurrent()
  if (!host) return
  const chrome = getWindowWebContents(host)
  try {
    const id = await chrome.executeJavaScript('tabs.getSelected()')
    if (host.isDestroyed()) return
    const view = viewMap[id]
    if (!view || view.webContents.isDestroyed() || !/^(https?:|file:)/i.test(view.webContents.getURL())) {
      createPrompt({ parent: host, title: '弹出页面', text: '打开网页后即可弹出当前页面。', ok: '关闭', cancel: false, width: 440, height: 170 }, () => {})
      return
    }
    const existing = floatingViews.get(id)
    if (existing?.floating && !existing.floating.isDestroyed()) {
      existing.floating.focus()
      return
    }
    const record = mxchatViews.get(id) || { view, mode: 'chat' }
    mxchatRuntime.popOut(record, host, () => {
      if (floatingViews.get(id) !== record) return
      destroyView(id)
      const owner = record.host
      if (!owner.isDestroyed()) sendIPCToWindow(owner, 'mxchat-close-tab', id)
      if (!windows.getAll().length && !hasFloatingViews() && process.platform !== 'darwin') app.quit()
    })
    record.host = host
    floatingViews.set(id, record)
    if (windows.getState(host).selectedView === id) windows.getState(host).selectedView = null
    sendIPCToWindow(host, 'mxchat-tab-detached', id)
  } catch (error) {
    if (!host.isDestroyed()) createPrompt({ parent: host, title: '无法弹出页面', text: error.message, ok: '关闭', cancel: false, width: 440, height: 170 }, () => {})
  }
}

async function enableLocalToolsForPage (window) {
  const host = window && windows.getAll().includes(window) ? window : windows.getCurrent()
  if (!host) return
  try {
    const id = await getWindowWebContents(host).executeJavaScript('tabs.getSelected()')
    if (host.isDestroyed()) return
    const contents = viewMap[id]?.webContents
    if (!contents || contents.isDestroyed() || !viewStateMap[id]?.nativeToolsHost) {
      throw Error('请在地址栏打开需要使用本机工具的网站。')
    }
    const origin = mxchatRuntime.localToolsOrigin(contents.getURL())
    if (origin !== settings.get('nativeToolsOrigin')) settings.set('nativeToolsOrigin', origin)
    if (!mxchatViews.has(id)) contents.reload()
  } catch (error) {
    if (!host.isDestroyed()) createPrompt({
      parent: host, title: '启用本机工具', text: error.message, ok: '关闭', cancel: false, width: 440, height: 170
    }, () => {})
  }
}

// rate limit on "open in app" requests
var globalLaunchRequests = 0

function createWebContentsView (preferences, contents) {
  if (!contents && preferences.partition) {
    const isolated = session.fromPartition(preferences.partition)
    preferences = { ...preferences, session: isolated }
    delete preferences.partition
  }
  const view = new WebContentsView({ webPreferences: preferences, ...(contents ? { webContents: contents } : {}) })
  const browsingSession = view.webContents.session
  if (!browsingSession.isPersistent()) {
    privateViewCounts.set(browsingSession, (privateViewCounts.get(browsingSession) || 0) + 1)
    view.webContents.once('destroyed', () => {
      const remaining = privateViewCounts.get(browsingSession) - 1
      if (remaining) privateViewCounts.set(browsingSession, remaining)
      else {
        privateViewCounts.delete(browsingSession)
        void clearPrivateBrowsingSession(browsingSession)
      }
    })
  }
  view.webContents.on('will-frame-navigate', function (event) {
    if (event.url?.startsWith('min:')) {
      event.preventDefault()
      console.warn('Blocked navigation to URL', event.url)
    }
  })
  return view
}

async function clearPrivateBrowsingSession (browsingSession) {
  await browsingSession.closeAllConnections().catch(() => {})
  await Promise.allSettled([browsingSession.clearData(), browsingSession.clearCache(), browsingSession.clearAuthCache(), browsingSession.clearHostResolverCache()])
}

function bindTabSiteIcon (view, tabId, initialHost) {
  const contents = view.webContents
  let loading
  function send (data) {
    const host = getWindowFromViewContents(contents) || initialHost
    if (host && !host.isDestroyed()) sendIPCToWindow(host, 'view-event', { tabId, event: 'tab-site-icon', args: [data] })
  }

  contents.on('did-start-navigation', (event, _url, inPage, isMainFrame) => {
    if (!(event.isMainFrame ?? isMainFrame) || (event.isSameDocument ?? inPage)) return
    loading?.abort()
    send(null)
  })
  contents.once('destroyed', () => loading?.abort())
  contents.on('page-favicon-updated', async (_event, urls) => {
    loading?.abort()
    const request = new AbortController()
    loading = request
    const page = URL.parse(contents.getURL())
    const icon = URL.parse(urls[0] || '')
    if (!page || !icon || !['http:', 'https:'].includes(page.protocol) ||
      icon.username || icon.password || (icon.origin !== page.origin && icon.protocol !== 'https:')) return
    try {
      const response = await contents.session.fetch(icon.href, {
        credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)])
      })
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      if (!response.ok || !/^image\/(png|svg\+xml|gif|webp|jpe?g|x-icon|vnd\.microsoft\.icon)$/.test(type) || !response.body) {
        await response.body?.cancel()
        return
      }
      const chunks = []
      let size = 0
      for await (const chunk of response.body) {
        size += chunk.length
        if (size > 128 * 1024) return
        chunks.push(chunk)
      }
      if (!request.signal.aborted && size) send(`data:${type};base64,${Buffer.concat(chunks).toString('base64')}`)
    } catch { /* The default icon remains visible if the site icon cannot be loaded. */ }
  })
}

function getDefaultViewWebPreferences () {
  return (
    {
      nodeIntegration: false,
      nodeIntegrationInSubFrames: true,
      scrollBounce: true,
      safeDialogs: true,
      safeDialogsMessage: 'Prevent this page from creating additional dialogs',
      preload: __dirname + '/dist/preload.js',
      contextIsolation: true,
      sandbox: true,
      enableRemoteModule: false,
      allowPopups: false,
      enableWebSQL: false,
      autoplayPolicy: (settings.get('enableAutoplay') ? 'no-user-gesture-required' : 'user-gesture-required'),
      // match Chrome's default for anti-fingerprinting purposes (Electron defaults to 0)
      minimumFontSize: 6,
      javascript: !(settings.get('filtering')?.contentTypes?.includes('script'))
    }
  )
}

function createView (existingViewId, id, boundsString, events, javascript, initialHost) {
  if (viewStateMap[id]) {
    console.warn("Creating duplicate view")
  }

  const viewPrefs = Object.assign(getDefaultViewWebPreferences(), {
    partition: 'private-tab-' + require('node:crypto').randomUUID()
  }, javascript === undefined ? null : { javascript })

  viewStateMap[id] = {
    loadedInitialURL: false,
    hasJS: viewPrefs.javascript, // need this later to see if we should swap the view for a JS-enabled one
    nativeToolsHost: !existingViewId ? initialHost : null
  }

  let view
  if (existingViewId) {
    view = temporaryPopupViews[existingViewId]
    delete temporaryPopupViews[existingViewId]

    // the initial URL has already been loaded, so set the background color
    view.setBackgroundColor('#fff')
    viewStateMap[id].loadedInitialURL = true
  } else {
    view = createWebContentsView(viewPrefs)
  }

  bindTabSiteIcon(view, id, initialHost)

  events.forEach(function (event) {
    view.webContents.on(event, function (e) {
      var args = Array.prototype.slice.call(arguments).slice(1)

      const eventTarget = getWindowFromViewContents(view.webContents) || windows.getCurrent()

      if (!eventTarget) {
        //this can happen during shutdown - windows can be destroyed before the corresponding views, and the view can emit an event during that time
        return
      }

      getWindowWebContents(eventTarget).send('view-event', {
        tabId: id,
        event: event,
        args: args
      })
    })
  })

  view.webContents.on('select-bluetooth-device', function (event, deviceList, callback) {
    event.preventDefault()
    callback('')
  })

  view.webContents.setWindowOpenHandler(function (details) {
    const mxchatRecord = mxchatViews.get(id)
    if (mxchatRecord) return mxchatRuntime.openPopup(mxchatRecord, details, openOrdinaryTab)
    if (details.url && !filterPopups(details.url)) {
      return {
        action: 'deny'
      }
    }
    const eventTarget = getWindowFromViewContents(view.webContents) || windows.getCurrent()
    if (!eventTarget) {
      openOrdinaryTab(details.url)
      return { action: 'deny' }
    }

    /*
      Opening a popup with window.open() generally requires features to be set
      So if there are no features, the event is most likely from clicking on a link, which should open a new tab.
      Clicking a link can still have a "new-window" or "foreground-tab" disposition depending on which keys are pressed
      when it is clicked.
      (https://github.com/minbrowser/min/issues/1835)
    */
    if (details.url && details.url !== 'about:blank' && !details.features) {
      getWindowWebContents(eventTarget).send('view-event', {
        tabId: id,
        event: 'new-tab',
        args: [details.url, !(details.disposition === 'background-tab')]
      })
      return {
        action: 'deny'
      }
    }

    return {
      action: 'allow',
      overrideBrowserWindowOptions: { webPreferences: { session: view.webContents.session } },
      createWindow: function (options) {
        const popupView = createWebContentsView(getDefaultViewWebPreferences(), options.webContents)

        var popupId = Math.random().toString()
        temporaryPopupViews[popupId] = popupView

        getWindowWebContents(eventTarget).send('view-event', {
          tabId: id,
          event: 'did-create-popup',
          args: [popupId, details.url]
        })

        return popupView.webContents
      }
    }
  })

  function openOrdinaryTab (url) {
    if (!/^https?:\/\//i.test(url || '')) return
    const host = mxchatViews.get(id)?.host || floatingViews.get(id)?.host
    sendIPCToWindow(host && !host.isDestroyed() ? host : windows.getCurrent(), 'addTab', { url })
  }

  function enforceOrigin (event) {
    const mxchatRecord = mxchatViews.get(id)
    if (!mxchatRecord || mxchatRuntime.sameOrigin(event.url, mxchatRecord.origin)) return
    event.preventDefault()
    openOrdinaryTab(event.url)
  }
  view.webContents.on('will-navigate', enforceOrigin)
  view.webContents.on('will-redirect', event => { if (event.isMainFrame) enforceOrigin(event) })
  view.webContents.on('did-create-window', (child, details) => {
    const record = mxchatViews.get(id)
    if (record) mxchatRuntime.trackPopup(record, child, details, openOrdinaryTab)
  })

  view.webContents.on('ipc-message', function (e, channel, data) {
    var senderURL
    try {
      senderURL = e.senderFrame.url
    } catch (err) {
      // https://github.com/minbrowser/min/issues/2052
      console.warn('dropping message because senderFrame is destroyed', channel, data, err)
      return
    }

    const eventTarget = getWindowFromViewContents(view.webContents) || windows.getCurrent()

    if (!eventTarget) {
      //this can happen during shutdown - windows can be destroyed before the corresponding views, and the view can emit an event during that time
      return
    }

    getWindowWebContents(eventTarget).send('view-ipc', {
      id: id,
      name: channel,
      data: data,
      frameId: e.frameId,
      frameURL: senderURL
    })
  })

  // Open a login prompt when site asks for http authentication
  view.webContents.on('login', (event, authenticationResponseDetails, authInfo, callback) => {
    if (authInfo.scheme !== 'basic') { // Only for basic auth
      return
    }
    event.preventDefault()
    var title = l('loginPromptTitle').replace('%h', authInfo.host)
    createPrompt({
      text: title,
      values: [{ placeholder: l('username'), id: 'username', type: 'text' },
        { placeholder: l('password'), id: 'password', type: 'password' }],
      ok: l('dialogConfirmButton'),
      cancel: l('dialogSkipButton'),
      width: 400,
      height: 200
    }, function (result) {
      // resend request with auth credentials
      callback(result.username, result.password)
    })
  })

  // show an "open in app" prompt for external protocols

  function handleExternalProtocol (e, url, isInPlace, isMainFrame, frameProcessId, frameRoutingId) {
    var knownProtocols = ['http', 'https', 'file', 'min', 'about', 'data', 'javascript', 'chrome'] // TODO anything else?
    if (!knownProtocols.includes(url.split(':')[0])) {
      var externalApp = app.getApplicationNameForProtocol(url)
      if (externalApp) {
        var sanitizedName = externalApp.replace(/[^a-zA-Z0-9.]/g, '')
        if (globalLaunchRequests < 2) {
          globalLaunchRequests++
          setTimeout(function () {
            globalLaunchRequests--
          }, 20000)
          var result = electron.dialog.showMessageBoxSync({
            type: 'question',
            buttons: ['OK', 'Cancel'],
            message: l('openExternalApp').replace('%s', sanitizedName).replace(/\\/g, ''),
            detail: url.length > 160 ? url.substring(0, 160) + '...' : url
          })

          if (result === 0) {
            electron.shell.openExternal(url)
          }
        }
      }
    }
  }

  view.webContents.on('did-start-navigation', handleExternalProtocol)
  /*
  It's possible for an HTTP request to redirect to an external app link
  (primary use case for this is OAuth from desktop app > browser > back to app)
  and did-start-navigation isn't (always?) emitted for redirects, so we need this handler as well
  */
  view.webContents.on('will-redirect', handleExternalProtocol)

  /*
  the JS setting can only be set when the view is created, so swap the view on navigation if the setting value changed
  This can occur if the user manually changed the setting, or if we are navigating between an internal page (always gets JS)
  and an external one
  */
  view.webContents.on('did-start-navigation', function (event) {
    if (event.isMainFrame && !event.isSameDocument) {
      const hasJS = viewStateMap[id].hasJS
      const shouldHaveJS = mxchatViews.has(id) || isNativeToolSite(event.url) ||
        (!(settings.get('filtering')?.contentTypes?.includes('script'))) || event.url.startsWith('min://')
      if (!floatingViews.has(id) && hasJS !== shouldHaveJS) {
        setTimeout(function () {
          view.webContents.stop()
          const currentWindow = getWindowFromViewContents(view.webContents)
          destroyView(id)
          createView(null, id, boundsString, events, shouldHaveJS, currentWindow || initialHost)
          loadURLInView(id, event.url, currentWindow)

          if (currentWindow) {
            setView(id, getWindowWebContents(currentWindow))
            focusView(id)
          }
        }, 0)
      }
    }
  })

  view.setBounds(JSON.parse(boundsString))

  viewMap[id] = view

  return view
}

function destroyView (id) {
  if (!viewMap[id]) {
    return
  }

  const record = floatingViews.get(id)
  floatingViews.delete(id)
  mxchatViews.delete(id)
  if (record?.floating && !record.floating.isDestroyed()) {
    record.floating.destroy()
  }

  windows.getAll().forEach(function (window) {
    if (windows.getState(window).selectedView === id) {
      window.getContentView().removeChildView(viewMap[id])
      windows.getState(window).selectedView = null
    }
  })
  if (!viewMap[id].webContents.isDestroyed()) viewMap[id].webContents.close({ waitForBeforeUnload: false })

  delete viewMap[id]
  delete viewStateMap[id]
}

function destroyAllViews () {
  for (const id in viewMap) {
    destroyView(id)
  }
}

function hasFloatingViews () {
  return [...floatingViews.values()].some(record => record.floating && !record.floating.isDestroyed())
}

function destroyBrowserViews () {
  for (const id in viewMap) {
    const floating = floatingViews.get(id)?.floating
    if (!floating || floating.isDestroyed()) destroyView(id)
  }
}

function setView (id, senderContents) {
  const win = windows.windowFromContents(senderContents).win
  hideTabPreview(win)
  const record = floatingViews.get(id) || mxchatViews.get(id)
  if (record?.floating && !record.floating.isDestroyed()) {
    record.floating.focus()
    return
  }
  if (record) record.host = win

  // changing views can cause flickering, so we only want to call it if the view is actually changing
  // see https://github.com/minbrowser/min/issues/1966
  if (windows.getState(win).selectedView !== id) {
    void captureTabPreview(viewMap[windows.getState(win).selectedView])
    //remove all prior views
    win.getContentView().children.slice(1).forEach(child => win.getContentView().removeChildView(child))
    if (viewStateMap[id].loadedInitialURL) {
      win.getContentView().addChildView(viewMap[id])
    } else {
      win.getContentView().removeChildView(viewMap[id])
    }
    windows.getState(win).selectedView = id
  }
}

function setBounds (id, bounds) {
  if (viewMap[id] && !floatingViews.has(id)) {
    viewMap[id].setBounds(bounds)
  }
}

function focusView (id) {
  const detached = floatingViews.get(id)?.floating
  if (detached && !detached.isDestroyed()) {
    detached.focus()
    return true
  }
  // empty views can't be focused because they won't propogate keyboard events correctly, see https://github.com/minbrowser/min/issues/616
  // also, make sure the view exists, since it might not if the app is shutting down
  if (viewMap[id] && (viewMap[id].webContents.getURL() !== '' || viewMap[id].webContents.isLoading())) {
    viewMap[id].webContents.focus()
    return true
  } else if (getWindowFromViewContents(viewMap[id]?.webContents)) {
    getWindowWebContents(getWindowFromViewContents(viewMap[id]?.webContents)).focus()
    return true
  }
}

function hideCurrentView (senderContents) {
  const win = windows.windowFromContents(senderContents).win
  hideTabPreview(win)
  const currentId = windows.getState(win).selectedView
  if (currentId) {
    win.getContentView().removeChildView(viewMap[currentId])
    windows.getState(win).selectedView = null
    if (win.isFocused()) {
      getWindowWebContents(win).focus()
    }
  }
}

function getView (id) {
  return viewMap[id]
}

function getTabIDFromWebContents (contents) {
  for (var id in viewMap) {
    if (viewMap[id].webContents === contents) {
      return id
    }
  }
}

function getWindowFromViewContents (webContents) {
  const viewId = Object.keys(viewMap).find(id => viewMap[id].webContents === webContents)
  const host = (floatingViews.get(viewId) || mxchatViews.get(viewId))?.host
  if (host && !host.isDestroyed()) return host
  return windows.getAll().find(win => windows.getState(win).selectedView === viewId)
}

ipc.on('createView', function (e, args) {
  const owner = windows.windowFromContents(e.sender)?.win
  if (!owner) return
  createView(args.existingViewId, args.id, args.boundsString, args.events, undefined, owner)
})

function isNativeToolSite (url) {
  const origin = settings.get('nativeToolsOrigin')
  return Boolean(origin && mxchatRuntime.sameOrigin(url, origin))
}

function startNativeToolsForFrame (event) {
  const frame = event.senderFrame
  if (!frame || frame !== event.sender.mainFrame || !isNativeToolSite(frame.origin) ||
    !mxchatRuntime.sameOrigin(frame.url, frame.origin)) return false
  const id = getTabIDFromWebContents(event.sender)
  const view = viewMap[id]
  const host = getWindowFromViewContents(event.sender) || viewStateMap[id]?.nativeToolsHost
  if (!view || !host || host.isDestroyed() || !viewStateMap[id]?.nativeToolsHost) return false
  try {
    const current = mxchatViews.get(id)
    if (current) return current.origin === frame.origin
    if (floatingViews.has(id)) return false
    const record = mxchatRuntime.prepare(frame.origin)
    record.isOriginAllowed = () => isNativeToolSite(record.origin)
    mxchatRuntime.add(record, view, host, checkMxchatModels)
    mxchatViews.set(id, record)
    return true
  } catch (error) {
    console.warn('Could not start local page tools:', error.message)
    return false
  }
}

ipc.on('min:native-tools-bootstrap', event => {
  event.returnValue = startNativeToolsForFrame(event)
})

ipc.on('destroyView', function (e, id) {
  destroyView(id)
})

ipc.on('destroyAllViews', function () {
  destroyAllViews()
})

ipc.on('setView', function (e, args) {
  setView(args.id, e.sender)
  setBounds(args.id, args.bounds)
  if (args.focus && BrowserWindow.fromWebContents(e.sender) && BrowserWindow.fromWebContents(e.sender).isFocused()) {
    const couldFocus = focusView(args.id)
    if (!couldFocus) {
      e.sender.focus()
    }
  }
})

ipc.on('setBounds', function (e, args) {
  setBounds(args.id, args.bounds)
})

ipc.on('focusView', function (e, id) {
  focusView(id)
})

ipc.on('hideCurrentView', function (e) {
  hideCurrentView(e.sender)
})

function loadURLInView (id, url, win) {
  if (!viewMap[id]) return
  const record = mxchatViews.get(id)
  if (record && !mxchatRuntime.sameOrigin(url, record.origin)) {
    if (/^https?:\/\//i.test(url) && win) sendIPCToWindow(win, 'addTab', { url })
    return
  }
  // wait until the first URL is loaded to set the background color so that new tabs can use a custom background
  if (!viewStateMap[id].loadedInitialURL) {
    // Give the site a chance to display something before setting the background, in case it has its own dark theme
    viewMap[id].webContents.once('dom-ready', function() {
      viewMap[id]?.setBackgroundColor('#fff')
    })
    // If the view has no URL, it won't be attached yet
    if (win && id === windows.getState(win).selectedView) {
      win.getContentView().addChildView(viewMap[id])
    }
  }
  viewMap[id].webContents.loadURL(url).catch(error => {
    if (error.code !== 'ERR_ABORTED') console.warn('Navigation failed:', error.message)
  })
  viewStateMap[id].loadedInitialURL = true
}

ipc.on('loadURLInView', function (e, args) {
  const win = windows.windowFromContents(e.sender)?.win
  loadURLInView(args.id, args.url, win)
})

ipc.on('callViewMethod', function (e, data) {
  var error, result
  try {
    var webContents = viewMap[data.id].webContents
    var methodOrProp = webContents[data.method]
    if (methodOrProp instanceof Function) {
      // call function
      result = methodOrProp.apply(webContents, data.args)
    } else {
      // set property
      if (data.args && data.args.length > 0) {
        webContents[data.method] = data.args[0]
      }
      // read property
      result = methodOrProp
    }
  } catch (e) {
    error = e
  }
  if (result instanceof Promise) {
    result.then(function (result) {
      if (data.callId) {
        e.sender.send('async-call-result', { callId: data.callId, error: null, result })
      }
    })
    result.catch(function (error) {
      if (data.callId) {
        e.sender.send('async-call-result', { callId: data.callId, error, result: null })
      }
    })
  } else if (data.callId) {
    e.sender.send('async-call-result', { callId: data.callId, error, result })
  }
})

ipc.handle('getNavigationHistory', function (e, id) {
  if (!viewMap[id]?.webContents) {
    return null
  }
  const entries = []
  const activeIndex = viewMap[id].webContents.navigationHistory.getActiveIndex()
  const size = viewMap[id].webContents.navigationHistory.length()

  for (let i = 0; i < size; i++) {
    entries.push(viewMap[id].webContents.navigationHistory.getEntryAtIndex(i))
  }

  return {
    activeIndex,
    entries
  }
})

ipc.on('getCapture', function (e, data) {
  var view = viewMap[data.id]
  if (!view?.webContents) {
    // view could have been destroyed
    return
  }

  view.webContents.capturePage().then(function (img) {
    var size = img.getSize()
    if (size.width === 0 && size.height === 0) {
      return
    }
    img = img.resize({ width: data.width, height: data.height })
    e.sender.send('captureData', { id: data.id, url: img.toDataURL() })
  })
    .catch(e => {
      console.error('Error capturing page:', e)
    })
})

ipc.on('saveViewCapture', function (e, data) {
  var view = viewMap[data.id]
  if (!view) {
    // view could have been destroyed
  }

  view.webContents.capturePage().then(function (image) {
    view.webContents.downloadURL(image.toDataURL())
  })
})

global.getView = getView
