const { app, ipcMain, BaseWindow, nativeTheme, dialog, safeStorage, Notification } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { release } = require('node:os')
const { startHelper, validOrigin } = require('./server.cjs')
const { createOfflineSpeech } = require('./offline-speech.cjs')
const { createBibleTranscription } = require('./bible-transcription.cjs')
const { modelStore: openModelStore, recognizeImage, windowsOcr } = require('./windows.cjs')
const { navigationAccount, readDesktopBookmarks } = require('./desktop-navigation-import.cjs')
const { OfficeDraftStore } = require('./office/office-drafts.cjs')
const { registerOfficeWindows } = require('./office/office-window.cjs')
const { createChatNotifications } = require('./chat-notifications.cjs')
const { previewImageAction } = require('./preview-image-actions.cjs')
const { isLocalClipboardPreview } = require('./preview-windows.cjs')
const { captureAssets } = require('./capture-assets.cjs')
const { bundledOcr } = require('./paddle-ocr.cjs')
const { createStrip, supported: supportsLocalChrome, sizes: stripSizes } = require('./window-chrome.cjs')

const sessions = new Map()
const cleanup = new Set()
const prefix = 'mxchat-private-'
const tagPattern = /^mxchat-private-[0-9a-f-]{36}$/
const supportsBackdrop = process.platform === 'win32' && Number(release().split('.')[2]) >= 22621
let nativeCapture, captureOwner, captureSession
const packagedOcr = bundledOcr(process.resourcesPath)
function warmOcr () {
  if (packagedOcr) void packagedOcr.warm().catch(() => {})
  else if (process.platform === 'win32') windowsOcr.warm()
}
void app.whenReady().then(warmOcr)
app.once('will-quit', () => {
  packagedOcr?.close()
  windowsOcr.close()
})

async function recognizeWithFallback (run, fallback, signal) {
  let empty = false
  try {
    const result = await run()
    if (result.text || !fallback) return result
    empty = true
  } catch (error) {
    if (signal?.aborted || error.code === 'OCR_BUSY') throw error
    if (!fallback) throw Error('本机图文识别未完成，请用清晰原图重试')
  }
  const result = await fallback()
  const reason = empty ? 'PP-OCRv5 未识别到文字' : 'PP-OCRv5 暂不可用'
  return { ...result, fallback: true, notice: [reason, result.notice].filter(Boolean).join(' · ') }
}

function prepare (origin, owner) {
  return { origin: validOrigin(origin), tag: prefix + randomUUID(), ...owner, mode: 'login', material: 'none', closed: false, requestController: new AbortController() }
}

function sameOrigin (value, origin) {
  try { return new URL(value).origin === origin } catch { return false }
}

function localToolsOrigin (value) {
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return validOrigin(url.origin)
  } catch {}
  throw Error('请先打开可信的 HTTPS 网站。')
}

function add (record, view, host, checkModels) {
  record.view = view
  record.session = view.webContents.session
  record.host = host
  record.checkModels = checkModels
  sessions.set(view.webContents.id, record)
  warmOcr()
  view.webContents.once('destroyed', () => void dispose(record))
  view.webContents.on('render-process-gone', () => chatNotifications.reset(record))
  view.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) chatNotifications.reset(record)
  })

  function audioPermission (contents, requestOrigin, details) {
    return !record.closed && record.isOriginAllowed() && contents && !contents.isDestroyed() &&
      contents === record.view.webContents && details.isMainFrame &&
      sameOrigin(requestOrigin, record.origin) && sameOrigin(contents.getURL(), record.origin)
  }
  function previewClipboard (contents, permission, requestOrigin, details) {
    return permission === 'clipboard-sanitized-write' && details.isMainFrame &&
      (!requestOrigin || requestOrigin === 'about:blank' || sameOrigin(requestOrigin, record.origin)) &&
      !record.closed && record.isOriginAllowed() && sameOrigin(record.view.webContents.getURL(), record.origin) &&
      isLocalClipboardPreview(contents, record.origin, record.popups)
  }
  record.session.setPermissionRequestHandler((contents, permission, answer, details) => {
    const scoped = audioPermission(contents, details.requestingUrl, details)
    if (scoped && permission === 'media' && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio') {
      if (record.requestMicrophone) record.requestMicrophone(contents, answer, details.requestingUrl)
      else answer(false)
      return
    }
    answer(previewClipboard(contents, permission, details.requestingUrl, details) ||
      (scoped && (permission === 'clipboard-sanitized-write' || permission === 'fullscreen')))
  })
  record.session.setPermissionCheckHandler((contents, permission, requestOrigin, details) => {
    return previewClipboard(contents, permission, requestOrigin, details) ||
      (audioPermission(contents, requestOrigin, details) &&
        ((permission === 'media' && details.mediaType !== 'video' && record.checkMicrophone?.(contents)) ||
          permission === 'clipboard-sanitized-write' || permission === 'fullscreen'))
  })
}

