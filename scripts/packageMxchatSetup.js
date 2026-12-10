const path = require('node:path')
const { cpSync, existsSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { build, Platform, Arch } = require('electron-builder')
const { privateName } = require('./releaseContent.js')
const { ocrBundle } = require('./mxchatOcrBundle.js')

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('请在 64 位 Windows 构建安装程序')
const basic = process.argv.includes('--basic')
const main = path.resolve('dist/app', basic ? 'min-win-x64' : 'min-win-x64-offline-ocr')
if (!existsSync(path.join(main, 'Min.exe'))) throw Error('请先构建对应的 Windows 便携包')
if (!basic && !existsSync(path.join(main, 'resources', 'mxchat-models', 'offline-dictation', 'active.json'))) {
  throw Error('请先打包含语音和 OCR 的 Windows 便携包')
}
if (!basic) ocrBundle('win32', 'x64', path.join(main, 'resources', 'mxchat-ocr'))

async function buildSetup () {
  const staging = mkdtempSync(path.join(tmpdir(), 'mxchat-setup-'))
  const marker = path.join(main, 'resources', 'mxchat-portable')
  try {
    // Never package local browser data or put the installed app in portable mode.
    cpSync(main, staging, { recursive: true, filter: source => source !== marker && !privateName.test(path.basename(source)) })
    await build({
      publish: 'never',
      prepackaged: staging,
      targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
      config: {
        appId: 'com.mxchat.min',
        directories: { output: 'dist/app/setup' },
        artifactName: basic ? 'min-windows-x64-basic-setup.exe' : 'min-windows-x64-setup.exe',
        win: { icon: 'icons/icon256.ico' },
        nsis: {
          oneClick: false,
          perMachine: false,
          allowToChangeInstallationDirectory: true,
          installerIcon: 'icons/icon256.ico',
          uninstallerIcon: 'icons/icon256.ico'
        }
      }
    })
  } finally {
    rmSync(staging, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
  }
}

buildSetup().catch(error => { console.error(error.message); process.exitCode = 1 })
