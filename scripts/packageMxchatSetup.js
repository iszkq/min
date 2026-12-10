const path = require('node:path')
const { build, Platform, Arch } = require('electron-builder')
const { existsSync } = require('node:fs')

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('请在 64 位 Windows 构建安装程序')
const main = path.resolve('dist/app', 'mxchat-min-win-x64-offline-ocr')
if (!existsSync(path.join(main, 'resources', 'mxchat-models', 'offline-dictation', 'active.json'))) {
  throw Error('请先打包含语音和 OCR 的 Windows 便携包')
}

build({
  publish: 'never',
  prepackaged: main,
  targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
  config: {
    appId: 'com.mxchat.min',
    directories: { output: 'dist/app/setup' },
    artifactName: 'mxchat-min-windows-x64-setup.exe',
    win: { icon: 'icons/icon256.ico' },
    nsis: { oneClick: false, perMachine: false }
  }
}).catch(error => { console.error(error.message); process.exitCode = 1 })
