const { app, ipcMain, BaseWindow } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { release } = require('node:os')
const { startHelper, validOrigin } = require('./server.cjs')
const { createOfflineSpeech } = require('./offline-speech.cjs')
const { createBibleTranscription } = require('./bible-transcription.cjs')
const { modelStore: openModelStore, recognizeImage } = require('./windows.cjs')
const { captureAssets } = require('./capture-assets.cjs')
const { bundledOcr } = require('./paddle-ocr.cjs')

const sessions = new Map()
const openings = new Map()
const cleanup = new Set()
const prefix = 'mxchat-private-'
const tagPattern = /^mxchat-private-[0-9a-f-]{36}$/
const supportsBackdrop = process.platform === 'win32' && Number(release().split('.')[2]) >= 22621
const popupSizes = { media: [960, 720, 360, 360], ai: [430, 580, 360, 420], settings: [800, 660, 560, 420], dialog: [820, 690, 480, 420] }
const popupName = /^mxchat-(media|ai|settings|dialog)-[0-9a-f-]{36}$/
let nativeCapture, captureOwner, captureSession
const packagedOcr = bundledOcr(process.resourcesPath)

async function recognizeWithFallback (run, fallback, signal) {
  try {
    const result = await run()
    if (result.text || !fallback) return result
  } catch (error) {
    if (signal?.aborted) throw error
    if (!fallback) throw Error('本机图文识别未完成，请用清晰原图重试')
  }
  return fallback()
}

function parseAddress (value) {
  const input = String(value || '').trim()
  if (!input || /\s/.test(input)) throw Error('请输入 mxchat 网站地址')
  const url = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input)
  if (url.username || url.password) throw Error('网址不能包含用户名和密码')
  return { url: url.href, origin: validOrigin(url.origin) }
}

function prepare (origin) {
  return { origin: validOrigin(origin), tag: prefix + randomUUID(), children: new Set(), popups: new Map(), mode: 'login', material: 'none', closed: false, requestController: new AbortController() }
}

function sameOrigin (value, origin) {
  try { return new URL(value).origin === origin } catch { return false }
}

function appliedPreferences (record) {
  return {
    partition: 'persist:' + record.tag,
    additionalArguments: ['--mxchat-trusted-origin=' + record.origin],
    javascript: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    sandbox: true,
    contextIsolation: true
  }
}

