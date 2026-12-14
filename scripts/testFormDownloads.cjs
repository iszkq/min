// Run with Electron after npm run build. Only localhost and a disposable profile are used.
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { createServer } = require('node:http')
const Module = require('node:module')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { app } = require('electron')

const root = path.resolve(__dirname, '..')
const profile = mkdtempSync(path.join(tmpdir(), 'min-form-download-'))
process.env.MXCHAT_MIN_DEV_PROFILE = profile
process.on('exit', () => { try { rmSync(profile, { recursive: true, force: true }) } catch {} })
const fail = error => { console.error(error); app.exit(1) }
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
setTimeout(() => fail(Error('Download smoke test timed out')), 30000).unref()

const filename = path.join(root, 'main.build.js')
const browser = new Module(filename, module)
browser.filename = filename
browser.paths = Module._nodeModulePaths(root)
browser._compile(readFileSync(filename, 'utf8') +
  '\nmodule.exports = { windows, getWindowWebContents, getView, keepFormNavigation };', filename)
const { windows, getWindowWebContents, getView, keepFormNavigation } = browser.exports

async function until (label, check) {
  for (let i = 0; i < 160; i++) {
    const result = await check()
    if (result) return result
    await delay(50)
  }
  throw Error('Timed out: ' + label)
}

async function run () {
  assert.equal(keepFormNavigation('https://tally.so/', { url: 'https://api.tally.so/opaque' }), true)
  assert.equal(keepFormNavigation('https://www.tally.so/', { url: 'about:blank' }), true)
  assert.equal(keepFormNavigation('https://example.com/', { url: 'about:blank' }), false)
  for (const url of ['https://nottally.so/', 'https://tally.so.example/', 'http://api.tally.so/', 'file:///export']) {
    assert.equal(keepFormNavigation('https://tally.so/', { url }), false)
  }

  assert.equal(keepFormNavigation('https://tally.so/', { url: 'https://storage.tally.so/report' }), true)
  assert.equal(keepFormNavigation('https://nottally.so/', { url: 'https://tally.so/report' }), false)

  const csv = 'form,count\nexample,1\n'
  const requests = []
  const server = createServer(async (req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'form=fixture; SameSite=Strict' })
      return res.end('<form method="POST" action="/submit" target="_blank"><input name="format" value="csv"></form>')
    }
    if (req.url === '/submit' || req.url === '/export') {
      let body = ''
      for await (const chunk of req) body += chunk
      requests.push([req.method, req.url, body])
      assert.equal(req.headers.cookie, 'form=fixture')
      assert.equal(req.headers.referer, site + '/')
      return res.writeHead(req.url === '/submit' ? 303 : 302, { Location: '/redirect' }).end()
    }
    if (req.url === '/redirect') return res.writeHead(302, { Location: '/file' }).end()
    if (req.url === '/file') {
      assert.equal(req.headers.cookie, 'form=fixture')
      return res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="form.csv"' }).end(csv)
    }
    if (req.url === '/export/page') {
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<a href="/file" download>Save</a>')
    }
    if (req.url === '/ordinary') {
      assert.equal(req.headers.cookie, undefined)
      return res.end('Ordinary tab')
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const site = 'http://127.0.0.1:' + server.address().port
  const chrome = getWindowWebContents(windows.getCurrent())
  const selected = () => chrome.executeJavaScript('tabs.getSelected()')
  const count = () => chrome.executeJavaScript('tabs.count()')
  await until('browser ready', () => chrome.executeJavaScript('Boolean(window.tabs?.getSelected())'))
  chrome.send('addTab', { url: site })
  const id = await until('form loaded', async () => {
    const tab = await selected()
    return getView(tab)?.webContents.getURL() === site + '/' && tab
  })
  const opener = getView(id).webContents
  const initialCount = await count()
  async function download (action, name, source = opener, cancel = false) {
    const originalURL = opener.getURL()
    const destination = path.join(profile, name)
    let done
    opener.session.once('will-download', (_, item, contents) => {
      assert.notEqual(contents, opener)
      assert.equal(item.getFilename(), 'form.csv')
      item.setSavePath(destination)
      item.once('done', (_, state) => { done = state })
      if (cancel) item.cancel()
    })
    await source.executeJavaScript(action, true)
    await until('redirected ' + name, () => done)
    assert.equal(done, cancel ? 'cancelled' : 'completed')
    if (!cancel) {
      assert.equal(readFileSync(destination, 'utf8'), csv)
      await until('file visible in the download bar', () => chrome.executeJavaScript(
        '[...document.querySelectorAll(".download-item.completed .download-title")].some(el => el.textContent === ' + JSON.stringify(name) + ')'))
    }
    if (source === opener) await until('empty tab closed', async () => await selected() === id && await count() === initialCount)
    assert.equal(opener.getURL(), originalURL)
  }
  await download('document.forms[0].submit()', 'post.csv')
  await download('window.open("/export", "_blank"); true', 'get.csv')
  assert.deepEqual(requests, [['POST', '/submit', 'format=csv'], ['GET', '/export', '']])
  await download('window.open("/export", "_blank"); true', 'cancel.csv', opener, true)
  await opener.executeJavaScript('window.open("/export/page", "_blank"); true', true)
  const page = await until('HTML export page loaded', async () => {
    const tab = await selected()
    return getView(tab)?.webContents.getURL() === site + '/export/page' && tab
  })
  await download('document.querySelector("a").click()', 'page.csv', getView(page).webContents)
  assert.equal(await selected(), page, 'download must not close a committed HTML page')
  chrome.send('mxchat-close-tab', page)
  await until('back on the form', async () => await selected() === id)
  // Tally sometimes fills a blank popup only after the export is ready.
  // Both HTTPS responses are served from memory, never over the network.
  opener.session.protocol.handle('https', request => {
    if (request.url === 'https://tally.so/local') {
      return new global.Response('<title>Fixture</title>', { headers: { 'Content-Type': 'text/html' } })
    }
    if (request.url === 'https://api.tally.so/opaque') {
      return new global.Response(csv, { headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="form.csv"' } })
    }
    return new global.Response('not found', { status: 404 })
  })
  await opener.loadURL('https://tally.so/local')
  await download('const popup = window.open("", "_blank"); setTimeout(() => { popup.location = "https://api.tally.so/opaque" }, 100); true', 'blank.csv')
  await opener.loadURL(site + '/')
  opener.session.protocol.unhandle('https')

  await opener.executeJavaScript('window.open("/ordinary", "_blank"); true', true)
  const ordinary = await until('ordinary page loaded', async () => {
    const child = getView(await selected())?.webContents
    return child?.getURL() === site + '/ordinary' && child
  })
  assert.notEqual(ordinary.session, opener.session)
  console.log('Tally blank popup, POST/GET redirects, cancellation, tab cleanup, HTML and private-tab isolation passed')
  server.close()
  app.exit(0)
}

app.whenReady().then(() => until('host', () => windows.getCurrent())).then(run).catch(fail)
