// Run with Electron after npm run build. Uses an isolated profile and local fixtures.
const assert = require('node:assert/strict')
const { execFile, execFileSync } = require('node:child_process')
const { randomInt } = require('node:crypto')
const { EventEmitter, once } = require('node:events')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:http')
const Module = require('node:module')
const path = require('node:path')
const { release, tmpdir } = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { app, BaseWindow, dialog, nativeImage, nativeTheme, screen, systemPreferences } = require('electron')
const appRoot = process.env.MXCHAT_WINDOW_TEST_APP_ROOT
  ? path.resolve(process.env.MXCHAT_WINDOW_TEST_APP_ROOT)
  : path.resolve(__dirname, '..')
const { isPreviewContents, isPreviewHost } = require(path.join(appRoot, 'mxchat-runtime', 'preview-windows.cjs'))

const profile = mkdtempSync(path.join(tmpdir(), 'min-window-smoke-'))
process.env.MXCHAT_MIN_DEV_PROFILE = profile
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
// Hosted macOS desktops may not expose EGL. Keep the smoke test on the
// software compositor; product builds do not change GPU settings.
const hostedMac = process.platform === 'darwin' && Boolean(process.env.CI)
if (hostedMac) app.disableHardwareAcceleration()
// Exercise Min's permission routing without changing the host OS's preferences.
systemPreferences.getMediaAccessStatus = () => 'granted'
process.on('exit', () => { try { rmSync(profile, { recursive: true, force: true }) } catch {} })
const fail = error => {
  console.error(error)
  app.exit(1)
}
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
setTimeout(() => fail(Error('Window smoke test timed out')), hostedMac ? 100000 : 45000).unref()

const filename = path.join(appRoot, 'main.build.js')
const browser = new Module(filename, module)
browser.filename = filename
browser.paths = Module._nodeModulePaths(path.dirname(filename))
// Supply a deterministic click event without depending on the OS notification center.
let shownNotification
class FixtureNotification extends EventEmitter {
  static isSupported () { return true }
  show () { shownNotification = this }
  close () {}
}
const notificationRuntime = require(path.join(appRoot, 'mxchat-runtime', 'chat-notifications.cjs'))
const createChatNotifications = notificationRuntime.createChatNotifications
notificationRuntime.createChatNotifications = (_, windowFor) => createChatNotifications(FixtureNotification, windowFor)
try {
  browser._compile(readFileSync(filename, 'utf8') +
    '\nmodule.exports = { windows, getWindowWebContents, getView, popOutCurrentPage, floatingViews, destroyView, settings, showMicrophoneStatus };', filename)
} finally {
  notificationRuntime.createChatNotifications = createChatNotifications
}
const api = browser.exports

async function until (label, check) {
  for (let i = 0; i < (hostedMac ? 200 : 100); i++) {
    try {
      const value = await check()
      if (value) return value
    } catch (cause) {
      throw Error('Failed while waiting for: ' + label, { cause })
    }
    await delay(50)
  }
  throw Error('Timed out: ' + label)
}

