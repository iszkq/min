// Installation media must contain application files, never a browser profile.
const appFiles = ['package.json', 'LICENSE.txt', 'index.html', 'main.build.js']
const appDirectories = ['css', 'ext', 'icons', 'js', 'pages', 'reader', 'mxchat-runtime', 'dist']
const privateNames = [
  'User Data', 'mxchat Min', 'mxchat Min-portable', 'mxchat-sessions',
  'mxchat-office-documents', 'Partitions', 'Local Storage', 'Session Storage',
  'IndexedDB', 'Crashpad', 'Cookies', 'Login Data', 'Local State', 'settings.json',
  '.git', '.npmrc', '.env', '.env.*', '.dev.vars', '.dev.vars.*',
  '*.pfx', '*.p12', '*.key'
]
const privateName = /^(?:user data|mxchat min(?:-portable)?|mxchat-sessions|mxchat-office-documents|partitions|local storage|session storage|indexeddb|crashpad|cookies|login data|local state|settings\.json|\.git|\.npmrc|\.env(?:\..*)?|\.dev\.vars(?:\..*)?|.+\.(?:pfx|p12|key))$/i
const applicationPatterns = [
  ...appFiles,
  ...appDirectories.map(name => name + '/**/*'),
  ...privateNames.flatMap(name => ['!**/' + name, '!**/' + name + '/**/*'])
]
module.exports = { appFiles, appDirectories, applicationPatterns, privateName }