function add (record, view, host, checkModels) {
  record.view = view
  record.session = view.webContents.session
  record.host = host
  record.checkModels = checkModels
  sessions.set(view.webContents.id, record)
  view.webContents.once('destroyed', () => void dispose(record))

  function audioPermission (contents, requestOrigin, details) {
    return contents === record.view.webContents && details.isMainFrame &&
      sameOrigin(requestOrigin, record.origin) && sameOrigin(contents.getURL(), record.origin)
  }
  record.session.setPermissionRequestHandler((contents, permission, answer, details) => {
    const scoped = audioPermission(contents, details.requestingUrl, details)
    answer(scoped && ((permission === 'media' && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio') ||
      permission === 'clipboard-sanitized-write' || permission === 'fullscreen'))
  })
  record.session.setPermissionCheckHandler((contents, permission, requestOrigin, details) => {
    return audioPermission(contents, requestOrigin, details) &&
      ((permission === 'media' && details.mediaType !== 'video') || permission === 'clipboard-sanitized-write' || permission === 'fullscreen')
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
  for (const [id, value] of sessions) if (record === value) sessions.delete(id)
  for (const child of record.children) if (!child.isDestroyed()) child.destroy()
  if (captureSession === record) nativeCapture?.cancel()
  record.disposal = (async () => {
    const native = await record.native?.catch(() => null)
    if (native) await native.server.close()
    await removeFolder(nativeRoot(), record.tag).catch(() => {})
    if (record.session) {
      await record.session.closeAllConnections().catch(() => {})
      await record.session.clearData().catch(error => console.error('mxchat session data cleanup:', error.message))
      await Promise.allSettled([record.session.clearCache(), record.session.clearAuthCache(), record.session.clearHostResolverCache()])
    }
  })().catch(error => console.error('mxchat session cleanup:', error.message))
  cleanup.add(record.disposal)
  void record.disposal.finally(() => cleanup.delete(record.disposal))
  return record.disposal
}

function openPopup (record, details, openLink) {
  const kind = details.url === 'about:blank' && popupName.exec(details.frameName)?.[1]
  if (details.url !== 'about:blank' && (!details.features || !sameOrigin(details.url, record.origin))) {
    openLink(details.url)
    return { action: 'deny' }
  }
  const [width, height, minWidth, minHeight] = popupSizes[kind] || []
  return {
    action: 'allow',
    overrideBrowserWindowOptions: {
      autoHideMenuBar: true,
      ...(kind && {frame:false, hasShadow:true, width, height, minWidth, minHeight, backgroundColor:'#f7f7f7'}),
      webPreferences: {
        session: record.session, nodeIntegration: false, nodeIntegrationInSubFrames: false,
        contextIsolation: true, sandbox: true, webSecurity: true, preload: undefined, additionalArguments: []
      }
    }
  }
}

function trackPopup (record, child, details, openLink) {
  record.children.add(child)
  if (details.url === 'about:blank' && popupName.test(details.frameName)) record.popups.set(details.frameName, child)
  child.setMenu(null)
  child.once('closed', () => {
    record.children.delete(child)
    if (record.popups.get(details.frameName) === child) record.popups.delete(details.frameName)
  })
  function restrict (event) {
    if (event.url === 'about:blank' || sameOrigin(event.url, record.origin)) return
    event.preventDefault()
    openLink(event.url)
  }
  child.webContents.on('will-navigate', restrict)
  child.webContents.on('will-redirect', restrict)
  child.webContents.setWindowOpenHandler(details => { openLink(details.url); return { action: 'deny' } })
}

function windowState (record) {
  const win = record.floating
  return {
    mode: record.mode, detached: Boolean(win && record.customFrame), material: record.material,
    maximized: Boolean(win && win.isMaximized()), focused: Boolean(win && win.isFocused())
  }
}

function sendWindowState (record) {
  if (!record.view.webContents.isDestroyed()) record.view.webContents.send('mxchat:window-state', windowState(record))
}

function applyWindowMaterial (record) {
  const win = record.floating
  if (!win || win.isDestroyed() || !record.customFrame) return
  record.material = 'none'
  if (supportsBackdrop) {
    try {
      record.material = record.mode === 'chat' ? 'acrylic' : 'none'
      win.setBackgroundMaterial(record.material)
    } catch { record.material = 'none' }
  }
  const tint = record.mode === 'chat' ? '#cec5c4' : '#f5f5f5'
  win.setBackgroundColor(record.material === 'acrylic' ? '#00000000' : tint)
  record.view.setBackgroundColor('#00000000')
}

function popOut (record, host, destroy) {
  if (record.floating && !record.floating.isDestroyed()) {
    record.floating.focus()
    return
  }
  if (!sameOrigin(record.view.webContents.getURL(), record.origin)) throw Error('请等 mxchat 页面加载完成')
  record.customFrame = Boolean(record.webFrameReady)
  const login = record.customFrame && record.mode === 'login'
  const win = new BaseWindow({
    width: login ? 360 : 1200, height: login ? 500 : 780, minWidth: login ? 320 : 420, minHeight: 420,
    resizable: !login, maximizable: !login,
    show: false, title: 'mxchat', autoHideMenuBar: true, frame: !record.customFrame, hasShadow: true
  })
  record.floating = win
  win.setMenu(null)
  host.contentView.removeChildView(record.view)
  win.contentView.addChildView(record.view)
  function fit () {
    const [width, height] = win.getContentSize()
    record.view.setBounds({ x: 0, y: 0, width, height })
  }
  win.on('resize', fit)
  for (const event of ['focus', 'blur', 'maximize', 'unmaximize']) win.on(event, () => sendWindowState(record))
  win.once('closed', () => { record.floating = null; setImmediate(destroy) })
  fit()
  applyWindowMaterial(record)
  sendWindowState(record)
  win.show()
  record.view.webContents.focus()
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
      : await nativeCapture.start({ long: mode === 'long', signal })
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
  if (record.closed) throw Error('mxchat 会话已结束')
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
  [/^\/v1\/(capture(?:\?long=1|\/edit)?|ocr|speech\/(stream|transcribe))$/, ['POST']],
  [/^\/v1\/speech\/stream\/[\da-f-]{36}(?:\?rate=\d{4,5})?$/, ['PUT', 'POST', 'DELETE']],
  [/^\/v1\/speech\/file\/(status|progress)$/, ['GET']],
  [/^\/v1\/speech\/file\/(start|chunk|finish|cancel)$/, ['POST']],
  [/^\/v1\/cache\/[a-f0-9]{64}$/, ['GET', 'PUT']]
]

async function serviceRequest (record, route, options) {
  const method = options?.method || 'GET'
  const data = options?.body
  if (typeof route !== 'string' || !routes.some(([pattern, methods]) => pattern.test(route) && methods.includes(method))) throw Error('本地接口无效')
  if (data != null && (typeof data !== 'string' && !ArrayBuffer.isView(data) || (typeof data === 'string' ? data.length : data.byteLength) > 24 * 1024 * 1024)) throw Error('文件超过本地接口限制')
  if (record.closed) throw Error('mxchat 会话已结束')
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
    if (!reply.ok) throw Error('无法启动 mxchat 会话的本机功能')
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
  if (!record || record.closed || event.senderFrame !== event.sender.mainFrame ||
    !sameOrigin(event.senderFrame?.url, record.origin)) throw Error('当前标签页没有 mxchat 本机权限')
  if (!['win32', 'darwin'].includes(process.platform)) throw Error('当前系统未接入 mxchat 本机功能')
  return record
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
ipcMain.handle('mxchat:models', event => {
  const record = getTrustedSession(event)
  return record.checkModels(record.floating || record.host)
})
ipcMain.handle('mxchat:popup-control', (event, id, action) => {
  const record = getTrustedSession(event)
  const child = record.popups.get(id)
  if (!child || child.isDestroyed() || !id.startsWith('mxchat-media-')) throw Error('预览窗口已经关闭')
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
  for (const record of active) if (!record.view.webContents.isDestroyed()) record.view.webContents.destroy()
  void Promise.allSettled([...active.map(record => dispose(record)), ...cleanup]).finally(() => app.quit())
})

module.exports = { prepare, parseAddress, sameOrigin, appliedPreferences, add, dispose, openPopup, trackPopup, popOut, openings, modelStore, ready: cleanedStartup }
