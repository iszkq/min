const settings = require('util/settings/settings.js')

const statistics = {
  envGetters: [],
  registerGetter: function (key, fn) {
    statistics.envGetters.push({ key, fn })
  },
  usageDataCache: {},
  getValue: function (key) {
    return statistics.usageDataCache[key]
  },
  setValue: function (key, value) {
    statistics.usageDataCache[key] = value
  },
  incrementValue: function (key, value) {
    if (settings.get('collectUsageStats') !== true) return
    if (statistics.usageDataCache[key]) {
      statistics.usageDataCache[key]++
    } else {
      statistics.usageDataCache[key] = 1
    }
  },
  upload: function () {
    if (settings.get('collectUsageStats') !== true) {
      return
    }

    //avoid duplicate uploads when multiple windows are open
    if (!document.body.classList.contains('focused')) {
      return
    }

    var usageData = Object.assign({}, statistics.usageDataCache || {})

    // avoid uploading more than a week's worth of old data, in the case that uploads fail indefinitely
    if (usageData.created && (Date.now() - usageData.created) > (7 * 24 * 60 * 60 * 1000)) {
      usageData = {}
      statistics.usageDataCache = {
        created: Date.now()
      }
    }

    statistics.envGetters.forEach(function (getter) {
      try {
        usageData[getter.key] = getter.fn()
      } catch (e) {
        console.warn(e)
      }
    })

    fetch('https://services.minbrowser.org/stats/v1/collect', {
      method: 'post',
      credentials: 'omit',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        clientID: settings.get('clientID'),
        installTime: settings.get('installTime'),
        os: process.platform,
        lang: navigator.language,
        appVersion: window.globalArgs['app-version'],
        appName: window.globalArgs['app-name'],
        isDev: 'development-mode' in window.globalArgs,
        usageData: usageData
      })
    })
      .then(function () {
        statistics.usageDataCache = {
          created: Date.now()
        }
        if (settings.get('collectUsageStats') === true) settings.set('usageData', null)
      })
      .catch(e => console.warn('failed to send usage statistics', e))
  },
  initialize: function () {
    setTimeout(statistics.upload, 10000)
    setInterval(statistics.upload, 24 * 60 * 60 * 1000)

    statistics.usageDataCache = settings.get('collectUsageStats') === true && settings.get('usageData') || { created: Date.now() }

    setInterval(function () {
      if (settings.get('collectUsageStats') === true) settings.set('usageData', statistics.usageDataCache)
    }, 60000)

    settings.listen('collectUsageStats', function (value) {
      if (value !== true) {
        statistics.usageDataCache = { created: Date.now() }
        for (const key of ['clientID', 'installTime', 'usageData']) {
          if (settings.get(key) !== undefined) settings.set(key, undefined)
        }
        return
      }
      if (!settings.get('clientID')) settings.set('clientID', Math.random().toString().slice(2))
      if (!settings.get('installTime')) {
        // Round opt-in time to the nearest hour to reduce uniqueness.
        const roundingFactor = 60 * 60 * 1000
        settings.set('installTime', Math.floor(Date.now() / roundingFactor) * roundingFactor)
      }
    })

    statistics.registerGetter('contentTypeFilters', function () {
      return (settings.get('filtering') || {}).contentTypes
    })
  }
}

module.exports = statistics
