const { BaseWindow, WebContentsView, dialog, nativeTheme, screen } = require('electron')
const { release } = require('node:os')
const path = require('node:path')
const { createStrip, supported, sizes } = require('./window-chrome.cjs')

const popupSizes = {
  records: [560, 720, 360, 420],
  forward: [740, 580, 560, 420],
  collection: [740, 580, 560, 420],
  media: [960, 720, 360, 360],
  ai: [430, 580, 360, 420],
  tool: [1060, 730, 440, 380],
  settings: [800, 660, 560, 420],
  dialog: [820, 690, 480, 420],
  office: [1100, 800, 640, 480]
}
const popupName = /^mxchat-(media|ai|tool|settings|dialog|preview|office|file|utility|aux)-[0-9a-f-]{36}$/
const previewPath = /\.(?:avif|bmp|gif|heic|ico|jpe?g|png|svg|tiff?|webp|m4a|mp3|ogg|opus|wav|flac|m4v|mov|mp4|webm|pdf|docx?|xlsx?|pptx?|od[tsp]|txt|csv|md)(?:\/)?$/i
const viewerPath = /\/(?:viewer|preview|office|office-preview|file-preview|media-preview|utility)(?:\.html|\/|$)/i
const officeViewer = url => (url.hostname === 'view.officeapps.live.com' && url.pathname === '/op/view.aspx') ||
  (url.hostname === 'docs.google.com' && ['/gview', '/viewer'].includes(url.pathname))
const inlineData = /^data:(?:image\/(?!svg\+xml)[\w.+-]+|audio\/[\w.+-]+|video\/[\w.+-]+|application\/pdf|text\/plain)[;,]/i
const previewContents = new WeakSet()
const previewOrigins = new WeakMap()
const desktopFrameName = /^mxchat-framed-(office|tool)-[0-9a-f-]{36}$/
const clientFrameName = /^mxchat-client-(records|forward|collection|ai)-[0-9a-f-]{36}$/
const previewHosts = new WeakSet()
const pinnedWidth = 54
const controlsWidth = 132
const supportsAcrylic = process.platform === 'win32' && Number(release().split('.')[2]) >= 22621
const standaloneTools = { '圣经': '圣经 · 离线阅读', '圣经 · 离线阅读': '圣经 · 离线阅读', '导航栏': '导航栏' }
const standaloneTitle = title => Object.hasOwn(standaloneTools, title.trim()) ? standaloneTools[title.trim()] : title

// Runs in the preview's isolated world. Do not move focus again once the
// user interacts or suppress the focus indicator on a real control.
function setupMediaSurface () {
  let initial = true
  const stop = () => {
    initial = false
    document.removeEventListener('pointerdown', stop, true)
    document.removeEventListener('keydown', stop, true)
  }
  document.addEventListener('pointerdown', stop, true)
  document.addEventListener('keydown', stop, true)
  globalThis.__minMediaSurface = {
    focusInitial () {
      if (!initial) return
      stop()
      const header = document.querySelector('.media-viewer > [data-min-inline-viewer]')
      const surface = header?.parentElement
      if (!surface || (!header.contains(document.activeElement) &&
        ![document.body, document.documentElement, surface].includes(document.activeElement))) return
      if (!surface.hasAttribute('tabindex')) surface.tabIndex = -1
      surface.setAttribute('data-min-media-surface', '')
      surface.focus({ preventScroll: true })
    }
  }

  let current
  let styleKey
  function syncOcrFit () {
    const pane = document.querySelector('.media-viewer:not([data-mxchat-stage-fit]):has(> [data-min-inline-viewer]) > .viewer-body')
    const image = pane?.querySelector(':scope > .viewer-stage:not(.is-video) img.viewer-main-image')
    const next = pane?.querySelector(':scope > .viewer-ocr:not([hidden])') ? image : null
    if (next !== current) {
      current?.removeAttribute('data-min-ocr-fit')
      current = next
      if (!next) return
      styleKey = geometry(next)
      // Legacy viewers can keep their prior pan/zoom when opening OCR.
      // Temporarily override the view transform, never the source image.
      const transform = getComputedStyle(next).transform
      const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform)
      const angle = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI
      next.setAttribute('data-min-ocr-fit', `${angle}deg`)
    } else if (current && geometry(current) !== styleKey) {
      // A subsequent zoom, pan, rotation or 1:1 action belongs to the page.
      current.removeAttribute('data-min-ocr-fit')
    }
  }
  function geometry (image) {
    const style = image.style
    return [style.transform, style.width, style.height, style.maxWidth, style.maxHeight].join(';')
  }
  const observer = new MutationObserver(syncOcrFit)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'hidden'] })
  syncOcrFit()
}

