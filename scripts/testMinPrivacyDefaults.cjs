const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { applicationPatterns, privateName } = require('./releaseContent.js')

function runModule (file, initial) {
  const values = new Map(Object.entries(initial))
  const callbacks = new Map()
  const scheduled = []
  const requests = []
  const storage = new Map([['availableUpdate', '{}']])
  const settings = {
    get: key => values.get(key),
    set (key, value) {
      values.set(key, value)
      callbacks.get(key)?.(value)
    },
    listen (key, callback) {
      callbacks.set(key, callback)
      callback(values.get(key))
    }
  }
  const context = {
    require (name) {
      if (name.endsWith('/settings.js')) return settings
      if (name.endsWith('/searchbarPlugins.js')) return { register () {} }
      if (name.endsWith('/compareVersions.js')) return () => 0
      throw Error('Unexpected module: ' + name)
    },
    localStorage: {
      getItem: key => storage.get(key),
      removeItem: key => storage.delete(key),
      setItem: (key, value) => storage.set(key, value)
    },
    module: {},
    navigator: { language: 'zh-CN' },
    window: { globalArgs: {} },
    document: { body: { classList: { contains: () => true } } },
    process,
    fetch: (url, options) => {
      requests.push({ url, options })
      return Promise.resolve({ json: async () => ({}) })
    },
    setTimeout: callback => scheduled.push(callback),
    setInterval: () => {},
    console: { info () {}, warn () {} }
  }
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8'), context, { filename: file })
  context.module.exports.initialize()
  for (const callback of scheduled) callback()
  return { values, requests, storage, stats: context.module.exports }
}

const freshUpdates = runModule('js/searchbar/updateNotifications.js', {})
assert.equal(freshUpdates.requests.length, 0)
assert.equal(freshUpdates.storage.has('availableUpdate'), false)
assert.equal(runModule('js/searchbar/updateNotifications.js', { updateNotificationsEnabled: true }).requests[0].options.credentials, 'omit')

const freshStats = runModule('js/statistics.js', { clientID: 'old-fixture-id', installTime: 1, usageData: { old: true } })
freshStats.stats.incrementValue('fixture')
assert.equal(freshStats.requests.length, 0)
for (const key of ['clientID', 'installTime', 'usageData']) assert.equal(freshStats.values.get(key), undefined)
assert.equal(freshStats.stats.getValue('fixture'), undefined)
assert.equal(runModule('js/statistics.js', { collectUsageStats: true }).requests[0].options.credentials, 'omit')

for (const name of ['.env.local', 'Client.PFX', 'User Data', 'Cookies', 'mxchat-office-documents', '.npmrc']) assert.ok(privateName.test(name))
for (const name of ['package.json', 'bundle.js', 'mxchat-portable']) assert.equal(privateName.test(name), false)
assert.ok(applicationPatterns.includes('mxchat-runtime/**/*'))
assert.ok(!applicationPatterns.includes('**/*'))
console.log('Privacy defaults and package exclusions passed')