async function removeFolder (parent, name) {
  if (!tagPattern.test(name)) return
  const base = await fs.realpath(parent)
  const target = path.join(base, name)
  const real = await fs.realpath(target)
  if (real.toLowerCase() !== target.toLowerCase()) return
  if (!(await fs.lstat(real)).isDirectory()) return
  await fs.rm(real, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
}

const partitionRoot = () => path.join(app.getPath('sessionData'), 'Partitions')
const nativeRoot = () => path.join(app.getPath('userData'), 'mxchat-sessions')
const cleanedStartup = app.whenReady().then(async () => {
  for (const root of [partitionRoot(), nativeRoot()]) {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) if (entry.isDirectory()) await removeFolder(root, entry.name).catch(() => {})
  }
})

function dispose (record) {
  if (record.disposal) return record.disposal
  record.closed = true
  record.requestController.abort()
  officeWindows.closeOwner(record)
  chatNotifications.reset(record)
  for (const [id, value] of sessions) if (record === value) sessions.delete(id)
  for (const child of record.children) if (!child.isDestroyed()) child.destroy()
  if (captureSession === record) nativeCapture?.cancel()
  record.disposal = (async () => {
    const native = await record.native?.catch(() => null)
    if (native) await native.server.close()
    await removeFolder(nativeRoot(), record.tag).catch(() => {})
    if (record.session?.isPersistent()) {
      await record.session.closeAllConnections().catch(() => {})
      await record.session.clearData().catch(error => console.error('mxchat session data cleanup:', error.message))
      await Promise.allSettled([record.session.clearCache(), record.session.clearAuthCache(), record.session.clearHostResolverCache()])
    }
  })().catch(error => console.error('mxchat session cleanup:', error.message))
  cleanup.add(record.disposal)
  void record.disposal.finally(() => cleanup.delete(record.disposal))
  return record.disposal
}

function windowState (record) {
  const win = record.floating?.isDestroyed() ? null : record.floating
  return {
    mode: record.mode, detached: Boolean(win && record.customFrame), material: record.material,
    maximized: Boolean(win && win.isMaximized()), focused: Boolean(win && win.isFocused())
  }
}

function sendWindowState (record) {
  const contents = record.view.webContents
  if (contents && !contents.isDestroyed()) contents.send('mxchat:window-state', windowState(record))
}

async function updatePopOutFocus (contents, phase) {
  if (contents.isDestroyed() || contents.isLoadingMainFrame()) return
  // If Chromium restores the skip link (or starts with no DOM focus), start
  // at the chat landmark. It is not a Tab stop, so the link remains first
  // in the keyboard order. Keep a focused composer, field or dialog intact.
  const deadline = Date.now() + 150
  let timeout
  try {
    await Promise.race([
      contents.executeJavaScriptInIsolatedWorld(1001, [{
        code: `(() => {
          if (Date.now() > ${deadline}) return
          const skip = document.querySelector('main.app-shell > a.skip-link[href="#conversation"]')
          if (!skip) return
          const shell = skip.parentElement
          const active = document.activeElement
          const neutral = active === skip || active === document.body || active === shell
          if (${phase === 'snapshot'}) {
            globalThis.__minPopOutFocus = neutral ? null : active
            return
          }
          const prior = globalThis.__minPopOutFocus
          delete globalThis.__minPopOutFocus
          if (!neutral) return
          if (prior?.isConnected && shell.contains(prior)) {
            prior.focus({ preventScroll: true })
            if (document.activeElement === prior) return
          }
          if (!shell.hasAttribute('tabindex')) shell.tabIndex = -1
          if (active !== shell) shell.focus({ preventScroll: true })
        })()`
      }]),
      new Promise(resolve => { timeout = setTimeout(resolve, 150) })
    ])
  } catch {
    // Page navigation or a closed renderer should not block the popup.
  } finally {
    clearTimeout(timeout)
  }
}