// Apply an adapter only to the matching mxchat viewer; don't replace its media
// renderer, controls, authenticated attachment URLs, or document lifecycle.
const inspectViewer = `(() => {
  const header = document.querySelector('.office-document-viewer .office-preview-toolbar, .media-viewer .viewer-header, .viewer-header:has(.viewer-window-controls)')
  const rect = header?.getBoundingClientRect()
  if (!rect || rect.top < -1 || rect.top > 8 || rect.height < 28 || rect.height > 76 || rect.width < innerWidth * .8) {
    document.querySelector('[data-min-inline-viewer]')?.removeAttribute('data-min-inline-viewer')
    const utility = document.querySelector('.aux-titlebar, .tool-titlebar, header.dialog-header, .window-titlebar, .market-header')
    const bounds = utility?.getBoundingClientRect()
    const close = utility && [...utility.querySelectorAll('button')].find(button =>
      /关闭|^close$/i.test(button.getAttribute('aria-label') || button.title))
    const knownBar = utility?.matches('.aux-titlebar, .tool-titlebar, .window-titlebar, .market-header')
    const heading = utility?.querySelector('h1,h2,.tool-title,.window-title,.titlebar-title,.title')?.textContent.trim() ||
      utility?.getAttribute('aria-label') || document.title.trim()
    const topBar = bounds && bounds.top >= -1 && bounds.top <= 8 && bounds.width >= innerWidth * .8
    const standaloneTools = ${JSON.stringify(standaloneTools)}
    const toolPopup = document.querySelector('.browser-tool-popup')
    if (toolPopup && !utility) {
      const name = (toolPopup.querySelector('iframe[title]')?.title || toolPopup.getAttribute('aria-label') || document.title).trim()
      return { height: 0, toolTitle: Object.hasOwn(standaloneTools, name) ? standaloneTools[name] : name }
    }
    if (utility && Object.hasOwn(standaloneTools, heading) &&
      (knownBar || close || utility.closest('.browser-tool-dialog')) &&
      (topBar || utility.closest('.browser-tool-dialog, .browser-tool-popup') || utility.hasAttribute('data-min-tool-wrapper'))) {
      utility.setAttribute('data-min-tool-wrapper', '')
      return { height: 0, toolTitle: standaloneTools[heading] }
    }
    if (!bounds || bounds.top < -1 || bounds.top > 8 || bounds.height < 28 || bounds.height > 96 ||
      bounds.width < innerWidth * .8 || (!knownBar && !close)) return { height: 0 }
    utility.setAttribute('data-min-inline-utility', '')
    // Keep the page's action rather than replacing its close handler. Some
    // tools use this button for save/discard or returning to the host.
    close?.setAttribute('data-min-utility-close', '')
    return { height: Math.round(bounds.bottom), utility: true, pageClose: Boolean(close) }
  }
  header.setAttribute('data-min-inline-viewer', '')
  document.querySelector('[data-min-inline-utility]')?.removeAttribute('data-min-inline-utility')
  const office = /^(docx?|xlsx?|pptx?|od[tsp])$/i.test(document.title.trim().split('.').pop()) ||
    !!header.closest('.office-preview, .office-viewer, .office-document-viewer')
  const video = !office && Boolean(header.closest('.media-viewer-video'))
  header.toggleAttribute('data-min-office-drag', office)
  header.toggleAttribute('data-min-video-drag', video)
  if (header.matches('.office-preview-toolbar')) {
    const close = [...header.querySelectorAll('button')].find(button => /^关闭(?:预览|窗口)?$/.test((button.getAttribute('aria-label') || button.title || button.textContent).trim()))
    close?.setAttribute('data-min-office-close', '')
  }
  let drag = null
  if (office || video) {
    const occupied = [...header.querySelectorAll('button, a, input, select, textarea, [role="button"], [contenteditable="true"]')]
      .map(node => node.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0)
      .sort((a, b) => a.left - b.left)
    const right = Math.floor(rect.right - ${controlsWidth} - 6)
    const left = Math.ceil(rect.left + ${pinnedWidth} + 6)
    const bottom = Math.floor(rect.bottom)
    let edge = left
    const consider = until => {
      const width = Math.floor(Math.min(until, right) - edge)
      if (width >= 36 && (!drag || width > drag.width)) drag = { x: edge, y: 0, width, height: bottom }
    }
    for (const box of occupied) {
      if (box.top >= bottom || box.bottom <= 0) continue
      consider(box.left - 4)
      edge = Math.max(edge, Math.ceil(box.right + 4))
    }
    consider(right)
    // A narrow portrait preview can use every horizontal slot for controls.
    // Its original toolbar still has a clear rail above the buttons. Keep
    // the transparent native view inside that rail and out of resize borders.
    if (video && !drag) {
      const y = 5
      const end = Math.floor(Math.min(bottom, ...occupied.filter(box => box.right > left && box.left < right && box.bottom > y)
        .map(box => box.top)))
      if (right - left >= 36 && end - y >= 4) drag = { x: left, y, width: right - left, height: end - y }
    }
  }
  const media = !office && Boolean(header.closest('.media-viewer:not(.text-document-viewer)'))
  if (media && !globalThis.__minMediaSurface) (${setupMediaSurface.toString()})()
  let imageWidth = 0
  if (media && !video) {
    const tools = header.querySelector('.viewer-toolbar-group')
    const trailing = [...header.children].filter(node =>
      !node.matches('.viewer-toolbar-group, .viewer-drag-space, .viewer-window-controls, small') && node.getBoundingClientRect().width > 0)
    const gap = Number.parseFloat(getComputedStyle(header).columnGap) || 0
    imageWidth = Math.ceil(${pinnedWidth} + ${controlsWidth} + (tools?.scrollWidth || 0) +
      trailing.reduce((sum, node) => sum + node.getBoundingClientRect().width, 0) + gap * (trailing.length + 1) + 24)
  }
  return { height: Math.round(header.getBoundingClientRect().bottom), drag, media, video, imageWidth,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches }
})()`
const viewerStyle = `
  [data-min-inline-viewer] {
    padding-inline: ${pinnedWidth}px ${controlsWidth}px !important;
    -webkit-app-region: no-drag !important;
  }
  [data-min-inline-viewer] > :is(.viewer-drag-space, span[title]) { -webkit-app-region: drag !important; }
  [data-min-inline-viewer][data-min-office-drag] { app-region: drag !important; -webkit-app-region: drag !important; }
  /* On Windows the WebContentsView caption region can also hit-test the
     controls layered above it. Only the spacer and measured native drag
     strip may drag a video preview; the video header itself must not. */
  [data-min-inline-viewer][data-min-video-drag] { app-region: no-drag !important; -webkit-app-region: no-drag !important; }
  [data-min-inline-viewer] :is(button, input, select, textarea, a, [role="button"], [contenteditable="true"], .viewer-more-menu) {
    app-region: no-drag !important; -webkit-app-region: no-drag !important;
  }
  /* Match desktop: blank header space moves the window; scrollable or
     clickable controls do not. Keep a shallow rail in compact video headers. */
  [data-min-video-drag] .viewer-toolbar-group { app-region: no-drag !important; -webkit-app-region: no-drag !important; }
  [data-min-video-drag] :is(.viewer-toolbar-group, .viewer-more-wrap, .viewer-original) {
    max-height: calc(100% - 22px) !important;
  }
  [data-min-video-drag] :is(.viewer-toolbar-group, .viewer-more-wrap) > button {
    max-height: 26px !important;
  }
  [data-min-media-surface]:focus { outline: none !important; }
  .media-viewer:has(> [data-min-inline-viewer]) > .viewer-body:has(> .viewer-ocr:not([hidden])) {
    display: flex !important; flex: 1 1 auto !important; min-width: 0 !important; min-height: 0 !important;
  }
  .media-viewer:has(> [data-min-inline-viewer]) > .viewer-body:has(> .viewer-ocr:not([hidden])) > .viewer-stage:not(.is-video) {
    display: flex !important; align-items: center !important; justify-content: center !important;
    flex: 1 1 0 !important; min-width: 0 !important; min-height: 0 !important; container-type: size !important;
  }
  .media-viewer:has(> [data-min-inline-viewer]) > .viewer-body > .viewer-ocr {
    box-sizing: border-box !important; flex: 0 0 auto !important; min-width: 0 !important; max-width: 45% !important;
  }
  .viewer-main-image[data-min-ocr-fit] {
    flex: none !important; width: auto !important; height: auto !important;
    max-width: 100cqw !important; max-height: 100cqh !important; object-fit: contain !important;
    transform: rotate(attr(data-min-ocr-fit type(<angle>), 0deg)) !important;
  }
  .viewer-main-image.is-quarter-turn[data-min-ocr-fit] {
    max-width: 100cqh !important; max-height: 100cqw !important;
  }
  .office-preview-toolbar[data-min-inline-viewer] {
    box-sizing: border-box; height: 48px !important; min-height: 48px !important;
    background: var(--mx-viewer-toolbar, #e7e7e9) !important;
    padding-block: 4px !important; border-bottom: none !important;
  }
  .office-preview-toolbar[data-min-inline-viewer] > div { display: flex; align-items: center; flex: 1; justify-content: space-between; }
  [data-min-inline-viewer] :is(.viewer-window-controls, .viewer-close, [data-min-office-close], button[aria-label="置顶预览窗口"]) {
    display: none !important;
  }
  [data-min-inline-utility] {
    position: relative !important;
    padding-inline-end: 132px !important;
    app-region: drag !important; -webkit-app-region: drag !important;
  }
  [data-min-tool-wrapper] { display: none !important; }
  [data-min-inline-utility] :is(button, input, select, a) {
    app-region: no-drag !important; -webkit-app-region: no-drag !important;
  }
  [data-min-inline-utility] [data-min-utility-close] {
    position: absolute !important;
    inset-inline-end: 5px !important;
    inset-block-start: 50% !important;
    transform: translateY(-50%) !important;
    width: 36px !important; height: 36px !important;
  }
`

