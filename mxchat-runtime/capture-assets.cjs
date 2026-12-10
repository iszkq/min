const { session, net } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const scheme = 'mxchat-capture'
const native = path.join(__dirname, 'native')
const fixedFiles = new Map([
  ...['capture.html', 'capture.css', 'capture.js', 'capture-emoji.js', 'capture-stitch.js',
    'capture-motion-core.js', 'capture-motion-client.js', 'capture-motion-worker.js',
    'capture-reference-icons.js', 'tokens.css', 'pin.html', 'pin.css', 'pin.js'].map(name => ['/' + name, path.join(native, name)]),
  ['/opencv.js', require.resolve('@techstark/opencv-js/dist/opencv.js')]
])

let assetSession
function captureAssets () {
  if (!assetSession) {
    assetSession = session.fromPartition('mxchat-capture-assets')
    assetSession.protocol.handle(scheme, async request => {
      const url = new URL(request.url)
      const file = url.host === 'app' && request.method === 'GET' && fixedFiles.get(url.pathname)
      if (!file) return new Response('Not found', {status:404})
      const response = await net.fetch(pathToFileURL(file).href)
      const contentType = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'
      return new Response(response.body, {status:response.status,headers:{'Content-Type':contentType,'X-Content-Type-Options':'nosniff'}})
    })
  }
  return {
    webSession: assetSession,
    loadPage: (window, name) => window.loadURL(scheme + '://app/' + name)
  }
}

module.exports = { captureAssets }