function applyWindowMaterial (record) {
  const win = record.floating
  if (!win || win.isDestroyed() || (!record.customFrame && !record.localChatFrame)) return
  const chat = record.mode === 'chat'
  const eligible = chat && !win.isMaximized() && !win.isFullScreen() &&
    !nativeTheme.prefersReducedTransparency && !nativeTheme.shouldUseHighContrastColors
  let desired = 'none'
  // Leave DWM's backing surface installed on blur, as in mxchat. Reconfiguring
  // the native material and the Chromium surface at the same time can flash.
  if (eligible && supportsBackdrop) desired = 'acrylic'
  else if (eligible && win.isFocused() && process.platform === 'darwin') desired = 'vibrancy'
  const key = chat + ':' + desired
  if (record.materialKey === key) return
  record.materialKey = key
  let material = desired
  try {
    if (supportsBackdrop) win.setBackgroundMaterial(desired)
    else if (process.platform === 'darwin') win.setVibrancy(desired === 'vibrancy' ? 'under-window' : null)
  } catch { material = 'none' }
  record.material = material
  const tint = chat ? '#cec5c4' : '#f5f5f5'
  const glass = material !== 'none'
  win.setBackgroundColor(glass ? '#00000000' : tint)
  record.view.setBackgroundColor(glass || record.localChatFrame ? '#00000000' : tint)
}

function setLocalChatBackdrop (contents, glass, rim = false) {
  if (!contents.isDestroyed()) {
    const code = `(() => {
      document.documentElement?.toggleAttribute('data-min-chat-glass', ${glass})
      document.documentElement?.toggleAttribute('data-min-chat-rim', ${rim})
    })()`
    void contents.executeJavaScriptInIsolatedWorld(1001, [{ code }]).catch(() => {})
  }
}

const localChatCSS = `
  html:has(.app-shell > .rail), body:has(.app-shell > .rail), #root:has(.app-shell > .rail) {
    background: transparent !important;
  }
  .app-shell:has(> .rail) {
    background: var(--mx-window-fallback, #cec5c4) !important;
    transition: none !important;
  }
  html[data-min-chat-rim] .app-shell:has(> .rail) {
    box-sizing: border-box !important;
    padding-right: var(--mx-window-rim, 4px) !important;
    padding-bottom: var(--mx-window-rim, 4px) !important;
  }
  html[data-min-chat-glass] .app-shell:has(> .rail) { background: var(--mx-window-tint, rgba(222,213,212,.60)) !important; }
  .app-shell > .rail { background: transparent !important; }
  .app-shell > :is(.room-list, .contact-directory, .collection-workspace) {
    background-color: var(--mx-list, #edeff1);
    border-radius: 8px 0 0 8px;
  }
  .app-shell > .conversation {
    background-color: var(--mx-canvas, #f7f7f7);
    border-radius: 0 8px 8px 0;
  }
  @media (prefers-reduced-transparency: reduce), (forced-colors: active) {
    html[data-min-chat-glass] .app-shell:has(> .rail) { background: var(--mx-window-fallback, #cec5c4) !important; }
  }
`