function allowedURL (url, origin, currentOrigin = origin) {
  if (url === 'about:blank' || inlineData.test(url)) return true
  const target = URL.parse(url)
  if (!target || target.username || target.password) return false
  if (target.protocol === 'blob:') return target.origin !== 'null' && [origin, currentOrigin].includes(target.origin)
  return target.protocol === 'http:' || target.protocol === 'https:'
}

function isChatWebLink (details) {
  const url = URL.parse(details.url)
  return Boolean(url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
    /^mxchat-link-[0-9a-f-]{36}$/.test(details.frameName))
}

function isPreviewRequest (details) {
  if (isChatWebLink(details)) return false
  const url = URL.parse(details.url)
  // A plain external link opened in a new tab is not an attachment popup.
  if (url && ['http:', 'https:'].includes(url.protocol) && !viewerPath.test(url.pathname) && !previewPath.test(url.pathname) && !officeViewer(url) &&
      (!details.frameName || details.frameName === '_blank') &&
      !details.features?.split(',').some(feature => feature.trim() && !/^(?:noopener|noreferrer)(?:=(?:yes|1))?$/i.test(feature.trim()))) return false
  return details.url === 'about:blank' || popupName.test(details.frameName) ||
    desktopFrameName.test(details.frameName) || clientFrameName.test(details.frameName) ||
    details.disposition === 'new-window' || Boolean(details.features) ||
    Boolean(url && (
      url.protocol === 'blob:' || inlineData.test(details.url) ||
      previewPath.test(url.pathname) || viewerPath.test(url.pathname) || officeViewer(url)
    ))
}

