var viewMap = {} // id: view
var viewStateMap = {} // id: view state

var temporaryPopupViews = {} // id: view
const pendingFormPopups = new WeakMap()
const mxchatRuntime = require('./mxchat-runtime/session.cjs')
const mxchatPreviews = require('./mxchat-runtime/preview-windows.cjs')
const mxchatViews = new Map()
const floatingViews = new Map()
const privateViewCounts = new Map()
let checkingMxchatModels = false

function showModelPrompt (host, options) {
  return new Promise(resolve => createPrompt({
    parent: host, width: 432, height: options.rows ? (options.text ? 268 : 224) : 165, cancel: false, ...options
  }, resolve))
}

async function checkMxchatModels (window) {
  const host = window && !window.isDestroyed() ? window : windows.getCurrent()
  if (!host || !['win32', 'darwin'].includes(process.platform) || checkingMxchatModels) return
  checkingMxchatModels = true
  try {
    const models = mxchatRuntime.modelStore()
    const [dictation, transcription] = await Promise.all([models.active('streaming'), models.active('sensevoice')])
    if (host.isDestroyed()) return
    const allInstalled = dictation && transcription
    await showModelPrompt(host, {
      title: '离线模型',
      rows: [
        { name: '语音输入 · Zipformer', ready: Boolean(dictation) },
        { name: '语音转写 · SenseVoice', ready: Boolean(transcription) }
      ],
      text: allInstalled ? undefined : '未检测到完整的本地模型。请使用随包附带离线模型的 Min 版本。',
      ok: '完成'
    })
  } catch (error) {
    if (!host.isDestroyed()) await showModelPrompt(host, { title: '模型检测失败', text: error.message, ok: '关闭' })
  } finally { checkingMxchatModels = false }
}

async function popOutCurrentPage (window) {
  const host = window && windows.getAll().includes(window) ? window : windows.getCurrent()
  if (!host) return
  const chrome = getWindowWebContents(host)
  try {
    const id = await chrome.executeJavaScript('tabs.getSelected()')
    if (!windows.getAll().includes(host)) return
    const view = viewMap[id]
    const contents = view?.webContents
    if (!contents || contents.isDestroyed() || !/^(https?:|file:)/i.test(contents.getURL())) {
      createPrompt({ parent: host, title: '弹出页面', text: '打开网页后即可弹出当前页面。', ok: '关闭', cancel: false, width: 440, height: 170 }, () => {})
      return
    }
    await mxchatRuntime.updatePopOutFocus(contents, 'snapshot')
    if (!windows.getAll().includes(host) || viewMap[id] !== view || contents.isDestroyed()) return
    const existing = floatingViews.get(id)
    if (existing?.floating && !existing.floating.isDestroyed()) {
      if (existing.floating.isMinimized()) existing.floating.restore()
      existing.floating.focus()
      return
    }
    const record = mxchatViews.get(id) || { view, mode: 'chat' }
    const win = mxchatRuntime.popOut(record, host, () => {
      if (floatingViews.get(id) !== record) return
      floatingViews.delete(id)
      const owner = windows.getAll().includes(record.host) ? record.host : windows.getCurrent()
      if (owner && viewMap[id] === view && !contents.isDestroyed()) {
        record.host = owner
        sendIPCToWindow(owner, 'mxchat-tab-reattached', id)
        if (owner.isMinimized()) owner.restore()
        owner.show()
        return
      }
      destroyView(id)
      if (owner) sendIPCToWindow(owner, 'mxchat-close-tab', id)
      if (!windows.getAll().length && !hasFloatingViews() && process.platform !== 'darwin') app.quit()
    })
    record.host = host
    floatingViews.set(id, record)
    if (windows.getState(host).selectedView === id) windows.getState(host).selectedView = null
    sendIPCToWindow(host, 'mxchat-tab-detached', id)
    if (win.isDestroyed() || contents.isDestroyed() || floatingViews.get(id) !== record) return
    win.show()
    mxchatRuntime.sendWindowState(record)
    contents.focus()
    await mxchatRuntime.updatePopOutFocus(contents, 'restore')
  } catch (error) {
    if (!host.isDestroyed()) createPrompt({ parent: host, title: '无法弹出页面', text: error.message, ok: '关闭', cancel: false, width: 440, height: 170 }, () => {})
  }
}

