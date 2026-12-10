const { systemPreferences } = require('electron')

let macPrompt

async function microphoneAllowedBySystem () {
  if (!['win32', 'darwin'].includes(process.platform)) return true
  const status = systemPreferences.getMediaAccessStatus('microphone')
  if (status === 'denied' || status === 'restricted') return false
  if (process.platform === 'darwin' && status === 'not-determined') {
    if (!macPrompt) macPrompt = systemPreferences.askForMediaAccess('microphone').finally(() => { macPrompt = null })
    return macPrompt
  }
  return true
}

module.exports = { microphoneAllowedBySystem }