function openPreview (owner, details, origin, openLink) {
  if (!allowedURL(details.url, origin)) return { action: 'deny' }
  const url = URL.parse(details.url)
  const desktopKind = desktopFrameName.exec(details.frameName)?.[1]
  const clientKind = supported && details.url === 'about:blank' && clientFrameName.exec(details.frameName)?.[1]
  const kind = desktopKind || clientKind || popupName.exec(details.frameName)?.[1] ||
    (url && (officeViewer(url) || /(?:office|\.(docx?|xlsx?|pptx?|od[tsp])$)/i.test(url.pathname)) ? 'office' : 'media')
  const [width, height, minWidth, minHeight] = popupSizes[kind] || popupSizes.media
  const frameless = !desktopKind && !clientKind && supported && (
    details.url === 'about:blank' || popupName.test(details.frameName) ||
    (url && (previewPath.test(url.pathname) || viewerPath.test(url.pathname) || officeViewer(url) || url.protocol === 'blob:' || inlineData.test(details.url)))
  )
  return {
    action: 'allow',
    overrideBrowserWindowOptions: {
      autoHideMenuBar: true,
      frame: !frameless && !clientKind,
      show: !frameless,
      ...(clientKind && clientKind !== 'ai' && { resizable: false }),
      ...(kind === 'tool' && { icon: path.join(__dirname, '../icons/icon256.png') }),
      hasShadow: true,
      width,
      height,
      minWidth,
      minHeight,
      backgroundColor: '#f7f7f7',
      webPreferences: {
        session: owner.session,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        plugins: true,
        preload: undefined,
        additionalArguments: []
      }
    },
    ...(frameless && {
      createWindow: options => createPreviewHost(owner, details, origin, openLink, options, kind)
    })
  }
}

