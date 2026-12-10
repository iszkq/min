const tabPreviewCards = new WeakMap()
const tabPreviewImages = new WeakMap()
const tabPreviewPage = 'min://app/pages/tab-preview/index.html'

async function captureTabPreview (view) {
  if (!view || view.webContents.isDestroyed()) return
  const contents = view.webContents
  const url = contents.getURL()
  if (!/^https?:/i.test(url)) return
  try {
    const image = await contents.capturePage(undefined, { stayHidden: true })
    if (image.isEmpty() || contents.isDestroyed() || contents.getURL() !== url) return
    const bytes = image.resize({ width: 512 }).toJPEG(72)
    const preview = { url, src: 'data:image/jpeg;base64,' + bytes.toString('base64') }
    tabPreviewImages.set(view, preview)
    return preview
  } catch {
    // A discarded or hidden page can have no compositor frame available.
  }
}

function hideTabPreview (host) {
  const card = tabPreviewCards.get(host)
  if (!card) return
  card.request = null
  if (!host.isDestroyed()) host.contentView.removeChildView(card.view)
}

function tabPreviewCard (host) {
  let card = tabPreviewCards.get(host)
  if (!card) {
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        preload: path.join(__dirname, 'pages/tab-preview/preload.js')
      }
    })
    view.setBackgroundColor('#00000000')
    card = { view, loaded: view.webContents.loadURL(tabPreviewPage), request: null }
    tabPreviewCards.set(host, card)
    host.on('blur', () => hideTabPreview(host))
    host.on('resize', () => hideTabPreview(host))
    host.on('close', () => hideTabPreview(host))
    host.once('closed', () => {
      if (!view.webContents.isDestroyed()) view.webContents.close()
      tabPreviewCards.delete(host)
    })
  }
  return card
}

ipc.on('min:hide-tab-preview', event => {
  const host = windows.windowFromContents(event.sender)?.win
  if (host && event.senderFrame === event.sender.mainFrame) hideTabPreview(host)
})

ipc.on('min:show-tab-preview', async (event, data) => {
  const host = windows.windowFromContents(event.sender)?.win
  if (!host || host.isDestroyed() || event.senderFrame !== event.sender.mainFrame ||
    !Number.isFinite(data?.x) || !Number.isFinite(data?.y)) return
  const target = getView(data.id)
  if (!target || target.webContents.isDestroyed()) return
  const currentURL = target.webContents.getURL()
  if (!/^https?:/i.test(currentURL)) return

  const card = tabPreviewCard(host)
  const request = {}
  card.request = request
  const cached = tabPreviewImages.get(target)
  let image = cached?.url === currentURL ? cached : null
  try {
    await card.loaded
    if (card.request !== request || host.isDestroyed() || target.webContents.isDestroyed()) return
    const url = new URL(currentURL)
    const render = () => {
      if (card.request !== request || host.isDestroyed() || target.webContents.isDestroyed() ||
        target.webContents.getURL() !== currentURL) return
      const [contentWidth, contentHeight] = host.getContentSize()
      const x = Math.max(0, Math.round(data.x))
      const width = Math.min(290, contentWidth - x)
      if (width < 150) return
      const height = image ? 204 : 76
      const y = clamp(Math.round(data.y), 0, Math.max(0, contentHeight - height))
      card.view.setBounds({ x, y, width, height })
      card.view.webContents.send('min:tab-preview-content', {
        title: target.webContents.getTitle() || url.hostname,
        domain: url.hostname.replace(/^www\./i, ''),
        image: image?.src,
        dark: nativeTheme.shouldUseDarkColors
      })
      if (!host.contentView.children.includes(card.view)) host.contentView.addChildView(card.view)
    }
    render()
    if (!image) {
      image = await captureTabPreview(target)
      if (image) render()
    }
  } catch {
    if (card.request === request) hideTabPreview(host)
  }
})
