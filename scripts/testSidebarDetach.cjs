// Run with Electron after building. Uses an isolated profile and a local page.
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { createServer } = require('node:http')
const Module = require('node:module')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { app } = require('electron')

const root = path.resolve(__dirname, '..')
const profile = mkdtempSync(path.join(tmpdir(), 'min-detach-test-'))
process.env.MXCHAT_MIN_DEV_PROFILE = profile
process.on('exit', () => { try { rmSync(profile, { recursive: true, force: true }) } catch {} })
const fail = error => { console.error(error); app.exit(1) }
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
setTimeout(() => fail(Error('Sidebar detach test timed out')), 30000).unref()

const filename = path.join(root, 'main.build.js')
const browser = new Module(filename, module)
browser.filename = filename
browser.paths = Module._nodeModulePaths(root)
browser._compile(readFileSync(filename, 'utf8') + '\nmodule.exports = { windows, getWindowWebContents, getView };', filename)
const api = browser.exports

async function until (label, check) {
  for (let i = 0; i < 150; i++) {
    const result = await check()
    if (result) return result
    await delay(50)
  }
  throw Error('Timed out: ' + label)
}

async function run () {
  const server = createServer((req, res) => res.end('<title>Detach fixture</title>fixture'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/`
  const host = api.windows.getCurrent()
  const chrome = api.getWindowWebContents(host)
  await until('browser ready', () => chrome.executeJavaScript('Boolean(window.tabs?.getSelected())'))
  chrome.send('addTab', { url })
  const id = await until('page loaded', async () => {
    const id = await chrome.executeJavaScript('tabs.getSelected()')
    return api.getView(id)?.webContents.getURL() === url && id
  })
  const view = api.getView(id)
  await view.webContents.executeJavaScript('window.testState = 314')
  const pos = await chrome.executeJavaScript(`(() => {
    const r = document.querySelector('[data-tab="${id}"]').getBoundingClientRect()
    const s = document.querySelector('#tab-sidebar').getBoundingClientRect()
    return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2), endX: Math.round(s.right + 90) }
  })()`)
  chrome.sendInputEvent({ type: 'mouseDown', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
  chrome.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y + 15, button: 'left' })
  await delay(150)
  chrome.sendInputEvent({ type: 'mouseMove', x: pos.endX, y: pos.y + 15, button: 'left' })
  chrome.sendInputEvent({ type: 'mouseUp', x: pos.endX, y: pos.y + 15, button: 'left', clickCount: 1 })
  const detached = await until('independent window', () => api.windows.getAll().find(win => win !== host))
  const newChrome = api.getWindowWebContents(detached)
  await until('tab transferred', () => newChrome.executeJavaScript(`window.tabs && tabs.getSelected() === ${JSON.stringify(id)}`))
  assert.equal(await chrome.executeJavaScript(`tabs.has(${JSON.stringify(id)})`), false)
  assert.equal(api.getView(id), view)
  assert.equal(await view.webContents.executeJavaScript('window.testState'), 314)
  detached.close()
  await until('tab truly closed', () => !api.getView(id))
  assert.equal(await chrome.executeJavaScript(`Boolean(tasks.getTaskContainingTab(${JSON.stringify(id)}))`), false)
  console.log('Sidebar drag moved the existing page to an independent window and closed it permanently')
  server.close()
  app.exit(0)
}
app.whenReady().then(() => until('host window', () => api.windows.getCurrent())).then(run).catch(fail)