function createPreviewHost (owner, details, origin, openLink, options, kind) {
  const { webContents, webPreferences, ...windowOptions } = options
  const content = new WebContentsView({ webContents, webPreferences })
  const contents = content.webContents
  if (process.platform === 'darwin') {
    const parent = BaseWindow.getFocusedWindow()
    const area = (parent ? screen.getDisplayMatching(parent.getBounds()) : screen.getPrimaryDisplay()).workArea
    // Keep normal previews smaller than AppKit's zoom frame. Otherwise a
    // popup that starts at the work-area size can shrink on its first zoom.
    const width = Math.min(windowOptions.width, Math.floor(area.width * 0.94))
    const height = Math.min(windowOptions.height, Math.floor(area.height * 0.94))
    if (width < windowOptions.width || height < windowOptions.height) {
      Object.assign(windowOptions, {
        width, height,
        minWidth: Math.min(windowOptions.minWidth || 0, width),
        minHeight: Math.min(windowOptions.minHeight || 0, height),
        x: area.x + Math.round((area.width - width) / 2),
        y: area.y + Math.round((area.height - height) / 2)
      })
    }
  }
  const win = new BaseWindow({ ...windowOptions, frame: false, show: false, hasShadow: true })
  win.contentView.addChildView(content)
  trackPreview(owner, win, details, origin, openLink, contents)
  const strip = createStrip(win, 'preview', kind === 'office' ? 'Office 预览' : '预览')
  const pin = createStrip(win, 'pin')
  let inlineHeight = 0
  let utility = false
  let pageClose = false
  let titleColor
  let toolTitle
  let dragStrip, headerDrag
  let dragStripReady = false
  let timer, reflow, key
  let checking = false
  let documentId = 0
  let revealed = false
  let chromeReady = false
  let fitted = false
  let mediaKind
  let animateFit = false
  let boundsTween
  let mediaReady = false
  let imageOcrWarmed = false
  let confirmingClose = false
  function stopBoundsTween () {
    clearInterval(boundsTween)
    boundsTween = undefined
  }
  function resizeMedia (next, finished) {
    const from = win.getBounds()
    const animate = animateFit && !win.isMinimized() && !win.isMaximized() && !win.isFullScreen() &&
      (Math.abs(from.width - next.width) > 15 || Math.abs(from.height - next.height) > 15)
    animateFit = false
    stopBoundsTween()
    if (!animate) {
      win.setBounds(next)
      finished?.()
      return
    }
    const started = performance.now()
    boundsTween = setInterval(() => {
      if (win.isDestroyed()) return stopBoundsTween()
      const t = Math.min(1, (performance.now() - started) / 205)
      const ease = t * t * (3 - 2 * t)
      const bounds = Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Math.round(from[key] + (next[key] - from[key]) * ease)]))
      win.setBounds(bounds)
      if (t === 1) {
        stopBoundsTween()
        finished?.()
      }
    }, 16)
  }
  function fitMediaChrome (measured) {
    const next = measured.media ? (measured.video ? 'video' : 'image') : undefined
    if (mediaKind !== next) {
      stopBoundsTween()
      animateFit = Boolean(revealed && mediaKind && next && !measured.reducedMotion)
      fitted = false
      mediaKind = next
    }
    if (kind !== 'media' || !measured.height) return
    const baseWidth = windowOptions.minWidth || popupSizes.media[2]
    const baseHeight = windowOptions.minHeight || popupSizes.media[3]
    const before = win.getBounds()
    const area = screen.getDisplayMatching(before).workArea
    const minWidth = next === 'image' ? Math.min(area.width, Math.max(768, measured.imageWidth || 0, baseWidth)) : baseWidth
    if (boundsTween) return
    const applyMinimum = () => {
      if (win.getMinimumSize()[0] !== minWidth) win.setMinimumSize(minWidth, baseHeight)
    }
    if (next === 'image' && before.width < minWidth && !win.isFullScreen() && !win.isMaximized() && !win.isMinimized()) {
      const x = Math.max(area.x, Math.min(area.x + area.width - minWidth, Math.round(before.x + (before.width - minWidth) / 2)))
      resizeMedia({ ...before, x, width: minWidth }, applyMinimum)
    } else applyMinimum()
  }
  function fit () {
    if (win.isDestroyed()) return
    const [width, height] = win.getContentSize()
    const fullscreen = win.isFullScreen()
    const header = fullscreen ? 0 : useToolStrip() ? sizes.tool : inlineHeight || sizes.controls
    const offset = fullscreen || inlineHeight ? 0 : header
    content.setBounds({ x: 0, y: offset, width, height: Math.max(1, height - offset) })
    const nativeControls = utility && pageClose ? 84 : controlsWidth
    strip.fit(inlineHeight
      ? { x: Math.max(0, width - controlsWidth), y: 0, width: nativeControls, height: header }
      : { x: 0, y: 0, width, height: header }, !fullscreen)
    pin.fit({ x: 0, y: 0, width: pinnedWidth, height: header }, !fullscreen && Boolean(inlineHeight) && !utility)
    if (dragStripReady) {
      const drag = headerDrag && headerDrag.x + headerDrag.width <= width && headerDrag.y + headerDrag.height <= header
      dragStrip.fit(drag ? headerDrag : null, !fullscreen && Boolean(drag && inlineHeight))
    }
  }
  function reveal () {
    if (revealed || !chromeReady || win.isDestroyed()) return
    revealed = true
    fit()
    win.show()
    if (!contents.isDestroyed()) {
      contents.focus()
      if (mediaReady) focusMediaSurface()
    }
  }
  function focusMediaSurface () {
    void contents.executeJavaScriptInIsolatedWorld(1001, [{ code: `globalThis.__minMediaSurface?.focusInitial()` }]).catch(() => {})
  }
  function useToolStrip () {
    return Boolean(toolTitle || (kind === 'tool' && !inlineHeight))
  }
  let acrylic = false
  let watchingToolTheme = false
  function refreshToolMaterial () {
    if (win.isDestroyed()) return
    // Keep the native surface stable across focus changes; the strip paints
    // an opaque inactive state over it without switching the DWM material.
    const enabled = useToolStrip() && !win.isFullScreen() &&
      !nativeTheme.prefersReducedTransparency && !nativeTheme.shouldUseHighContrastColors
    const desired = supportsAcrylic && enabled
    if (desired === acrylic) return
    try {
      win.setBackgroundMaterial(desired ? 'acrylic' : 'none')
      win.setBackgroundColor(desired ? '#00000000' : '#f7f7f7')
      acrylic = desired
    } catch { acrylic = false }
    strip.setBackdrop(acrylic)
  }
  function updateStrip (title = contents.getTitle()) {
    const tool = useToolStrip()
    if (tool) {
      const caption = toolTitle || standaloneTitle(title) || '小工具'
      win.setTitle(caption)
      strip.update('tool', caption)
    } else if (utility) strip.update(pageClose ? 'utility-with-close' : 'utility', title, titleColor)
    else strip.update(inlineHeight ? 'controls' : 'preview', title)
    if (watchingToolTheme !== tool) {
      if (tool) nativeTheme.on('updated', refreshToolMaterial)
      else nativeTheme.removeListener('updated', refreshToolMaterial)
      watchingToolTheme = tool
    }
    refreshToolMaterial()
  }
  async function syncViewer () {
    if (checking || contents.isDestroyed() || win.isDestroyed()) return
    checking = true
    const id = documentId
    try {
      if (!key) {
        const inserted = await contents.insertCSS(viewerStyle, { cssOrigin: 'user' })
        if (id !== documentId || win.isDestroyed()) return
        key = inserted
      }
      const measured = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: inspectViewer }])
      if (id !== documentId || win.isDestroyed()) return
      if (measured.media && !mediaReady) {
        mediaReady = true
        if (revealed) focusMediaSurface()
      }
      if (!imageOcrWarmed && measured.media && !measured.video &&
          details.url === 'about:blank' && /^mxchat-media-/.test(details.frameName)) {
        imageOcrWarmed = true
        owner.warmOcr?.()
      }
      const dragChanged = ['x', 'y', 'width', 'height'].some(key => measured.drag?.[key] !== headerDrag?.[key])
      if (dragChanged) {
        headerDrag = measured.drag
        if (headerDrag && !dragStrip) {
          dragStrip = createStrip(win, 'drag')
          dragStrip.fit(null, false)
          const pending = dragStrip
          void pending.ready.then(() => {
            if (win.isDestroyed() || dragStrip !== pending) return
            dragStripReady = true
            fit()
          })
        }
      }
      if (inlineHeight !== measured.height || utility !== Boolean(measured.utility) || pageClose !== Boolean(measured.pageClose) || toolTitle !== measured.toolTitle || dragChanged) {
        inlineHeight = measured.height
        toolTitle = measured.toolTitle
        utility = Boolean(measured.utility)
        pageClose = Boolean(measured.pageClose)
        titleColor = utility ? await contents.executeJavaScriptInIsolatedWorld(1001, [{
          code: `(() => {
            const bar = document.querySelector('[data-min-inline-utility]')
            const color = bar && getComputedStyle(bar).backgroundColor
            return color && color !== 'rgba(0, 0, 0, 0)' ? color : '#f8f8f8'
          })()`
        }]) : null
        if (id !== documentId || win.isDestroyed()) return
        updateStrip()
        fit()
      }
      fitMediaChrome(measured)
      if (inlineHeight && kind === 'media' && !fitted && !win.isMaximized() && !win.isFullScreen()) {
        const media = await contents.executeJavaScriptInIsolatedWorld(1001, [{
          code: `(() => {
          const viewer = document.querySelector('.media-viewer')
          if (viewer?.classList.contains('media-viewer-video')) {
            const video = viewer.querySelector('video')
            const width = video?.videoWidth || Number(viewer.dataset.videoWidth)
            const height = video?.videoHeight || Number(viewer.dataset.videoHeight)
            return width && height ? { video:true, width, height } : null
          }
          const image = viewer?.querySelector('.viewer-stage .viewer-main-image')
          return image?.naturalWidth ? { width:image.naturalWidth, height:image.naturalHeight } : null
        })()`
        }])
        if (media && !win.isDestroyed() && id === documentId && !fitted &&
            !win.isMinimized() && !win.isMaximized() && !win.isFullScreen() && (media.video || !revealed)) {
          fitted = true
          if (media.video) fitVideo(win, media, inlineHeight, resizeMedia)
          else fitImage(win, [media.width, media.height], inlineHeight)
        }
      }
      if (inlineHeight || toolTitle) reveal()
    } catch { /* PDF, pending navigation and closed renderers use the fallback strip. */ } finally {
      checking = false
    }
  }
  function startSync () {
    if (win.isDestroyed()) return
    clearInterval(timer)
    let remaining = 20
    syncViewer()
    timer = setInterval(() => {
      if (--remaining <= 0) {
        clearInterval(timer)
        if (mediaReady || dragStrip) timer = setInterval(syncViewer, mediaReady ? 320 : 750)
      } else syncViewer()
    }, 120)
  }
  contents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) {
      documentId++
      key = undefined
      inlineHeight = 0
      utility = false
      pageClose = false
      titleColor = null
      toolTitle = undefined
      headerDrag = null
      mediaReady = false
      imageOcrWarmed = false
      mediaKind = undefined
      animateFit = false
      stopBoundsTween()
      fitted = false
      updateStrip()
      fit()
    }
  })
  contents.on('dom-ready', startSync)
  contents.on('media-started-playing', syncViewer)
  contents.on('page-title-updated', (_event, title) => {
    if (win.isDestroyed()) return
    if (!useToolStrip()) win.setTitle(title || '预览')
    updateStrip(title)
  })
  contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3 && !win.isDestroyed() && !inlineHeight) strip.update('preview', '预览加载失败，请关闭后重试')
  })
  contents.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.destroy()
  })
  contents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape' && win.isFullScreen()) {
      event.preventDefault()
      win.setFullScreen(false)
    }
  })
  win.on('close', event => {
    if (contents.isDestroyed()) return
    // Run the preview's beforeunload handler rather than throwing away an Office draft.
    event.preventDefault()
    if (!confirmingClose) contents.close({ waitForBeforeUnload: true })
  })
  contents.on('will-prevent-unload', () => {
    if (confirmingClose || win.isDestroyed()) return
    confirmingClose = true
    dialog.showMessageBox(win, {
      type: 'warning',
      message: '预览中可能有尚未保存的更改。',
      buttons: ['继续查看', '关闭窗口'],
      defaultId: 0,
      cancelId: 0
    }).then(({ response }) => {
      if (response === 1 && !win.isDestroyed() && !contents.isDestroyed()) {
        contents.close({ waitForBeforeUnload: false })
      }
    }).catch(() => {}).finally(() => { confirmingClose = false })
  })
  contents.once('destroyed', () => {
    if (!win.isDestroyed()) win.destroy()
  })
  win.once('closed', () => {
    stopBoundsTween()
    clearInterval(timer)
    clearTimeout(reflow)
    nativeTheme.removeListener('updated', refreshToolMaterial)
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
  })
  for (const event of ['show', 'resize', 'restore', 'enter-full-screen', 'leave-full-screen']) {
    win.on(event, () => {
      if ((dragStrip || mediaReady) && ['resize', 'restore', 'leave-full-screen'].includes(event)) {
        headerDrag = null
        clearTimeout(reflow)
        reflow = setTimeout(syncViewer, 120)
      }
      fit()
      setImmediate(fit)
    })
  }
  for (const event of ['will-resize', 'maximize', 'minimize', 'enter-full-screen']) win.on(event, stopBoundsTween)
  for (const event of ['enter-full-screen', 'leave-full-screen']) win.on(event, refreshToolMaterial)
  updateStrip()
  fit()
  startSync() // document.write may finish without a second load event.
  Promise.all([strip.ready, pin.ready]).then(() => {
    chromeReady = true
    if (inlineHeight || toolTitle) reveal()
    else setTimeout(reveal, 200)
  })
  return contents
}