async function clickClosingControl (contents, selector) {
  // Its click can destroy the frame before Chromium returns the script result.
  // Callers must still verify the window/permission outcome independently.
  try {
    await contents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click()`)
  } catch (error) {
    if (!/^(?:Render frame was disposed before the request completed|Object has been destroyed)\.?$/.test(error.message)) throw error
  }
}

async function closeFromStrip (win, contents, label) {
  await clickClosingControl(contents, '#close')
  await until(label, () => win.isDestroyed())
}

function focusWindow (win) {
  // A hosted macOS desktop may have the runner or the Dock in front. Activate
  // this test app before asking AppKit to select one of its real windows.
  if (hostedMac && !win.isFocused()) app.focus({ steal: true })
  win.focus()
}

async function verifyCaptionZoom (win, strip, label) {
  await strip.executeJavaScript('document.getElementById("minimize").click()')
  await until(label + ' minimized', () => win.isMinimized())
  const restored = once(win, 'restore')
  win.restore()
  await restored
  focusWindow(win)
  await until(label + ' restored and focused', () => !win.isMinimized() && win.isVisible() && win.isFocused())
  // Read the state only to diagnose failures; the caption click must produce
  // a real native maximize and a real native restore on every platform.
  const preceding = { bounds: win.getBounds(), maximizable: win.isMaximizable(), resizable: win.isResizable() }
  try {
    await strip.executeJavaScript('document.getElementById("maximize").click()')
    await until(label + ' maximized', () => win.isMaximized())
    await strip.executeJavaScript('document.getElementById("maximize").click()')
    await until(label + ' unmaximized', () => !win.isMaximized())
  } catch (cause) {
    throw Error(label + ' zoom from ' + JSON.stringify(preceding) + ' to ' + JSON.stringify(win.getBounds()), { cause })
  }
}

async function fixture (handler) {
  // Port 0 can yield a port blocked by Chromium (e.g. 6667) on Windows.
  for (let i = 0; i < 20; i++) {
    const server = createServer(handler)
    const port = randomInt(49152, 65536)
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', resolve)
      })
      return 'http://127.0.0.1:' + port
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error
    }
  }
  throw Error('Could not reserve a test fixture port')
}

function tinyPDF () {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 144 144] >>'
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return String(offset).padStart(10, '0') + ' 00000 n \n'
  })
  return pdf + `xref\n0 4\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`
}

async function captureFixtureWindow (win, directory, name) {
  if (!directory) return
  const [width, height] = win.getContentSize()
  const pixels = Buffer.alloc(width * height * 4)
  for (const view of win.contentView.children) {
    const { x, y, width: w, height: h } = view.getBounds()
    if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > width || y + h > height) continue
    const image = await view.webContents.capturePage()
    if (image.isEmpty()) continue
    const bitmap = image.resize({ width: w, height: h }).toBitmap()
    for (let row = 0; row < h; row++) bitmap.copy(pixels, ((y + row) * width + x) * 4, row * w * 4, (row + 1) * w * 4)
  }
  writeFileSync(path.join(directory, name), nativeImage.createFromBitmap(pixels, { width, height }).toPNG())
}

function windowsBackdrop (win) {
  const handle = win.getNativeWindowHandle().readBigUInt64LE()
  const script = `
    Add-Type @'
    using System;
    using System.Runtime.InteropServices;
    public class DwmFixture {
      [DllImport("dwmapi.dll")]
      public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    }
'@
    $value = 0
    $result = [DwmFixture]::DwmGetWindowAttribute([IntPtr]${handle}, 38, [ref]$value, 4)
    if ($result -ne 0) { throw "DWM error: $result" }
    $value
  `
  return Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).trim())
}


async function windowsTitlePointer (win, bounds, drag = false) {
  win.setAlwaysOnTop(true)
  win.focus()
  await until('video preview is foreground for native pointer input', () => win.isFocused())
  const before = win.getBounds()
  const work = screen.getDisplayMatching(before).workArea
  const delta = drag ? (before.x + before.width + 80 < work.x + work.width ? 68 : -68) : 0
  const hwnd = win.getNativeWindowHandle().readBigUInt64LE()
  const script = `
    Add-Type @'
    using System;
    using System.Runtime.InteropServices;
    public static class PreviewPointer {
      [StructLayout(LayoutKind.Sequential)] public struct Point {
        public int X, Y;
        public Point(int x, int y) { X = x; Y = y; }
      }
      [DllImport("user32")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
      [DllImport("user32")] public static extern uint GetDpiForWindow(IntPtr h);
      [DllImport("user32")] public static extern bool ClientToScreen(IntPtr h, ref Point p);
      [DllImport("user32")] public static extern bool GetCursorPos(out Point p);
      [DllImport("user32")] public static extern bool SetCursorPos(int x, int y);
      [DllImport("user32")] public static extern IntPtr WindowFromPoint(Point p);
      [DllImport("user32")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
      [DllImport("user32")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr extra);
    }
'@
    [void][PreviewPointer]::SetThreadDpiAwarenessContext([IntPtr](-4))
    $window = [IntPtr]${hwnd}
    $scale = [PreviewPointer]::GetDpiForWindow($window) / 96
    $start = [PreviewPointer+Point]::new([int](${bounds.x + Math.floor(bounds.width / 2)} * $scale), [int](${bounds.y + Math.floor(bounds.height / 2)} * $scale))
    if (![PreviewPointer]::ClientToScreen($window, [ref]$start)) { throw 'Cannot map the test preview client area' }
    $root = [PreviewPointer]::GetAncestor([PreviewPointer]::WindowFromPoint($start), 2)
    if ($root -ne $window) { throw "Native point $($start.X),$($start.Y) resolved to window $root instead of $window" }
    $previous = [PreviewPointer+Point]::new()
    [void][PreviewPointer]::GetCursorPos([ref]$previous)
    try {
      [void][PreviewPointer]::SetCursorPos($start.X, $start.Y)
      Start-Sleep -Milliseconds 90
      [PreviewPointer]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 90
      for ($i = 1; ${delta} -ne 0 -and $i -le 8; $i++) {
        $x = [int]($start.X + ${delta} * $scale * $i / 8)
        [void][PreviewPointer]::SetCursorPos($x, $start.Y)
        Start-Sleep -Milliseconds 45
      }
    } finally {
      [PreviewPointer]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 120
      [void][PreviewPointer]::SetCursorPos($previous.X, $previous.Y)
    }
  `
  try {
    await new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true }, (error, _, stderr) => error ? reject(Error(stderr.trim())) : resolve()))
    if (drag) await until('real mouse drag moves the native preview window', () => Math.abs(win.getBounds().x - before.x) >= 40)
  } finally {
    if (!win.isDestroyed()) win.setAlwaysOnTop(false)
  }
}

async function run () {
  const office = await fixture((_, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end('<title>Office preview</title><main>Office content</main>')
  })
  const figure = `<title>Image preview</title><meta charset="utf-8"><style>
    html,body,.media-viewer{margin:0;width:100%;height:100%;font:13px system-ui}
    .media-viewer{display:flex;flex-direction:column;background:#f7f7f7}
    .viewer-header{box-sizing:border-box;display:flex;align-items:center;gap:8px;height:48px;padding:8px;background:#e7e7e9}
    .viewer-toolbar-group{display:flex;gap:8px}
    .viewer-drag-space{flex:1;height:100%}
    .viewer-header button{border:0;background:transparent;height:30px;padding:0 12px;color:#383838}
    .viewer-window-controls{margin-left:auto}
    .viewer-stage{display:grid;place-items:center;flex:1}
  </style><section class="media-viewer"><header class="viewer-header">
    <div class="viewer-toolbar-group"><button>前一项</button><button>后一项</button><button>媒体列表</button><button>保存原文件</button></div>
    <span class="viewer-drag-space"></span><div class="viewer-window-controls"><button class="viewer-close" onclick="window.close()">关闭</button></div>
  </header><div class="viewer-stage"><img class="viewer-main-image" alt="preview" width="200" height="100"
    src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></div></section>`
  // Half-second, silent VP9 color clip (48×64), independent of accounts and codecs for MP4.
  const webm = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAH9EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEcTbuMU6uEHFO7a1OsggHn7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjAuMy4xMDBXQYxMYXZmNjAuMy4xMDBEiYhAf0AAAAAAABZUrmvBrgEAAAAAAAA414EBc8WIIAWQUBV9JOicgQAitZyDdW5kiIEAhoVWX1ZQOYOBASPjg4QO5rKA4ImwgTC6gUCagQISVMNnQH9zc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYwLjMuMTAwc3PaY8CLY8WIIAWQUBV9JOhnyKRFo4dFTkNPREVSRIeXTGF2YzYwLjMuMTAwIGxpYnZweC12cDlnyKJFo4hEVVJBVElPTkSHlDAwOjAwOjAwLjUwMDAwMDAwMAAAH0O2dcHngQCjp4EAAICCSYNCAALwA/YAOCQcGEoAADBgAAB62ft9Nf//9cw5IgbqUKOTgQD6AIYAQJKcAFAAAAMgAABUcBxTu2uRu4+zgQC3iveBAfGCAaHwgQM='
  const video = figure.replace('Image preview', 'Video preview')
    .replace('class="media-viewer"', 'class="media-viewer media-viewer-video" data-video-width="480" data-video-height="960"')
    .replace('<button>前一项</button><button>后一项</button><button>媒体列表</button><button>保存原文件</button>', '<button aria-label="前一项">←</button><button aria-label="后一项">→</button>')
    .replace('<span class="viewer-drag-space"></span>', '<span class="viewer-drag-space"></span><button class="viewer-original" id="original" onclick="document.body.dataset.original = \'opened\'">查看原视频</button><div class="viewer-more-wrap"><button aria-label="更多">…</button></div>')
    .replace(/<img[\s\S]+?>/, '<video autoplay muted controls playsinline width="210" height="280" src="data:video/webm;base64,' + webm + '"></video>')
  const text = figure.replace('Image preview', 'Text preview')
    .replace('class="media-viewer"', 'class="media-viewer text-document-viewer"')
    .replace(/<img[\s\S]+?>/, '<article>Example text document</article>')
  const site = await fixture((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/preview.html') {
      res.writeHead(302, { Location: office + '/document' }).end()
    } else if (req.url === '/file.pdf') {
      res.setHeader('Content-Type', 'application/pdf')
      res.end(tinyPDF())
    } else if (req.url === '/audio.wav') {
      const audio = Buffer.alloc(844, 128)
      audio.write('RIFF')
      audio.writeUInt32LE(836, 4)
      audio.write('WAVEfmt ', 8)
      audio.writeUInt32LE(16, 16)
      audio.writeUInt16LE(1, 20)
      audio.writeUInt16LE(1, 22)
      audio.writeUInt32LE(8000, 24)
      audio.writeUInt32LE(8000, 28)
      audio.writeUInt16LE(1, 32)
      audio.writeUInt16LE(8, 34)
      audio.write('data', 36)
      audio.writeUInt32LE(800, 40)
      res.setHeader('Content-Type', 'audio/wav')
      res.end(audio)
    } else if (req.url === '/favicon.svg') {
      res.setHeader('Content-Type', 'image/svg+xml')
      res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#349956"/><path fill="white" d="M5 10a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v2a5 5 0 0 1-5 5h-6l-5 3v-4a5 5 0 0 1-2-4z"/><path fill="#b0e2bc" d="M13 19a4 4 0 0 1 4-4h7a4 4 0 0 1 4 4v1a4 4 0 0 1-2 4v4l-5-3h-4a4 4 0 0 1-4-4z"/></svg>')
    } else {
      res.end(`<title>mxchat</title><meta charset="utf-8"><link rel="icon" href="/favicon.svg">
        <style>.skip-link{position:fixed;z-index:2;top:8px;left:8px;padding:10px;color:white;background:#09a860;transform:translateY(-150%)}
        body{margin:0}.skip-link:focus{transform:translateY(0)} .app-shell{display:flex;height:100vh}.rail{width:60px}
        #conversation{flex:1;background:#587bbc} #draft{position:absolute;top:4px;right:4px}</style>
        <body style="background:#587bbc"><main class="app-shell">
          <a class="skip-link" href="#conversation">跳转到聊天</a>
          <aside class="rail">Rail</aside><section id="conversation" class="conversation">Chat fixture</section>
          <input id="draft" aria-label="草稿">
        </main></body>`)
    }
  })
  const host = api.windows.getCurrent()
  const chrome = api.getWindowWebContents(host)
  await until('browser is ready', () => chrome.executeJavaScript('Boolean(window.tabs?.getSelected())'))
  const selected = () => chrome.executeJavaScript('tabs.getSelected()')
  const tabCount = () => chrome.executeJavaScript('tabs.count()')
  chrome.send('addTab', { url: site })
  const id = await until('chat loaded', async () => {
    const tab = await selected()
    return api.getView(tab)?.webContents?.getURL() === site + '/' && tab
  })
  if (!process.env.MXCHAT_NATIVE_DRAG_TEST) {
    chrome.send('addTab', { url: site + '/?sidebar-drag=1' })
    const other=await until('another tab is ready for reordering',async()=>{
      const selectedId=await selected()
      return selectedId!==id && api.getView(selectedId)?.webContents.getURL()===site+'/?sidebar-drag=1' && selectedId
    })
    host.focus()
    chrome.focus()
    const positions=await chrome.executeJavaScript(`(() => {
      const box=id=>document.querySelector('[data-tab="'+id+'"]').getBoundingClientRect();
      const from=box(${JSON.stringify(other)}),to=box(${JSON.stringify(id)});
      return {x:Math.round(from.left+from.width/2),start:Math.round(from.top+from.height/2),finish:Math.round(to.top+7)};
    })()`)
    const dragPoint=(type,y)=>chrome.sendInputEvent({type,x:positions.x,y,button:'left',clickCount:1})
    dragPoint('mouseMove',positions.start)
    dragPoint('mouseDown',positions.start)
    try {
      dragPoint('mouseMove',positions.start-12)
      await until('tab mirror begins dragging',()=>chrome.executeJavaScript('!!document.querySelector(".tab-item.gu-mirror")'))
      dragPoint('mouseMove',positions.finish)
      await until('vertical tab mirror follows the pointer instead of the address bar',()=>chrome.executeJavaScript(`(() => {
        const mirror=document.querySelector('.tab-item.gu-mirror')?.getBoundingClientRect();
        return !!mirror && ${positions.finish}>=mirror.top && ${positions.finish}<=mirror.bottom;
      })()`))
      assert.ok(!host.contentView.children.some(view=>view.webContents?.getURL().includes('/tab-preview/')))
    } finally { dragPoint('mouseUp',positions.finish) }
    try {
      await until('dropping puts the dragged tab above its neighbor',()=>chrome.executeJavaScript(`tabs.getIndex(${JSON.stringify(other)})<tabs.getIndex(${JSON.stringify(id)}) && !document.querySelector('.gu-mirror')`))
    } catch(error) {
      console.error('Drag result:',positions,await chrome.executeJavaScript(`({
        order:tabs.get().map(tab=>tab.id),
        sidebar:[...document.querySelectorAll('#tabs-inner > .tab-item')].map(el=>[el.dataset.tab,el.getBoundingClientRect().top]),
        dragging:!!document.querySelector('.gu-mirror'),
        hosts:document.querySelector('#tabs-inner').getBoundingClientRect().toJSON()
      })`),{id,other})
      throw error
    }
    await chrome.executeJavaScript(`document.querySelector('[data-tab="${other}"] .tab-close-button').click()`)
    await until('drag fixture closes',()=>!api.getView(other))
    await chrome.executeJavaScript(`document.querySelector('[data-tab="${id}"]').click()`)
    await until('original chat remains selectable',async()=>await selected()===id)
  }
  const view = api.getView(id)
  const contents = view.webContents
  await contents.executeJavaScript('window.chatState = 314')

  async function clickChatNotification () {
    shownNotification = null
    const shown = await contents.executeJavaScript(`(async () => {
      const notifications = window.mxchatMin.notifications
      const account = '@fixture:example.test'
      const roomId = '!notifications:example.test'
      window.openedNotificationRoom = ''
      const unsubscribe = notifications.onNotificationOpen(({ roomId }) => {
        window.openedNotificationRoom = roomId
        unsubscribe()
      })
      await notifications.configureNotifications({ account, preferences: { sound: false, flash: false } })
      await notifications.updateUnread({ account, rooms: [{ id: roomId, name: 'Fixture chat', unread: 1, muted: false }] })
      return notifications.notifyMessage({ account, roomId, eventId: '$fixture', sender: 'Fixture', body: 'Hello' })
    })()`)
    assert.equal(shown, true)
    assert.ok(shownNotification)
    shownNotification.emit('click')
    await until('notification click opens the room in the chat page', () =>
      contents.executeJavaScript('window.openedNotificationRoom === "!notifications:example.test"'))
  }

  const previews = () => BaseWindow.getAllWindows().filter(isPreviewHost)
  const primary = win => win.webContents || win.contentView.children.find(view => isPreviewContents(view.webContents))?.webContents
  const localStrips = win => win.contentView.children
    .map(view => view.webContents).filter(wc => wc?.getURL().endsWith('/window-strip.html'))
  async function checkPreview (command, expectation, checkWindow) {
    const count = await tabCount()
    assert.ok(await contents.executeJavaScript(command, true))
    const win = await until('native preview loaded', () => previews().find(win => primary(win) && expectation(primary(win))))
    const preview = primary(win)
    assert.equal(preview.session, contents.session)
    assert.equal(await preview.executeJavaScript('typeof window.mxchatMin + ":" + typeof require'), 'undefined:undefined')
    assert.equal(await tabCount(), count)
    if (checkWindow) await checkWindow(win, preview)
    if (!win.isDestroyed()) {
      win.close()
      await until('preview closed', () => win.isDestroyed())
    }
  }

  await checkPreview(`(() => {
    const popup = window.open('', '_blank')
    popup.document.write(${JSON.stringify(figure)})
    popup.document.close()
    return !!popup
  })()`, preview => preview.getTitle() === 'Image preview', async (win, preview) => {
    const [, height] = win.getContentSize()
    const layout = () => win.contentView.children.find(view => view.webContents === preview).getBounds()
    assert.equal(win.getBounds().height, height, 'viewer still has a native title bar')
    await until('inline toolbar replaces both native title bar and web close', async () =>
      layout().y === 0 && await preview.executeJavaScript('getComputedStyle(document.querySelector(".viewer-close").parentElement).display === "none"'))
    await until('preview controls ready', async () => {
      const modes = await Promise.all(localStrips(win).map(wc => wc.executeJavaScript('document.body.dataset.mode')))
      return modes.includes('pin') && modes.includes('controls')
    })
    const [controls, pin] = localStrips(win)
    await pin.executeJavaScript('document.querySelector("#pin").click()')
    await until('preview pinned', () => win.isAlwaysOnTop())
    await captureFixtureWindow(win, process.env.MXCHAT_WINDOW_TEST_SCREENSHOTS, 'preview-inline.png')
    await pin.executeJavaScript('document.querySelector("#pin").click()')
    await until('preview unpinned', () => !win.isAlwaysOnTop())
    await verifyCaptionZoom(win, controls, 'preview')
    await closeFromStrip(win, controls, 'inline close button destroyed the preview')
  })
  const largeImage = nativeImage.createFromBitmap(Buffer.alloc(1600 * 900 * 4, 255), { width: 1600, height: 900 }).toDataURL()
  const ocrFigure = figure.replace('Image preview', 'OCR geometry')
    .replace(/data:image\/gif;base64,[^"]+/, largeImage)
    .replace('</style>', `
      .viewer-body { display:flex; flex:1; min-height:0 }
      .viewer-body .viewer-stage { position:relative; overflow:hidden }
      .viewer-ocr { width:320px }
      .viewer-main-image { width:1500px; height:900px }
      .viewer-header button:focus-visible { outline:2px solid green }
    </style>`)
    .replace('<div class="viewer-stage">', '<div class="viewer-body"><div class="viewer-stage">')
    .replace('<button>前一项</button>', '<button id="previous" autofocus>前一项</button>')
    .replace('<button>保存原文件</button>', '<button id="ocr" onclick="document.querySelector(\'.viewer-ocr\').hidden = false">识别图片文字</button>')
    .replace('alt="preview"', 'alt="preview" style="max-width:none;max-height:none;transform:translateX(95px) scale(1.6)"')
    .replace('</div></section>', '</div><aside class="viewer-ocr" hidden><textarea aria-label="识别结果"></textarea></aside></div></section>')
  await checkPreview(`(() => {
    const popup = window.open('', 'mxchat-media-' + crypto.randomUUID())
    popup.document.write(${JSON.stringify(ocrFigure)})
    popup.document.close()
    return !!popup
  })()`, preview => preview.getTitle() === 'OCR geometry', async (win, preview) => {
    await until('preview opens on a neutral surface instead of the autofocus button', () => preview.executeJavaScript(
      'document.activeElement.matches("[data-min-media-surface]") && !document.querySelector(".viewer-header :focus-visible")'))
    preview.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
    preview.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
    await until('Tab still focuses the previous button', () => preview.executeJavaScript('document.querySelector("#previous").matches(":focus-visible")'))
    await preview.executeJavaScript('document.querySelector("#ocr").click()')
    const wholeImageVisible = () => preview.executeJavaScript(`(() => {
      const image = document.querySelector('.viewer-main-image')
      const a = image.getBoundingClientRect()
      const stage = image.parentElement.getBoundingClientRect()
      const pane = document.querySelector('.viewer-ocr').getBoundingClientRect()
      return image.naturalWidth === 1600 && image.hasAttribute('data-min-ocr-fit') &&
        pane.width > 0 && stage.width > 0 && a.width > stage.width / 2 &&
        a.left >= stage.left - 1 && a.right <= stage.right + 1 &&
        a.top >= stage.top - 1 && a.bottom <= stage.bottom + 1 && stage.right <= pane.left + 1
    })()`)
    await until('opening OCR fits the entire image by default', wholeImageVisible)
    win.setSize(560, 440)
    await until('OCR keeps the entire image visible when the window narrows', wholeImageVisible)
    await preview.executeJavaScript('document.querySelector(".viewer-main-image").style.transform = "scale(2)"')
    await until('deliberate image zoom remains available', () => preview.executeJavaScript(`
      !document.querySelector('.viewer-main-image').hasAttribute('data-min-ocr-fit') &&
      getComputedStyle(document.querySelector('.viewer-main-image')).transform === 'matrix(2, 0, 0, 2, 0, 0)'
    `))
    await preview.executeJavaScript('document.querySelector(".viewer-ocr").hidden = true')
    await preview.executeJavaScript('document.querySelector("#ocr").click()')
    await until('reopening OCR fits the image again', wholeImageVisible)
  })
  for (const [markup, title, contentTest] of [
    [video, 'Video preview', 'document.querySelector("video").readyState >= 2'],
    [text, 'Text preview', 'document.querySelector("article").textContent === "Example text document"']
  ]) {
    await checkPreview(`(() => {
      const popup = window.open('', '_blank')
      popup.document.write(${JSON.stringify(markup)})
      popup.document.close()
      return !!popup
    })()`, preview => preview.getTitle() === title, async (win, preview) => {
      await until(title + ' has one toolbar and visible content', async () =>
        win.contentView.children.find(view => view.webContents === preview)?.getBounds().y === 0 &&
        await preview.executeJavaScript(contentTest))
      if (title === 'Video preview') {
        await until('portrait window follows its aspect ratio', () => {
          const [width, height] = win.getContentSize()
          return height > width
        })
        await captureFixtureWindow(win, process.env.MXCHAT_WINDOW_TEST_SCREENSHOTS, 'preview-portrait.png')
        const dragBounds = () => until('video header has a visible native drag target', async () => {
          for (const view of win.contentView.children) {
            if (view.getVisible() && await view.webContents.executeJavaScript('document.body?.dataset.mode === "drag"')) return view.getBounds()
          }
        })
        const rail = await dragBounds()
        assert.ok(rail.width >= 36 && rail.height >= 4)
        assert.ok(rail.y > 0 && rail.height < 24, 'the portrait test must exercise the narrow-header fallback')
        const separated = await preview.executeJavaScript(`[...document.querySelectorAll('.viewer-header button')].every(button => {
          const r = button.getBoundingClientRect(), d = ${JSON.stringify(rail)}
          return r.width === 0 || r.bottom <= d.y || r.top >= d.y + d.height || r.right <= d.x || r.left >= d.x + d.width
        })`)
        assert.equal(separated, true, 'the drag target must not intercept any button')
        if (process.platform === 'win32' && process.env.MXCHAT_NATIVE_DRAG_TEST) {
          await windowsTitlePointer(win, rail, true)
          console.log('Native mouse moved the narrow portrait video window')
        }
        const point = await preview.executeJavaScript(`(() => {
          const r = document.querySelector('#original').getBoundingClientRect()
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
        })()`)
        for (const type of ['mouseDown', 'mouseUp']) preview.sendInputEvent({ type, button: 'left', clickCount: 1, ...point })
        await until('video original remains clickable', () => preview.executeJavaScript('document.body.dataset.original === "opened"'))
        const nativeClick = async id => {
          const view = await until('video caption controls ready', async () => {
            for (const candidate of win.contentView.children) {
              if (candidate.getVisible() && await candidate.webContents.executeJavaScript('document.body?.dataset.mode === "controls"')) return candidate
            }
          })
          const bounds = view.getBounds()
          const area = await view.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(id)}).getBoundingClientRect().toJSON()`)
          assert.ok(area.width > 0 && area.height > 0)
          await windowsTitlePointer(win, { x: bounds.x + area.x, y: bounds.y + area.y, width: area.width, height: area.height })
        }
        if (process.platform === 'win32' && process.env.MXCHAT_NATIVE_DRAG_TEST) {
          await nativeClick('minimize')
          await until('real mouse minimizes the narrow portrait preview', () => win.isMinimized())
          win.restore()
          await until('preview visible again', () => !win.isMinimized())
          await nativeClick('maximize')
          await until('real mouse maximizes the narrow portrait preview', () => win.isMaximized())
          await nativeClick('maximize')
          await until('real mouse restores the portrait preview', () => !win.isMaximized())
        }
        win.setSize(780, 560)
        await until('wide video header restores a full-height drag region', async () => (await dragBounds()).height === 48)
        if (process.platform === 'win32' && process.env.MXCHAT_NATIVE_DRAG_TEST) {
          await nativeClick('close')
          await until('real mouse closes the preview with the caption button', () => win.isDestroyed())
          console.log('Native video caption minimize, maximize, restore and close work')
        }
      }
    })
  }
  const glassToolSupported = process.platform === 'win32' && Number(release().split('.')[2]) >= 22621 &&
    !nativeTheme.prefersReducedTransparency && !nativeTheme.shouldUseHighContrastColors
  await checkPreview(`(() => {
    const popup = window.open('', 'mxchat-tool-' + crypto.randomUUID(), 'popup,width=1060,height=730')
    popup.document.title = 'Standalone tool'
    setTimeout(() => {
      popup.document.body.style.margin = '0'
      popup.document.body.innerHTML = '<header class="tool-titlebar"><span class="tool-title">圣经</span><button aria-label="关闭对话框">关闭</button></header><main><input type="search" aria-label="搜索经文"></main>'
    }, 180)
    return !!popup
  })()`, preview => preview.getTitle() === 'Standalone tool', async (win, preview) => {
    assert.equal(win.getBounds().height, win.getContentSize()[1], 'standalone tools do not add a second system title bar')
    if (process.platform === 'darwin') {
      const bounds = win.getBounds()
      const area = screen.getDisplayMatching(bounds).workArea
      assert.ok(bounds.width < area.width && bounds.height < area.height, 'an unzoomed tool must leave room for native zoom')
    }
    await until('late-rendered duplicate tool header is removed', () => preview.executeJavaScript(`
      document.querySelector('.tool-titlebar') && getComputedStyle(document.querySelector('.tool-titlebar')).display === 'none'
    `))
    assert.equal(win.getTitle(), '圣经 · 离线阅读')
    const strip = await until('compact tool controls ready', async () => {
      const panel = localStrips(win)[0]
      return panel && await panel.executeJavaScript(`document.body.dataset.mode === 'tool' &&
        document.getElementById('title').textContent === '圣经 · 离线阅读'`) && panel
    })
    assert.equal(win.contentView.children.find(view => view.webContents === preview).getBounds().y, 29)
    assert.equal(await preview.executeJavaScript('document.querySelector("main").getBoundingClientRect().top'), 0)
    focusWindow(win)
    await until('active tool title', () => strip.executeJavaScript('document.body.classList.contains("is-focused")'))
    await until('active tool material matches system support', () => strip.executeJavaScript(
      'document.body.classList.contains("is-glass") === ' + glassToolSupported))
    if (glassToolSupported && process.env.MXCHAT_TEST_DWM) assert.equal(windowsBackdrop(win), 3)
    await captureFixtureWindow(win, process.env.MXCHAT_WINDOW_TEST_SCREENSHOTS, 'tool-active.png')
    focusWindow(host)
    await until('inactive tool title is solid gray', () => strip.executeJavaScript(`
      !document.body.classList.contains('is-focused') && getComputedStyle(document.body).backgroundImage === 'none' &&
      getComputedStyle(document.body).backgroundColor === 'rgb(241, 241, 241)' &&
      getComputedStyle(document.body).color === 'rgb(133, 133, 133)'
    `))
    if (glassToolSupported && process.env.MXCHAT_TEST_DWM) assert.equal(windowsBackdrop(win), 3, 'tool does not rebuild the backing surface on blur')
    await captureFixtureWindow(win, process.env.MXCHAT_WINDOW_TEST_SCREENSHOTS, 'tool-inactive.png')
    focusWindow(win)
    await until('tool title returns to active style', () => strip.executeJavaScript(
      'document.body.classList.contains("is-focused") && document.body.classList.contains("is-glass") === ' + glassToolSupported))
    await verifyCaptionZoom(win, strip, 'tool')
  })
  await checkPreview('Boolean(window.open("/preview.html", "_blank"))', preview => preview.getURL() === office + '/document',
    async (win, preview) => {
      await until('single Office title strip', () => {
        const content = win.contentView.children.find(view => view.webContents === preview)
        return content && content.getBounds().y === 48 && win.getBounds().height === win.getContentSize()[1]
      })
    })
  const officeViewer = `<title>Example.docx · mxchat</title><style>
    body{margin:0}.office-preview-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 8px;height:60px;box-sizing:border-box}
  </style><section class="media-viewer office-document-viewer"><header class="office-preview-toolbar">
    <div><strong title="Example.docx">Example.docx</strong><small id="status">正在解析文档...</small></div>
    <nav><button id="download" onclick="document.body.dataset.download='clicked'">下载</button><button id="web-close">关闭</button></nav>
  </header><main>Office</main></section>`
  await checkPreview(`(() => {
    const popup = window.open('', 'mxchat-office-' + crypto.randomUUID())
    popup.document.write(${JSON.stringify(officeViewer)})
    popup.document.close()
    return !!popup
  })()`, preview => preview.getTitle() === 'Example.docx · mxchat', async (win, preview) => {
    assert.equal(win.getBounds().height, win.getContentSize()[1])
    await until('duplicate Office close is removed', () => preview.executeJavaScript('getComputedStyle(document.querySelector("#web-close")).display === "none"'))
    const dragRegion = async () => {
      for (const view of win.contentView.children) {
        if (!view.webContents.getURL().endsWith('/window-strip.html')) continue
        if (await view.webContents.executeJavaScript('document.body.dataset.mode === "drag"') && view.getVisible()) return view
      }
    }
    const drag = await until('Office loading header already draggable', dragRegion)
    assert.equal(drag.getBounds().y, 0)
    assert.equal(drag.getBounds().height, 48)
    await preview.executeJavaScript('document.querySelector("#status").textContent = "文档已加载"')
    win.setSize(810, 600)
    await until('Office drag strip returns after resizing', dragRegion)
    const point = await preview.executeJavaScript(`(() => {
      const r = document.querySelector('#download').getBoundingClientRect()
      return { x: Math.floor(r.x + r.width / 2), y: Math.floor(r.y + r.height / 2) }
    })()`)
    assert.ok(drag.getBounds().x + drag.getBounds().width <= point.x, 'drag overlay must not cover download')
    preview.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
    preview.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
    await until('Office download button remains clickable', () => preview.executeJavaScript('document.body.dataset.download === "clicked"'))
  })
  await checkPreview('Boolean(window.open(URL.createObjectURL(new Blob(["file preview"], { type: "text/plain" })), "_blank"))',
    preview => preview.getURL().startsWith('blob:'))
  await checkPreview('Boolean(window.open("/file.pdf", "_blank"))', preview => preview.getURL() === site + '/file.pdf')
  await checkPreview('Boolean(window.open("/audio.wav", "_blank"))', preview => preview.getURL() === site + '/audio.wav')
  const utility = `<title>工具选项</title><style>
    body{margin:0} .dialog-header{display:flex;align-items:center;justify-content:space-between;height:64px;
    padding:0 24px;background:#fff;box-sizing:border-box}
  </style><header class="dialog-header"><h2>工具选项</h2><button aria-label="关闭" onclick="window.close()">×</button></header><main>工具内容</main>`
  await checkPreview(`(() => {
    const popup = window.open('', '_blank')
    popup.document.write(${JSON.stringify(utility)})
    popup.document.close()
    return !!popup
  })()`, preview => preview.getTitle() === '工具选项', async (win, preview) => {
    const strip = await until('utility has one title and uses the original close action', async () => {
      const contents = localStrips(win)[0]
      return contents && await contents.executeJavaScript('document.body.dataset.mode === "utility-with-close" && document.querySelector("#close").hidden') && contents
    })
    assert.equal(win.contentView.children.find(view => view.webContents === preview).getBounds().y, 0)
    assert.equal(await strip.executeJavaScript('getComputedStyle(document.body).backgroundColor'), 'rgb(255, 255, 255)')
    const point = await preview.executeJavaScript(`(() => {
      const r = document.querySelector('[data-min-utility-close]').getBoundingClientRect()
      return { x: Math.floor(r.x + r.width / 2), y: Math.floor(r.y + r.height / 2) }
    })()`)
    preview.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
    preview.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
    await until('single utility close works', () => win.isDestroyed())
  })
  for (const [toolName, toolTitle] of [['圣经', '圣经 · 离线阅读'], ['导航栏', '导航栏']]) {
    await checkPreview(`(() => {
      const popup = window.open('', '_blank')
      popup.document.write(${JSON.stringify(utility.replaceAll('工具选项', toolName))})
      popup.document.close()
      return !!popup
    })()`, preview => preview.getTitle() === toolName, async (win, preview) => {
      const strip = await until('single slim tool title with matching icon and name', async () => {
        const panel = localStrips(win)[0]
        return panel && await panel.executeJavaScript(`document.body.dataset.mode === 'tool' &&
          document.querySelector('#title').textContent === ${JSON.stringify(toolTitle)} &&
          document.querySelector('#pin').hidden && document.querySelector('#tool-icon').getBoundingClientRect().width === 16`) && panel
      })
      assert.equal(win.contentView.children.find(view => view.webContents === preview).getBounds().y, 29)
      assert.ok(await preview.executeJavaScript('getComputedStyle(document.querySelector(".dialog-header")).display === "none"'))
      assert.ok(await preview.executeJavaScript('document.querySelector("main").getBoundingClientRect().top < 12'))
      await closeFromStrip(win, strip, 'tool closes from the only title bar')
    })
  }

  async function checkAttachmentModal (markup, title, dialogTitle) {
    const count = await tabCount()
    const point = await contents.executeJavaScript(`(() => {
      const trigger = document.createElement('button')
      trigger.textContent = 'Open attachment'
      trigger.style.cssText = 'position:fixed;left:120px;top:150px;z-index:3'
      document.body.append(trigger)
      trigger.addEventListener('click', () => {
        trigger.remove()
        const modal = document.createElement('dialog')
        modal.className = 'dialog image-viewer'
        const viewer = ${JSON.stringify(markup)}
        modal.innerHTML = '<header class="dialog-header"><h2>' + ${JSON.stringify(dialogTitle)} +
          '</h2><button title="在独立窗口打开">Pop out</button><button title="关闭对话框">Close</button></header>' +
          viewer.replace(/<title>.*?<\\/title>/, '')
        document.body.append(modal)
        modal.showModal()
        modal.querySelector('[title="在独立窗口打开"]').onclick = () => {
          const popup = window.open('', '_blank')
          if (!popup) return
          popup.document.write(viewer)
          popup.document.close()
          modal.close()
          modal.remove()
        }
      }, { once: true })
      const r = trigger.getBoundingClientRect()
      return { x: Math.floor(r.x + r.width / 2), y: Math.floor(r.y + r.height / 2) }
    })()`)
    host.focus()
    contents.focus()
    contents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
    contents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
    const popup = await until('automatic native preview for ' + dialogTitle, () =>
      previews().find(win => primary(win)?.getTitle() === title))
    assert.equal(await tabCount(), count)
    await until('the modal copy is closed', () => contents.executeJavaScript('!document.querySelector("dialog[open]")'))
    const pane = primary(popup)
    await until('one toolbar in the independent viewer', () =>
      pane.executeJavaScript('document.querySelector(".viewer-header").hasAttribute("data-min-inline-viewer")'))
    if (dialogTitle === '视频预览') {
      await until('quoted video is loaded', () => pane.executeJavaScript('document.querySelector("video").readyState >= 2'))
      const point = await pane.executeJavaScript(`(() => {
        const r = document.querySelector('#original').getBoundingClientRect()
        return { x: Math.floor(r.x + r.width / 2), y: Math.floor(r.y + r.height / 2) }
      })()`)
      pane.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point })
      pane.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point })
      await until('quoted video toolbar receives pointer events', () => pane.executeJavaScript('document.body.dataset.original === "opened"'))
    }
    const previewStrip = await until('native preview controls loaded for ' + dialogTitle, async () => {
      const candidate = localStrips(popup)[0]
      if (!candidate) return null
      const ready = await candidate.executeJavaScript(`document.body?.dataset.mode === 'controls' &&
        document.getElementById('close')?.getClientRects().length > 0`)
      return ready && candidate
    })
    await closeFromStrip(popup, previewStrip, 'native close for ' + dialogTitle)
  }
  await checkAttachmentModal(text, 'Text preview', '文档预览')
  await checkAttachmentModal(figure, 'Image preview', '图片预览')
  await checkAttachmentModal(video, 'Video preview', '视频预览')

  const getMic = `navigator.mediaDevices.getUserMedia({audio:true}).then(stream => {
    stream.getTracks().forEach(track => track.stop())
    return 'granted'
  }, error => error.name)`
  async function answerMic (parent, selection, label = '允许本标签页') {
    const request = contents.executeJavaScript(getMic)
    const prompt = await until('foreground microphone permission dialog', () =>
      BaseWindow.getAllWindows().find(win => win.isVisible() && win.webContents?.getURL().endsWith('/pages/prompt/index.html') &&
        win.getParentWindow() === parent))
    await until('allow microphone button is rendered', () => prompt.webContents.executeJavaScript('document.querySelector("#ok").value === ' + JSON.stringify(label)))
    assert.equal(await prompt.webContents.executeJavaScript('document.activeElement.id'), 'cancel')
    if (parent === host) await until('visible address-bar permission indicator', () =>
      chrome.executeJavaScript('!document.getElementById("microphone-request-button").hidden'))
    await clickClosingControl(prompt.webContents, selection)
    return request
  }
  assert.equal(await answerMic(host, '#cancel'), 'NotAllowedError')
  await until('indicator dismissed', () => chrome.executeJavaScript('document.getElementById("microphone-request-button").hidden'))
  for (let i = 0; i < 3; i++) {
    if (i === 1) {
      api.settings.set('nativeToolsOrigin', site)
      const reloaded = new Promise(resolve => contents.once('did-finish-load', resolve))
      contents.reload()
      await reloaded
      assert.equal(await contents.executeJavaScript('!!window.mxchatMin'), true, 'native window bridge ready')
      await contents.executeJavaScript(`(async () => {
        if(!mxchatMin.previewChrome||!mxchatMin.captureHide||!mxchatMin.imageActions)throw Error('Outdated mxchat preload')
        window.chatState = 314
        await mxchatMin.frame.getWindowState()
        await mxchatMin.frame.setWindowMode('chat')
      })()`)
      const otherURL = site + '/?notification-fixture=1'
      chrome.send('addTab', { url: otherURL })
      await until('another tab is loaded before the notification click', async () => {
        const tab = await selected()
        return tab !== id && api.getView(tab)?.webContents.getURL() === otherURL
      })
      await clickChatNotification()
      await until('notification click selects the owning tab', async () =>
        (await selected()) === id && host.contentView.children.includes(view))
      if (process.env.MXCHAT_TEST_PCM_WAV) {
        const { readPcmWav } = require(path.join(appRoot, 'mxchat-runtime', 'offline-speech.cjs'))
        const samples = readPcmWav(readFileSync(process.env.MXCHAT_TEST_PCM_WAV))
        const chunks = []
        for (let i = 0; i < samples.length; i += 2048)chunks.push(Buffer.from(samples.slice(i, i + 2048).buffer).toString('base64'))
        const result = await contents.executeJavaScript(`(async()=>{try{
          const call=async (path,method,body)=>{const res=await mxchatMin.request(path,{method,headers:body?{'Content-Type':'application/octet-stream'}:undefined,body});
            if(res.status>=400)throw Error(new TextDecoder().decode(res.bytes));return JSON.parse(new TextDecoder().decode(res.bytes))};
          const {id}=await call('/v1/speech/stream','POST');let partial='';
          for(const encoded of ${JSON.stringify(chunks)}){const bytes=Uint8Array.from(atob(encoded),value=>value.charCodeAt(0));const value=await call('/v1/speech/stream/'+id+'?rate=16000','PUT',bytes);partial ||=value.partial;}
          return {partial,text:(await call('/v1/speech/stream/'+id,'POST')).text};
        }catch(error){return {error:String(error)}}})()`)
        assert.equal(result.error, undefined)
        assert.ok(result.partial, 'Zipformer returned text before release')
        assert.match(result.text, /你好.*语音识别/)
        console.log('Installed Zipformer streamed Chinese through native IPC')
      }
      if (process.env.MXCHAT_TEST_OCR_PNG) {
        const encoded = readFileSync(process.env.MXCHAT_TEST_OCR_PNG).toString('base64')
        const recognized = await contents.executeJavaScript(`(async()=>{try{
          const bytes=Uint8Array.from(atob(${JSON.stringify(encoded)}),value=>value.charCodeAt(0));
          const res=await mxchatMin.request('/v1/ocr',{method:'POST',headers:{'Content-Type':'image/png'},body:bytes});
          const value=JSON.parse(new TextDecoder().decode(res.bytes));if(res.status!==200)throw Error(value.error);return {text:value.text};
        }catch(error){return {error:String(error)}}})()`)
        assert.equal(recognized.error, undefined)
        assert.match(recognized.text, /MXCHAT\s+OCR/i)
        console.log('Native OCR read the synthetic preview image through IPC')
      }
    }
    if (i === 0) await contents.executeJavaScript('document.querySelector(".skip-link").focus()')
    if (i === 1) await contents.executeJavaScript('document.querySelector("#draft").focus()')
    await api.popOutCurrentPage(host)
    const floating = api.floatingViews.get(id)?.floating
    assert.ok(floating && !floating.isDestroyed())
    if (i === 0) {
      assert.equal(await contents.executeJavaScript('document.activeElement.className'), 'app-shell')
      assert.ok(await contents.executeJavaScript('document.querySelector(".skip-link").getBoundingClientRect().bottom < 0'))
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' })
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' })
      await until('Tab still reveals the skip link', () => contents.executeJavaScript('document.activeElement.matches(".skip-link")'))
      const strip = await until('chat controls ready', () => localStrips(floating)[0])
      const glassSupported = (process.platform === 'darwin' || Number(release().split('.')[2]) >= 22621) &&
        !nativeTheme.prefersReducedTransparency && !nativeTheme.shouldUseHighContrastColors
      if (glassSupported) {
        await until('active window uses glass', () => strip.executeJavaScript('document.body.classList.contains("is-glass")'))
        await until('active rail uses same glass', () => contents.executeJavaScript('document.documentElement.hasAttribute("data-min-chat-glass")'))
        if (process.platform === 'win32' && process.env.MXCHAT_TEST_DWM) assert.equal(windowsBackdrop(floating), 3)
        focusWindow(host)
        await until('inactive gray strip', () => strip.executeJavaScript('!document.body.classList.contains("is-glass")'))
        await until('inactive gray rail', () => contents.executeJavaScript('!document.documentElement.hasAttribute("data-min-chat-glass")'))
        assert.equal(await contents.executeJavaScript('getComputedStyle(document.querySelector(".app-shell")).backgroundColor'), 'rgb(206, 197, 196)')
        if (process.platform === 'win32' && process.env.MXCHAT_TEST_DWM) assert.equal(windowsBackdrop(floating), 3, 'chat does not rebuild the backing surface on blur')
        focusWindow(floating)
        await until('restored glass when refocused', () => strip.executeJavaScript('document.body.classList.contains("is-glass")'))
      }
    }
    if (i === 1) {
      assert.equal(await contents.executeJavaScript('document.activeElement.id'), 'draft')
      if (glassToolSupported) {
        focusWindow(host)
        await until('site-rendered chat frame goes inactive', () => contents.executeJavaScript('mxchatMin.frame.getWindowState().then(state => !state.focused)'))
        assert.equal(await contents.executeJavaScript('mxchatMin.frame.getWindowState().then(state => state.material)'), 'acrylic')
        if (process.env.MXCHAT_TEST_DWM) assert.equal(windowsBackdrop(floating), 3)
        focusWindow(floating)
      }
    }
    if (i < 2) {
      const real = dialog.showMessageBox
      try {
        if (i === 0) {
          assert.equal(await answerMic(floating, '#cancel'), 'NotAllowedError')
          assert.equal(await answerMic(floating, '#ok'), 'granted')
          assert.equal(await contents.executeJavaScript(getMic), 'granted')
        } else {
          assert.equal(await answerMic(floating, '#ok', '允许此站点'), 'granted')
          assert.equal(await contents.executeJavaScript(getMic), 'granted')
          assert.equal(await contents.executeJavaScript(`navigator.mediaDevices.getUserMedia({video:true})
            .then(() => 'granted', error => error.name)`), 'NotAllowedError')
          systemPreferences.getMediaAccessStatus = () => 'denied'
          assert.equal(await contents.executeJavaScript(getMic), 'NotAllowedError')
          systemPreferences.getMediaAccessStatus = () => 'granted'
          dialog.showMessageBox = async (owner, options) => {
            assert.equal(owner, floating)
            assert.equal(options.message, '麦克风：已授权')
            assert.match(options.detail, /授权不代表正在录音/)
            return { response: 0 }
          }
          await api.showMicrophoneStatus(floating)
        }
      } finally {
        dialog.showMessageBox = real
      }
    }
    await until('view moved to native window', () => floating.contentView.children.includes(view) && !host.contentView.children.includes(view))
    await until('floating view fills its native content area', () => {
      const [width, height] = floating.getContentSize()
      assert.ok(width > 0 && height > 0)
      const bounds = view.getBounds()
      const header = i === 0 ? 34 : 0
      return bounds.x === 0 && bounds.y === header && bounds.width === width && bounds.height === height - header
    })
    assert.equal(await contents.executeJavaScript('window.chatState'), 314)
    const frame = await contents.capturePage({ x: 150, y: 150, width: 2, height: 2 })
    const pixel = frame.toBitmap()
    assert.deepEqual([...pixel.subarray(0, 4)], [0xbc, 0x7b, 0x58, 0xff])
    await until('browser switched away from detached page', async () => (await selected()) !== id)
    floating.setSize(820, 600)
    await until('window refits after resize', () => {
      const [width, height] = floating.getContentSize()
      const bounds = view.getBounds()
      return bounds.width === width && bounds.height + bounds.y === height
    })
    if (i === 2) {
      const reloaded = new Promise(resolve => contents.once('did-finish-load', resolve))
      contents.forcefullyCrashRenderer()
      await reloaded
      assert.equal(await contents.executeJavaScript('document.querySelector("#conversation").textContent'), 'Chat fixture')
      await contents.executeJavaScript('window.chatState = 314')
    }
    if (i === 1) {
      focusWindow(host)
      await clickChatNotification()
      await until('notification click focuses the independent chat window', () => floating.isFocused())
      console.log('Notification clicks selected the owning tab and focused its independent window')
      await checkPreview('Boolean(window.open("/preview.html", "_blank"))', preview => preview.getURL() === office + '/document')
      await contents.executeJavaScript('mxchatMin.frame.controlWindow("close")')
    } else if (i === 0) {
      const [strip] = localStrips(floating)
      assert.ok(strip)
      await closeFromStrip(floating, strip, 'independent chat closes from its title bar')
    } else {
      floating.close()
    }
    await until('same view restored to original browser tab', async () =>
      (await selected()) === id && host.contentView.children.includes(view) && !api.floatingViews.has(id))
    assert.equal(api.getView(id).webContents, contents)
  }
  assert.equal(await contents.executeJavaScript('window.chatState'), 314)

  // Closing the sidebar tab is different: it destroys the view. Delayed focus/bounds
  // messages for that id must not trigger a main-process error dialog.
  const tabSelector = `[data-tab="${id}"]`
  const staleMicRequests = Array.from({ length: 4 }, (_, index) => ({
    permissionId: index + 1, tabId: id, permission: 'media', details: { mediaTypes: ['audio'] }, granted: true
  }))
  chrome.send('updatePermissions', staleMicRequests)
  await delay(50)
  assert.equal(await chrome.executeJavaScript(`document.querySelectorAll(${JSON.stringify(tabSelector + ' .permission-request-icon')}).length`), 0)
  const sidebarCapture = process.env.MXCHAT_WINDOW_TEST_SCREENSHOTS
  const crop = { x: 0, y: 0, width: 190, height: 195 }
  chrome.sendInputEvent({ type: 'mouseMove', x: 160, y: 22 })
  await delay(75)
  const tabBefore = await chrome.executeJavaScript(`(() => {
    document.body.classList.add('tab-sidebar-collapsed')
    const tab = document.querySelector(${JSON.stringify(tabSelector)})
    document.activeElement.blur()
    const icon = tab.querySelector('.tab-site-icon').getBoundingClientRect().toJSON()
    const close = tab.querySelector('.tab-close-button').getBoundingClientRect().toJSON()
    return { icon, close, hover: tab.matches(':hover'), touch: matchMedia('(hover: none)').matches }
  })()`)
  if (!tabBefore.hover && !tabBefore.touch) assert.equal(tabBefore.close.width, 0, 'Close badge visible at rest')
  if (sidebarCapture) {
    await delay(180)
    writeFileSync(path.join(sidebarCapture, 'sidebar-idle.png'), (await chrome.capturePage(crop)).toPNG())
  }
  const tabFocused = await chrome.executeJavaScript(`(() => {
    const tab = document.querySelector(${JSON.stringify(tabSelector)})
    tab.focus()
    const icon = tab.querySelector('.tab-site-icon').getBoundingClientRect().toJSON()
    const button = tab.querySelector('.tab-close-button')
    return { icon, close: button.getBoundingClientRect().toJSON(), svg: !!button.querySelector('svg') }
  })()`)
  assert.deepEqual(tabFocused.icon, tabBefore.icon, 'Close badge shifted the favicon')
  assert.ok(tabFocused.close.width > 0 && tabFocused.close.x < tabFocused.icon.x &&
    tabFocused.close.y < tabFocused.icon.y && tabFocused.svg, JSON.stringify(tabFocused))
  if (sidebarCapture) {
    await delay(180)
    writeFileSync(path.join(sidebarCapture, 'sidebar-close.png'), (await chrome.capturePage(crop)).toPNG())
  }
  await chrome.executeJavaScript(`document.querySelector(${JSON.stringify(tabSelector + ' .tab-close-button')}).click()`)
  await until('tab and view destroyed', () => !api.getView(id) && contents.isDestroyed())
  await chrome.executeJavaScript(`(() => {
    for (let i = 0; i < 20; i++) {
      ipc.send('focusView', ${JSON.stringify(id)})
      ipc.send('setView', { id: ${JSON.stringify(id)}, bounds: { x: 0, y: 0, width: 500, height: 500 }, focus: true })
    }
  })()`)
  await delay(300)
  chrome.send('addTab', { url: site })
  await until('trusted chat still open during app quit', async () => {
    const tab = await selected()
    const active = api.getView(tab)?.webContents
    return active?.getURL() === site + '/' && await active.executeJavaScript('!!window.mxchatMin')
  })
  app.once('will-quit', () => {
    console.log('Passed: office and tool titles, preview focus and OCR fitting, stable active/inactive frames, permission prompts and reattachment')
  })
  app.quit()
}

app.whenReady().then(run).catch(fail)