function popOut (record, host, onClosed) {
  const { view } = record
  const contents = view.webContents
  if (record.origin && !sameOrigin(contents.getURL(), record.origin)) throw Error('请等页面加载完成')
  record.customFrame = Boolean(record.webFrameReady)
  const localChrome = supportsLocalChrome && !record.customFrame
  const chatSite = Boolean(record.origin || /^mxchat\s*$/i.test(contents.getTitle()))
  record.localChatFrame = localChrome && chatSite
  record.materialKey = null
  const login = record.customFrame && record.mode === 'login'
  const win = new BaseWindow({
    width: login ? 360 : 1200, height: login ? 500 : 780, minWidth: login ? 320 : 420, minHeight: 420,
    resizable: !login, maximizable: !login,
    show: false, title: record.customFrame ? 'Min' : contents.getTitle() || 'Min',
    autoHideMenuBar: true, frame: !record.customFrame && !localChrome, hasShadow: true,
    backgroundColor: localChrome && chatSite ? '#cec5c4' : '#f5f5f5'
  })
  const wasAttached = host.contentView.children.includes(view)
  const previousBounds = view.getBounds()
  let strip, chatCSS
  let lastGlass, lastRim
  function syncLocalChatBackdrop (force = false) {
    if (!record.localChatFrame) return
    const glass = record.material !== 'none' && win.isFocused()
    const rim = !win.isMaximized() && !win.isFullScreen()
    if (force || glass !== lastGlass || rim !== lastRim) {
      lastGlass = glass
      lastRim = rim
      strip?.setBackdrop(glass)
      setLocalChatBackdrop(contents, glass, rim)
    }
  }
  function styleChat () {
    if (!record.localChatFrame) return
    syncLocalChatBackdrop(true)
    void contents.insertCSS(localChatCSS, { cssOrigin: 'user' }).then(key => {
      if (record.floating === win) chatCSS = key
      else if (!contents.isDestroyed()) void contents.removeInsertedCSS(key).catch(() => {})
    }).catch(() => {})
  }
  function fit () {
    if (win.isDestroyed() || record.floating !== win) return
    const [width, height] = win.getContentSize()
    const header = strip && !win.isFullScreen() ? stripSizes.chat : 0
    if (width > 0 && height > header) view.setBounds({ x: 0, y: header, width, height: height - header })
    strip?.fit({ x: 0, y: 0, width, height: header }, header > 0)
  }
  function refit () {
    fit()
    // Content bounds can lag native resize/show (including macOS fullscreen transitions).
    setImmediate(fit)
  }
  function refreshAppearance () {
    if (record.floating !== win || win.isDestroyed()) return
    applyWindowMaterial(record)
    syncLocalChatBackdrop()
    sendWindowState(record)
  }
  function refreshFrame () {
    refreshAppearance()
    refit()
  }
  try {
    if (process.platform !== 'darwin') win.setMenu(null)
    if (wasAttached) host.contentView.removeChildView(view)
    win.contentView.addChildView(view)
    view.setVisible(true)
    record.floating = win
    if (localChrome) strip = createStrip(win, chatSite ? 'chat' : 'page', chatSite ? '' : contents.getTitle())
    fit()
    refreshFrame()
    styleChat()
    contents.on('dom-ready', styleChat)
  } catch (error) {
    contents.removeListener('dom-ready', styleChat)
    record.floating = null
    if (win.contentView.children.includes(view)) win.contentView.removeChildView(view)
    if (wasAttached && !host.isDestroyed()) host.contentView.addChildView(view)
    view.setBounds(previousBounds)
    win.destroy()
    throw error
  }
  for (const event of ['resize', 'restore']) win.on(event, refit)
  for (const event of ['show', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(event, refreshFrame)
  for (const event of ['focus', 'blur']) win.on(event, refreshAppearance)
  nativeTheme.on('updated', refreshAppearance)
  const updateTitle = (_event, title) => {
    if (win.isDestroyed()) return
    win.setTitle(title || 'Min')
    if (!chatSite) strip?.update('page', title)
  }
  if (!record.customFrame) contents.on('page-title-updated', updateTitle)
  const reload = () => {
    if (record.floating === win && !win.isDestroyed() && !contents.isDestroyed()) contents.reload()
  }
  const reloadShortcut = (event, input) => {
    const refresh = input.key === 'F5' || ((process.platform === 'darwin' ? input.meta : input.control) && input.key.toLowerCase() === 'r')
    if (input.type === 'keyDown' && refresh) {
      event.preventDefault()
      reload()
    }
  }
  // A dead renderer can't repaint on resize. Retry once, not on every crash.
  const recoverRenderer = (_event, details) => {
    if (details.reason !== 'clean-exit') setImmediate(reload)
  }
  contents.on('before-input-event', reloadShortcut)
  contents.once('render-process-gone', recoverRenderer)
  // Preserve the live view and its session before the native closing path destroys the host.
  win.once('close', () => win.contentView.removeChildView(view))
  win.once('closed', () => {
    nativeTheme.removeListener('updated', refreshAppearance)
    if (!contents.isDestroyed()) {
      contents.removeListener('page-title-updated', updateTitle)
      contents.removeListener('before-input-event', reloadShortcut)
      contents.removeListener('render-process-gone', recoverRenderer)
      contents.removeListener('dom-ready', styleChat)
      if (chatCSS) void contents.removeInsertedCSS(chatCSS).catch(() => {})
      if (record.localChatFrame) setLocalChatBackdrop(contents, false)
    }
    record.floating = null
    record.material = 'none'
    record.materialKey = null
    record.localChatFrame = false
    if (!contents.isDestroyed()) {
      view.setBackgroundColor('#fff')
      sendWindowState(record)
    }
    onClosed()
  })
  return win
}

async function capture (record, { mode, bytes, signal }) {
  if (captureSession) throw Error('正在截图，请先完成或取消当前截图')
  nativeCapture ??= require('./native/capture-tools.cjs').registerCaptureTools(() => captureOwner, () => false, {
    ...captureAssets(),
    recognizeFile: packagedOcr && ((filename, options, fallback) => recognizeWithFallback(
      () => packagedOcr.recognizeFile(filename, options), process.platform === 'win32' ? fallback : null, options.signal)),
    pinCreated (pin) {
      const owner = captureSession
      if (!owner || owner.closed) { pin.destroy(); return }
      owner.children.add(pin)
      pin.once('closed', () => owner.children.delete(pin))
    }
  })
  captureSession = record
  captureOwner = record.floating || record.host
  const stop = () => nativeCapture.cancel()
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    const result = mode === 'edit'
      ? await nativeCapture.edit('data:image/png;base64,' + bytes.toString('base64'), { signal })
      : await nativeCapture.start({ long: mode === 'long', hide: mode === 'hide', signal })
    return result && Buffer.from(result)
  } finally {
    signal.removeEventListener('abort', stop)
    captureSession = null
    captureOwner = null
  }
}

function modelStore () {
  return openModelStore(path.join(process.resourcesPath, 'mxchat-models'))
}

async function localRuntime (record) {
  await cleanedStartup
  if (record.closed) throw Error('此会话已结束')
  const packs = modelStore()
  const windows = process.platform === 'win32'
  const ffmpeg = require('ffmpeg-static')
  const server = await startHelper({
    origin: record.origin, root: path.join(nativeRoot(), record.tag), listenPort: 0,
    leaseMs: 180000,
    createSpeech: partial => createOfflineSpeech(packs, partial),
    createFileSpeech: ffmpeg ? directory => {
      const speech = createOfflineSpeech(packs, () => {})
      const tool = createBibleTranscription({ root: directory, ffmpeg, offlineSpeech: speech })
      return { ...tool, async close () { try { await tool.close() } finally { await speech.close() } } }
    } : undefined,
    ocr: packagedOcr ? (bytes, options) => recognizeWithFallback(
      () => packagedOcr.recognize(bytes, options), windows ? () => recognizeImage(bytes, options) : null, options.signal
    ) : windows ? recognizeImage : undefined,
    capture: windows || packagedOcr ? options => capture(record, options) : undefined
  })
  return { server, address: 'http://127.0.0.1:' + server.port }
}

const routes = [
  [/^\/v1\/status$/, ['GET']],
  [/^\/v1\/(capture(?:\?(?:long|hide)=1|\/edit)?|ocr(?:\?quality=high)?|speech\/(stream|transcribe))$/, ['POST']],
  [/^\/v1\/speech\/stream\/[\da-f-]{36}(?:\?rate=\d{4,5})?$/, ['PUT', 'POST', 'DELETE']],
  [/^\/v1\/speech\/file\/(status|progress)$/, ['GET']],
  [/^\/v1\/speech\/file\/(start|chunk|finish|cancel)$/, ['POST']],
  [/^\/v1\/cache\/[a-f0-9]{64}$/, ['GET', 'PUT']]
]

async function serviceRequest (record, route, options) {
  const method = options?.method || 'GET'
  const data = options?.body
  if (method==='POST' && ['/v1/image/copy','/v1/image/print','/v1/image/open-default'].includes(route)) {
    if(record.closed||options.headers?.['Content-Type']!=='image/png'||!ArrayBuffer.isView(data)||data.byteLength>24*1024*1024)throw Error('图片数据无效或过大')
    await previewImageAction(route.split('/').at(-1),Buffer.from(data.buffer,data.byteOffset,data.byteLength),record.floating||record.host,record.requestController.signal)
    return {status:204,headers:[],bytes:null}
  }
  if (typeof route !== 'string' || !routes.some(([pattern, methods]) => pattern.test(route) && methods.includes(method))) throw Error('本地接口无效')
  if (data != null && (typeof data !== 'string' && !ArrayBuffer.isView(data) || (typeof data === 'string' ? data.length : data.byteLength) > 24 * 1024 * 1024)) throw Error('文件超过本地接口限制')
  if (record.closed) throw Error('此会话已结束')
  record.native ??= localRuntime(record).catch(error => { record.native = null; throw error })
  const native = await record.native
  const signal = record.requestController.signal
  function request (pathname, token, options = {}) {
    const headers = new Headers({ Origin: record.origin, Authorization: 'Bearer ' + token })
    for (const name of ['Content-Type', 'X-Mxchat-Mime', 'X-Mxchat-Audio-Job']) {
      const value = options.headers?.[name]
      if (typeof value === 'string' && value.length < 256) headers.set(name, value)
    }
    return fetch(native.address + pathname, { method: options.method, body: options.body, headers, signal, redirect: 'error' })
  }
  async function pair () {
    const reply = await request('/v1/session', native.server.pairingCode, { method: 'POST' })
    if (!reply.ok) throw Error('无法启动此会话的本机功能')
    return (await reply.json()).token
  }
  let key = await (native.key ??= pair().catch(error => { native.key = null; throw error }))
  let response = await request(route, key, { ...options, method })
  if (response.status === 401) {
    await response.body?.cancel()
    if (key === await native.key) native.key = null
    key = await (native.key ??= pair().catch(error => { native.key = null; throw error }))
    response = await request(route, key, { ...options, method })
  }
  return {
    status: response.status,
    headers: ['Content-Type', 'X-Mxchat-Mime'].flatMap(name => response.headers.has(name) ? [[name, response.headers.get(name)]] : []),
    bytes: response.body ? new Uint8Array(await response.arrayBuffer()) : null
  }
}

function getTrustedSession (event) {
  const record = sessions.get(event.sender.id)
  if (!record || record.closed || !record.isOriginAllowed() || event.senderFrame !== event.sender.mainFrame ||
    !sameOrigin(event.senderFrame?.url, record.origin)) throw Error('当前标签页没有本机功能权限')
  if (!['win32', 'darwin'].includes(process.platform)) throw Error('当前系统未接入本机功能')
  return record
}

const officeWindows = registerOfficeWindows(getTrustedSession, {
  drafts: new OfficeDraftStore({ root: path.join(app.getPath('userData'), 'mxchat-office-documents'), safeStorage })
})
app.once('will-quit', () => officeWindows.close())

const chatNotifications = createChatNotifications(Notification, record => record.chatWindow?.())
for (const action of ['configure', 'update', 'show', 'reset', 'status']) {
  ipcMain.handle('mxchat:notifications-' + action, (event, value) => chatNotifications[action](getTrustedSession(event), value))
}

ipcMain.handle('mxchat:native', (event, route, options) => serviceRequest(getTrustedSession(event), route, options))
ipcMain.handle('mxchat:window-state', event => {
  const record = getTrustedSession(event)
  record.webFrameReady = true
  return windowState(record)
})
ipcMain.handle('mxchat:window-mode', (event, mode) => {
  const record = getTrustedSession(event)
  if (!['login', 'chat'].includes(mode)) throw Error('无效的窗口状态')
  const changed = mode !== record.mode
  record.mode = mode
  const win = record.floating
  if (changed && win && record.customFrame) {
    const chat = mode === 'chat'
    if (win.isMaximized()) win.unmaximize()
    win.setResizable(true)
    win.setMinimumSize(chat ? 420 : 320, 420)
    win.setSize(chat ? 1200 : 360, chat ? 780 : 500)
    win.setResizable(chat)
    win.setMaximizable(chat)
    win.center()
  }
  applyWindowMaterial(record)
  sendWindowState(record)
})
ipcMain.handle('mxchat:window-control', (event, action) => {
  const record = getTrustedSession(event)
  const win = record.floating
  if (!win || win.isDestroyed() || !record.customFrame) throw Error('当前页面没有弹出为独立窗口')
  if (action === 'minimize') win.minimize()
  else if (action === 'toggle-maximize') win.isMaximized() ? win.unmaximize() : win.maximize()
  else if (action === 'close') setImmediate(() => { if (!win.isDestroyed()) win.close() })
  else throw Error('未知的窗口操作')
  return windowState(record)
})
const activeBookmarkImports = new WeakSet()
ipcMain.handle('mxchat:import-desktop-bookmarks', async (event, account) => {
  const record = getTrustedSession(event)
  const identity = navigationAccount(account)
  const owner = record.floating || record.host
  if (process.platform !== 'win32' || !identity || !owner || owner.isDestroyed() || !owner.isFocused() ||
    activeBookmarkImports.has(record)) throw Error('请在当前聊天窗口操作')
  const frame = event.senderFrame
  activeBookmarkImports.add(record)
  try {
    const { response } = await dialog.showMessageBox(owner, {
      type: 'question', title: '导入桌面版导航收藏',
      message: '读取并合并同一账号在本机 mxchat 桌面版保留的导航收藏？',
      detail: identity.accountName + ' · ' + identity.homeserver + '\n目标站点：' + record.origin +
        '\n仅导入网址和名称；不读取登录凭据，不覆盖相同网址，也不修改桌面版数据。',
      buttons: ['取消', '导入'], defaultId: 0, cancelId: 0, noLink: true
    })
    if (response !== 1) return { cancelled: true }
    if (getTrustedSession(event) !== record || event.senderFrame !== frame) throw Error('聊天会话已变化')
    const items = await readDesktopBookmarks(path.join(app.getPath('appData'), 'mxchat', 'navigation-cache'), identity)
    if (getTrustedSession(event) !== record || event.senderFrame !== frame) throw Error('聊天会话已变化')
    return { items }
  } finally { activeBookmarkImports.delete(record) }
})

ipcMain.handle('mxchat:models', event => {
  const record = getTrustedSession(event)
  return record.checkModels(record.floating || record.host)
})
ipcMain.handle('mxchat:popup-control', (event, id, action) => {
  const record = getTrustedSession(event)
  const child = record.popups.get(id)
  const allowed = typeof id === 'string' && (id.startsWith('mxchat-media-') ||
    (action === 'minimize' && /^mxchat-client-(records|forward|collection)-[0-9a-f-]{36}$/.test(id)) ||
    (action === 'focus-chat' && /^mxchat-client-records-[0-9a-f-]{36}$/.test(id)))
  if (!child || child.isDestroyed() || !allowed) throw Error('预览窗口已经关闭')
  if (action === 'focus-chat') {
    const owner = record.floating && !record.floating.isDestroyed() ? record.floating : record.host
    if (!owner || owner.isDestroyed()) return false
    if (owner.isMinimized()) owner.restore()
    owner.show()
    owner.moveTop()
    owner.focus()
    record.view.webContents.focus()
    return true
  }
  if (action === 'minimize') child.minimize()
  else if (action === 'pin') child.setAlwaysOnTop(!child.isAlwaysOnTop())
  else if (action === 'maximize') {
    if (child.isFullScreen()) child.setFullScreen(false)
    else if (child.isMaximized()) child.unmaximize()
    else child.maximize()
  } else if (action !== 'state') throw Error('未知的预览窗口操作')
  return { pinned:child.isAlwaysOnTop(), maximized:child.isMaximized() }
})

let quitting = false
app.on('before-quit', event => {
  if (quitting || (!sessions.size && !cleanup.size)) return
  event.preventDefault()
  quitting = true
  const active = Array.from(sessions.values())
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    clearTimeout(deadline)
    app.quit()
  }
  // Don't leave a headless process holding the launch lock if Chromium or a
  // local tool worker hangs while its private session is being cleaned up.
  const deadline = setTimeout(finish, 5000)
  for (const record of active) {
    const contents = record.view?.webContents
    if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
  }
  void Promise.allSettled([...active.map(record => dispose(record)), ...cleanup]).finally(finish)
})

module.exports = { prepare, sameOrigin, localToolsOrigin, add, popOut, updatePopOutFocus, sendWindowState, modelStore, warmOcr }