// The same fit calculation as mxchat-main's image-window-bounds, with room for the inline header.
function fitImage (win, [width, height], header) {
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 100000)) return
  const old = win.getBounds()
  const area = screen.getDisplayMatching(old).workArea
  const maxWidth = Math.min(area.width, Math.max(360, Math.floor(area.width * 0.96)))
  const maxHeight = Math.min(area.height, Math.max(360, Math.floor(area.height * 0.95)))
  const scale = Math.min(1, maxWidth / width, Math.max(1, maxHeight - header) / height)
  const w = Math.min(maxWidth, Math.max(768, Math.round(width * scale)))
  const h = Math.min(maxHeight, Math.max(360, Math.min(600, Math.ceil(w * 0.65)), Math.round(height * scale) + header))
  const place = (start, space, size, oldStart, oldSize) => Math.max(start, Math.min(start + space - size, Math.round(oldStart + (oldSize - size) / 2)))
  win.setBounds({ x: place(area.x, area.width, w, old.x, old.width), y: place(area.y, area.height, h, old.y, old.height), width: w, height: h })
}

function fitVideo (win, { width, height }, header, setBounds) {
  if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 16384)) return
  const old = win.getBounds()
  const area = screen.getDisplayMatching(old).workArea
  const maxWidth = Math.min(1280, Math.floor(area.width * 0.96))
  const maxHeight = Math.min(1000, Math.floor(area.height * 0.95))
  const scale = Math.min(maxWidth / width, Math.max(1, maxHeight - header) / height, Math.max(1, 385 / width))
  const w = Math.min(maxWidth, Math.max(385, Math.round(width * scale)))
  const h = Math.min(maxHeight, Math.max(360, Math.round(height * scale) + header))
  const place = (start, space, size, oldStart, oldSize) => Math.max(start, Math.min(start + space - size, Math.round(oldStart + (oldSize - size) / 2)))
  setBounds({ x: place(area.x, area.width, w, old.x, old.width), y: place(area.y, area.height, h, old.y, old.height), width: w, height: h })
}