async function localToolsTarget (window) {
  const focused = window || BaseWindow.getFocusedWindow()
  const detached = [...floatingViews].find(([, record]) => record.floating === focused)
  const host = detached ? focused : window && windows.getAll().includes(window) ? window : windows.getCurrent()
  if (!host || host.isDestroyed()) return {}
  const id = detached ? detached[0] : await getWindowWebContents(host).executeJavaScript('tabs.getSelected()')
  return { host, id, contents: viewMap[id]?.webContents }
}

async function enableLocalToolsForPage (window) {
  let host
  try {
    const target = await localToolsTarget(window)
    const { id, contents } = target
    host = target.host
    if (!host || host.isDestroyed()) return
    if (!contents || contents.isDestroyed() || !viewStateMap[id]?.nativeToolsHost) {
      throw Error('请在地址栏打开需要使用本机工具的网站。')
    }
    const origin = mxchatRuntime.localToolsOrigin(contents.getURL())
    if (origin !== settings.get('nativeToolsOrigin')) settings.set('nativeToolsOrigin', origin)
    settings.set('nativeToolsMicrophoneOrigin', origin)
    if (!mxchatViews.has(id)) contents.reload()
    await showMicrophoneStatus(window, origin)
  } catch (error) {
    if (host && !host.isDestroyed()) createPrompt({
      parent: host, title: '启用本机工具', text: error.message, ok: '关闭', cancel: false, width: 440, height: 170
    }, () => {})
  }
}