function trackPreview (owner, child, details, origin, openLink, contents = child.webContents) {
  previewContents.add(contents)
  previewHosts.add(child)
  owner.children.add(child)
  const name = details.frameName
  if (details.url === 'about:blank' && /^mxchat-(media|dialog|client-records)-[0-9a-f-]{36}$/.test(name) && origin) {
    const metadata = { owner, origin, name, inputAt: 0 }
    previewOrigins.set(contents, metadata)
    if (name.startsWith('mxchat-media-')) {
      contents.on('before-mouse-event', (_event, input) => {
        if (input.type === 'mouseDown' && input.button === 'left' && child.isFocused()) metadata.inputAt = Date.now()
      })
      contents.on('before-input-event', (_event, input) => {
        if (input.type === 'keyDown' && !input.isAutoRepeat && ['Enter', ' '].includes(input.key) && child.isFocused()) metadata.inputAt = Date.now()
      })
    }
  }
  if (name && (popupName.test(name) || clientFrameName.test(name))) owner.popups.set(name, child)
  if (process.platform !== 'darwin') child.setMenu(null)
  if (popupName.exec(name)?.[1] === 'tool' && child.webContents === contents) {
    const applyToolHeader = async () => {
      if (contents.isDestroyed() || child.isDestroyed()) return
      try {
        const result = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: inspectViewer }])
        if (result.toolTitle && !contents.isDestroyed() && !child.isDestroyed()) {
          child.setTitle(result.toolTitle)
          await contents.insertCSS('[data-min-tool-wrapper] { display: none !important; }', { cssOrigin: 'user' })
        }
      } catch { /* The original tool content remains usable if it navigated away. */ }
    }
    let scan
    const startScan = () => {
      clearInterval(scan)
      let remaining = 16
      applyToolHeader()
      scan = setInterval(() => {
        if (--remaining <= 0) clearInterval(scan)
        else applyToolHeader()
      }, 125)
    }
    contents.on('dom-ready', startScan)
    contents.on('page-title-updated', startScan)
    child.once('closed', () => clearInterval(scan))
  }
  child.once('closed', () => {
    owner.children.delete(child)
    if (owner.popups.get(name) === child) owner.popups.delete(name)
  })

  function restrict (event) {
    const currentOrigin = URL.parse(contents.getURL())?.origin
    if (!allowedURL(event.url, origin, currentOrigin)) event.preventDefault()
  }
  contents.on('will-navigate', restrict)
  contents.on('will-redirect', event => { if (event.isMainFrame) restrict(event) })
  contents.setWindowOpenHandler(details => {
    const source = URL.parse(contents.getURL())?.origin
    const openerOrigin = source && source !== 'null' ? source : origin
    if (isPreviewRequest(details)) return openPreview(owner, details, openerOrigin, openLink)
    if (/^https?:\/\//i.test(details.url)) openLink(details.url, isChatWebLink(details))
    return { action: 'deny' }
  })
  contents.on('did-create-window', (next, options) => {
    const source = URL.parse(contents.getURL())?.origin
    trackPreview(owner, next, options, source && source !== 'null' ? source : origin, openLink)
  })
}