async function showMicrophoneStatus (window, enabledOrigin) {
  const { host, contents } = await localToolsTarget(window)
  if (!host || host.isDestroyed()) return
  const origin = enabledOrigin || URL.parse(contents?.getURL() || '')?.origin
  const trusted = Boolean(origin && hasPersistentMicrophonePermission(origin))
  const allowed = Boolean(origin && hasPageMicrophonePermission(contents, origin))
  const status = ['win32', 'darwin'].includes(process.platform)
    ? electron.systemPreferences.getMediaAccessStatus('microphone') : 'unknown'
  const blocked = status === 'denied' || status === 'restricted'
  await dialog.showMessageBox(host, {
    type: blocked ? 'warning' : 'info',
    title: '麦克风权限',
    message: blocked ? '系统未允许 Min 使用麦克风' : allowed ? '麦克风：已授权' : '麦克风：尚未授权',
    detail: (origin && origin !== 'null' ? origin + '\n\n' : '') + (blocked
      ? '请在系统设置的「隐私与安全性 → 麦克风」里允许 Min（Windows 上需允许桌面应用），然后重试。'
      : trusted
        ? '这是你已信任的站点。点击录音或长按语音输入时，无需再次向 Min 授权。授权不代表正在录音。可在「本机工具网站」中撤销。' +
          (status === 'not-determined' ? '\n\n首次录音时，系统仍可能另外询问。' : '')
        : allowed ? '仅此标签页获准使用麦克风。重新加载或关闭页面后失效。'
          : '在聊天里点击录音或长按语音输入；Min 会在当前窗口询问是否允许。'),
    buttons: ['知道了']
  })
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

// A URL-only new tab starts a fresh private partition and always issues a GET.
// Let Chromium continue the original form/download request instead, including
// its referrer policy and redirects. Ordinary links still get isolated tabs.
function keepFormNavigation (sourceURL, details) {
  const source = URL.parse(sourceURL)
  const target = URL.parse(details.url)
  if (!source || !['http:', 'https:'].includes(source.protocol)) return false

  // Tally can open a blank window and set location asynchronously, or start
  // from an opaque URL on another of its own subdomains.
  const tally = url => url.protocol === 'https:' && !url.port && /(^|\.)tally\.so$/.test(url.hostname)
  if (!details.url || details.url === 'about:blank') {
    return tally(source) && (!details.frameName || details.frameName === '_blank')
  }
  if (!target || !['http:', 'https:'].includes(target.protocol) || target.username || target.password) return false
  if (tally(source) && tally(target)) return true
  return source.origin === target.origin &&
    (Boolean(details.postBody) || /\/(?:download|export)(?:\/|$)/i.test(target.pathname))
}

function closeDownloadedFormPopup (contents) {
  const pending = pendingFormPopups.get(contents)
  if (!pending || contents.isDestroyed() || !['', 'about:blank'].includes(contents.getURL())) return
  // A small attachment can finish before the renderer adopts its popup.
  pending.finished = true
  const id = getTabIDFromWebContents(contents)
  if (!id) return
  pendingFormPopups.delete(contents)
  sendIPCToWindow(getWindowFromViewContents(contents) || pending.host, 'mxchat-close-tab', id)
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

function createView (existingViewId, id, boundsString, events, javascript, initialHost, webOnly = false) {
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
  const contents = view.webContents
  const previewOwner = { session: contents.session, children: new Set(), popups: new Map(), warmOcr: mxchatRuntime.warmOcr }
  viewStateMap[id].previewOwner = previewOwner
  contents.once('destroyed', () => {
    for (const child of previewOwner.children) if (!child.isDestroyed()) child.destroy()
  })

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
    if (details.url && !filterPopups(details.url)) {
      return {
        action: 'deny'
      }
    }
    const sourceURL = contents.getURL()
    if (mxchatPreviews.isChatWebLink(details)) {
      openOrdinaryTab(details.url, true)
      return { action: 'deny' }
    }
    const formNavigation = !mxchatRecord && !details.frameName?.startsWith('mxchat-') &&
      keepFormNavigation(sourceURL, details)
    if (!formNavigation && mxchatPreviews.isPreviewRequest(details)) {
      return mxchatPreviews.openPreview(previewOwner, details, URL.parse(sourceURL)?.origin, openOrdinaryTab)
    }
    if (mxchatRecord || (floatingViews.has(id) && !formNavigation)) {
      openOrdinaryTab(details.url)
      return { action: 'deny' }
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
    if (!formNavigation && details.url && details.url !== 'about:blank' && !details.features) {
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
        const popupView = createWebContentsView({ ...getDefaultViewWebPreferences(), session: contents.session }, options.webContents)
        if (formNavigation) {
          const child = popupView.webContents
          pendingFormPopups.set(child, { host: eventTarget })
          // Once a page actually commits, a later download must not close it.
          const onCommit = (_, url) => {
            if (url === 'about:blank') return
            child.off('did-navigate', onCommit)
            pendingFormPopups.delete(child)
          }
          child.on('did-navigate', onCommit)
        }

        var popupId = Math.random().toString()
        temporaryPopupViews[popupId] = popupView

        getWindowWebContents(eventTarget).send('view-event', {
          tabId: id,
          event: 'did-create-popup',
          args: [popupId, details.url, details.disposition === 'background-tab', webOnly]
        })

        return popupView.webContents
      }
    }
  })

  function openOrdinaryTab (url, fromChatLink = false) {
    if (!/^https?:\/\//i.test(url || '')) return
    const host = mxchatViews.get(id)?.host || floatingViews.get(id)?.host
    const targetWindow = host && !host.isDestroyed() ? host : windows.getCurrent()
    if (!targetWindow || targetWindow.isDestroyed()) return
    sendIPCToWindow(targetWindow, 'addTab', { url, webOnly: fromChatLink })
    if (fromChatLink) {
      if (targetWindow.isMinimized()) targetWindow.restore()
      targetWindow.show()
      targetWindow.moveTop()
      targetWindow.focus()
    }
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
    mxchatPreviews.trackPreview(previewOwner, child, details, URL.parse(contents.getURL())?.origin, openOrdinaryTab)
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

    if (channel === 'close-window' && floatingViews.has(id)) {
      if (e.senderFrame === contents.mainFrame) floatingViews.get(id).floating?.close()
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

  function handleExternalProtocol (e, legacyURL) {
    const url = typeof legacyURL === 'string' ? legacyURL : e.url
    const scheme = URL.parse(url)?.protocol
    if (scheme && !['http:', 'https:', 'file:', 'min:', 'about:', 'data:', 'javascript:', 'chrome:', 'blob:'].includes(scheme)) {
      if (webOnly) {
        // Links opened from mxchat are web navigations, not requests to launch
        // desktop programs. Leave the webpage open, including its fallback UI.
        e.preventDefault?.()
        return
      }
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
  if (webOnly) view.webContents.on('will-frame-navigate', handleExternalProtocol)

  /*
  the JS setting can only be set when the view is created, so swap the view on navigation if the setting value changed
  This can occur if the user manually changed the setting, or if we are navigating between an internal page (always gets JS)
  and an external one
  */
  view.webContents.on('did-start-navigation', function (event) {
    if (viewMap[id] === view && event.isMainFrame && !event.isSameDocument) {
      const hasJS = viewStateMap[id].hasJS
      const shouldHaveJS = mxchatViews.has(id) || isNativeToolSite(event.url) ||
        (!(settings.get('filtering')?.contentTypes?.includes('script'))) || event.url.startsWith('min://')
      if (!floatingViews.has(id) && hasJS !== shouldHaveJS) {
        setTimeout(function () {
          if (viewMap[id] !== view || contents.isDestroyed() || floatingViews.has(id)) return
          view.webContents.stop()
          const currentWindow = getWindowFromViewContents(view.webContents)
          destroyView(id)
          createView(null, id, boundsString, events, shouldHaveJS, currentWindow || initialHost, webOnly)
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
  if (pendingFormPopups.get(contents)?.finished) closeDownloadedFormPopup(contents)

  return view
}

function destroyView (id) {
  const view = viewMap[id]
  if (!view) return
  const contents = view.webContents

  const record = floatingViews.get(id)
  floatingViews.delete(id)
  mxchatViews.delete(id)
  delete viewMap[id]
  delete viewStateMap[id]
  if (record?.floating && !record.floating.isDestroyed()) {
    record.floating.destroy()
  }

  windows.getAll().forEach(function (window) {
    if (windows.getState(window).selectedView === id) {
      window.getContentView().removeChildView(view)
      windows.getState(window).selectedView = null
    }
  })
  if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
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
  const win = windows.windowFromContents(senderContents)?.win
  const view = viewMap[id]
  const contents = view?.webContents
  if (!win || !contents || contents.isDestroyed()) return
  hideTabPreview(win)
  const record = floatingViews.get(id) || mxchatViews.get(id)
  if (record?.floating && !record.floating.isDestroyed()) return
  if (record) record.host = win

  // changing views can cause flickering, so we only want to call it if the view is actually changing
  // see https://github.com/minbrowser/min/issues/1966
  if (windows.getState(win).selectedView !== id) {
    void captureTabPreview(viewMap[windows.getState(win).selectedView])
    //remove all prior views
    win.getContentView().children.slice(1).forEach(child => win.getContentView().removeChildView(child))
    if (viewStateMap[id].loadedInitialURL) {
      win.getContentView().addChildView(view)
      view.setVisible(true)
    }
    windows.getState(win).selectedView = id
  }
}

function setBounds (id, bounds) {
  if (viewMap[id] && !floatingViews.has(id)) {
    viewMap[id].setBounds(bounds)
  }
}

function focusView (id, win, allowFloating = true) {
  const contents = viewMap[id]?.webContents
  if (!contents || contents.isDestroyed()) return false
  const detached = floatingViews.get(id)?.floating
  if (detached && !detached.isDestroyed()) {
    if (!allowFloating) return false
    if (detached.isMinimized()) detached.restore()
    detached.focus()
    return true
  }
  if (win && windows.getState(win)?.selectedView !== id) return false
  // empty views can't be focused because they won't propogate keyboard events correctly, see https://github.com/minbrowser/min/issues/616
  // also, make sure the view exists, since it might not if the app is shutting down
  if (contents.getURL() !== '' || contents.isLoading()) {
    contents.focus()
    return true
  }
  return false
}

function hideCurrentView (senderContents) {
  const win = windows.windowFromContents(senderContents).win
  hideTabPreview(win)
  const currentId = windows.getState(win).selectedView
  if (currentId) {
    if (viewMap[currentId]) win.getContentView().removeChildView(viewMap[currentId])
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
  if (!webContents || webContents.isDestroyed()) return
  const viewId = Object.keys(viewMap).find(id => viewMap[id].webContents === webContents)
  if (!viewId) return
  const host = (floatingViews.get(viewId) || mxchatViews.get(viewId))?.host
  if (host && !host.isDestroyed()) return host
  return windows.getAll().find(win => windows.getState(win).selectedView === viewId)
}

ipc.on('createView', function (e, args) {
  const owner = windows.windowFromContents(e.sender)?.win
  if (!owner) return
  createView(args.existingViewId, args.id, args.boundsString, args.events, undefined, owner, args.webOnly === true)
})

function isNativeToolSite (url) {
  const origin = settings.get('nativeToolsOrigin')
  return Boolean(origin && mxchatRuntime.sameOrigin(url, origin))
}

settings.listen('nativeToolsOrigin', origin => {
  const microphone = settings.get('nativeToolsMicrophoneOrigin')
  if (microphone && microphone !== origin) settings.set('nativeToolsMicrophoneOrigin', '')
})

function startNativeToolsForFrame (event) {
  const contents = event.sender
  const frame = event.senderFrame
  if (!frame || frame !== contents.mainFrame || !isNativeToolSite(frame.origin) ||
    !mxchatRuntime.sameOrigin(frame.url, frame.origin)) return false
  const id = getTabIDFromWebContents(contents)
  const view = viewMap[id]
  const host = getWindowFromViewContents(contents) || viewStateMap[id]?.nativeToolsHost
  if (!view || !host || host.isDestroyed() || !viewStateMap[id]?.nativeToolsHost) return false
  try {
    const current = mxchatViews.get(id)
    if (current) return current.origin === frame.origin
    const detached = floatingViews.get(id)
    const record = Object.assign(detached || {}, mxchatRuntime.prepare(frame.origin, viewStateMap[id].previewOwner),
      detached && { mode: detached.mode })
    record.isOriginAllowed = () => isNativeToolSite(record.origin)
    record.checkMicrophone = contents => hasPageMicrophonePermission(contents, record.origin)
    record.requestMicrophone = (contents, answer, url) => requestPageMicrophone(contents, answer, url, true)
    record.chatWindow = () => floatingViews.get(id)?.floating || getWindowFromViewContents(contents) || host
    record.focusChat = () => focusChatTab(id, contents, record.chatWindow())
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

// These controls only affect a chat page's own records window and its opener.
ipc.handle('min:chat-records-window', (event, name, action) => {
  if (typeof name !== 'string' || !/^mxchat-client-records-[0-9a-f-]{36}$/.test(name) ||
    !['minimize', 'focus-chat'].includes(action)) return false
  const contents = event.sender
  const frame = event.senderFrame
  const id = getTabIDFromWebContents(contents)
  if (!frame || frame !== contents.mainFrame || !/^https?:/.test(frame.url) ||
    !mxchatRuntime.sameOrigin(contents.getURL(), frame.origin)) return false
  const preview = mxchatPreviews.getLocalPreview(viewStateMap[id]?.previewOwner, name, frame.origin)
  if (!preview || !preview.win.isFocused()) return false
  if (action === 'minimize') {
    preview.win.minimize()
    return true
  }
  const detached = floatingViews.get(id)?.floating
  const win = detached || getWindowFromViewContents(contents) || viewStateMap[id]?.nativeToolsHost
  return focusChatTab(id, contents, win)
})

function focusChatTab (id, contents, win) {
  if (!win || win.isDestroyed()) return false
  if (win.isMinimized()) win.restore()
  win.show()
  win.moveTop()
  win.focus()
  if (win === floatingViews.get(id)?.floating) contents.focus()
  else sendIPCToWindow(win, 'mxchat-focus-tab', id)
  return true
}

// The webpage can request a browser-owned prompt, never grant itself access.
const nativeConsentRequests = new WeakMap()
ipc.handle('min:request-native-tools', async (event, feature = 'tools', previewId) => {
  if (!['tools', 'ocr', 'speech'].includes(feature)) return false
  const contents = event.sender
  const frame = event.senderFrame
  const id = getTabIDFromWebContents(contents)
  const floating = floatingViews.get(id)?.floating
  const browserHost = getWindowFromViewContents(contents)
  const chatHost = floating || (browserHost && windows.getState(browserHost)?.selectedView === id ? browserHost : null)
  const focused = BaseWindow.getFocusedWindow()
  const host = focused && (focused === chatHost || viewStateMap[id]?.previewOwner.children.has(focused)) ? focused : null
  if (!['win32', 'darwin'].includes(process.platform) || !frame || frame !== contents.mainFrame ||
    !host || host.isDestroyed() || !host.isFocused() ||
    viewMap[id]?.webContents !== contents || !viewStateMap[id]?.nativeToolsHost) return false
  const origin = mxchatRuntime.localToolsOrigin(frame.url)
  if (frame.origin !== origin || !mxchatRuntime.sameOrigin(contents.getURL(), origin)) return false
  let mediaPreview
  const popupOwner = viewStateMap[id]?.previewOwner
  if (previewId != null) {
    if (feature !== 'ocr' || typeof previewId !== 'string' || !/^mxchat-media-[0-9a-f-]{36}$/.test(previewId)) return false
    mediaPreview = mxchatPreviews.getLocalPreview(popupOwner, previewId, origin)
    if (!mediaPreview || mediaPreview.win !== host || !mxchatPreviews.consumePreviewGesture(mediaPreview.contents)) return false
  }
  const speech = feature === 'speech'
  const trusted = isNativeToolSite(origin)
  const checkSystemMicrophone = async () => {
    if (!await microphoneAllowedBySystem()) {
      throw Error('系统未允许 Min 使用麦克风。请在系统设置的「隐私与安全性 → 麦克风」中允许访问，然后重试。')
    }
    return !contents.isDestroyed() && contents.mainFrame === frame &&
      hasPersistentMicrophonePermission(origin) && mxchatRuntime.sameOrigin(contents.getURL(), origin)
  }
  if (trusted && (!speech || hasPersistentMicrophonePermission(origin))) {
    if (!startNativeToolsForFrame(event)) return false
    return speech ? checkSystemMicrophone() : true
  }
  const now = Date.now()
  const pending = nativeConsentRequests.get(contents)
  if (pending && (pending.open || now - pending.finished < 1500)) return false
  const request = { open: true, finished: 0 }
  nativeConsentRequests.set(contents, request)
  const previous = settings.get('nativeToolsOrigin')
  const previousMicrophone = settings.get('nativeToolsMicrophoneOrigin')
  const replacing = previous && previous !== origin
  const scope = trusted
    ? '允许此站点使用麦克风，将语音转成文字。不会启用摄像头。'
    : speech
      ? '允许此站点使用 Min 本机工具和麦克风，将语音转成文字。不会启用摄像头。'
      : feature === 'ocr'
        ? '允许此站点使用 Min 本机工具，从图片中提取文字。此操作不会授权麦克风。'
        : '允许此站点使用 Min 本机工具，包括图片文字识别、截图和离线音频处理。麦克风需另行授权。'
  let navigated = false
  const cancel = () => {
    navigated = true
    if (request.prompt && !request.prompt.isDestroyed()) request.prompt.destroy()
  }
  const onNavigate = change => { if (change.isMainFrame && !change.isSameDocument) cancel() }
  contents.on('did-start-navigation', onNavigate)
  contents.once('destroyed', cancel)
  host.once('closed', cancel)
  try {
    const approved = await new Promise(resolve => {
      request.prompt = createPrompt({
        parent: host,
        width: 480,
        height: replacing ? 290 : 230,
        title: speech ? '允许语音输入使用麦克风？' : feature === 'ocr' ? '允许使用本机图片文字识别？' : '允许使用 Min 本机工具？',
        origin,
        text: scope + '可在 Min 设置中撤销。' +
          (replacing ? '\n\n此设置会替换此前信任的站点：\n' + previous : ''),
        ok: '允许此站点',
        cancel: '暂不授权',
        focusCancel: true,
        foreground: true
      }, result => resolve(Boolean(result)))
    })
    if (!approved || navigated || host.isDestroyed() || contents.isDestroyed() ||
      contents.mainFrame !== frame || viewMap[id]?.webContents !== contents ||
      (mediaPreview && !mxchatPreviews.getLocalPreview(popupOwner, previewId, origin)) ||
      !mxchatRuntime.sameOrigin(contents.getURL(), origin) || settings.get('nativeToolsOrigin') !== previous ||
      settings.get('nativeToolsMicrophoneOrigin') !== previousMicrophone) return false
    if (!trusted) settings.set('nativeToolsOrigin', origin)
    if (!startNativeToolsForFrame(event)) {
      if (!trusted) {
        settings.set('nativeToolsOrigin', previous || '')
        settings.set('nativeToolsMicrophoneOrigin', previousMicrophone || '')
      }
      throw Error('Min 无法启动本机工具，请重试')
    }
    if (!speech) return true
    settings.set('nativeToolsMicrophoneOrigin', origin)
    return await checkSystemMicrophone() && !navigated
  } finally {
    if (!contents.isDestroyed()) {
      contents.removeListener('did-start-navigation', onNavigate)
      contents.removeListener('destroyed', cancel)
    }
    if (!host.isDestroyed()) host.removeListener('closed', cancel)
    request.open = false
    request.finished = Date.now()
  }
})

ipc.on('destroyView', function (e, id) {
  destroyView(id)
})

ipc.on('destroyAllViews', function () {
  destroyAllViews()
})

ipc.on('setView', function (e, args) {
  const win = windows.windowFromContents(e.sender)?.win
  if (!win) return
  setBounds(args.id, args.bounds)
  setView(args.id, e.sender)
  if (args.focus && win.isFocused()) {
    const couldFocus = focusView(args.id, win)
    if (!couldFocus) {
      e.sender.focus()
    }
  }
})

ipc.on('setBounds', function (e, args) {
  setBounds(args.id, args.bounds)
})

ipc.on('focusView', function (e, id) {
  const win = windows.windowFromContents(e.sender)?.win
  if (win?.isFocused()) focusView(id, win, false)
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