function isPreviewContents (contents) {
  return previewContents.has(contents)
}

function isLocalClipboardPreview (contents, origin, popups) {
  if (!contents || contents.isDestroyed()) return false
  const preview = previewOrigins.get(contents)
  return Boolean(preview && /^mxchat-(media|dialog)-/.test(preview.name) && preview.owner.popups === popups && preview.origin === origin &&
    contents.getURL() === 'about:blank' && contents.mainFrame.origin === origin)
}

// Resolve an owned, same-origin popup without exposing privileged tools in it.
function getLocalPreview (owner, name, origin) {
  const win = owner?.popups.get(name)
  if (!win || win.isDestroyed()) return null
  const contents = win.webContents || win.contentView.children.find(view => previewOrigins.get(view.webContents)?.name === name)?.webContents
  const metadata = previewOrigins.get(contents)
  if (!metadata || metadata.owner !== owner || metadata.name !== name || metadata.origin !== origin ||
    contents.isDestroyed() || contents.getURL() !== 'about:blank' || contents.mainFrame.origin !== origin) return null
  return { win, contents }
}

function consumePreviewGesture (contents) {
  const metadata = previewOrigins.get(contents)
  if (!metadata?.inputAt || Date.now() - metadata.inputAt > 5000) return false
  metadata.inputAt = 0
  return true
}

module.exports = { getLocalPreview, consumePreviewGesture, isChatWebLink, isPreviewRequest, openPreview, trackPreview, isPreviewContents, isLocalClipboardPreview, isPreviewHost: win => previewHosts.has(win) }
