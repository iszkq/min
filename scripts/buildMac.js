const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const { Arch } = require('electron-builder')
const { bundleModels } = require('./bundleMxchatModels.js')
const { ocrBundle } = require('./mxchatOcrBundle.js')
const createPackage = require('./createPackage.js')
const { productName, version } = require('../package.json')

async function main () {
  const target = process.argv.includes('--platform=arm64') ? 'arm64' : 'x64'
  if (process.platform !== 'darwin' || process.arch !== target) {
    throw Error('请在对应架构的 macOS 和 Node.js 环境构建：' + target)
  }
  const modelBundle = await fs.mkdtemp(path.join(os.tmpdir(), 'mxchat-model-bundle-'))
  const installer = await fs.mkdtemp(path.join(os.tmpdir(), 'mxchat-dmg-'))
  try {
    await bundleModels(modelBundle)
    const ocr = ocrBundle('darwin', target)
    if (!ocr) throw Error('请设置 MXCHAT_OCR_BUNDLE')
    const identity = process.env.MXCHAT_MAC_SIGN_IDENTITY || null
    const packagePath = await createPackage('mac', {
      arch: Arch[target], modelBundle, ocrBundle: ocr, macIdentity: identity
    })
    const name = productName + '.app'
    const application = path.resolve(packagePath, name)
    const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' })
    if (!identity) run('codesign', ['--force', '--deep', '--sign', '-', application])
    run('codesign', ['--verify', '--deep', '--strict', application])
    if (process.env.MXCHAT_RELEASE_FIXTURES) {
      execFileSync(path.join(application, 'Contents', 'MacOS', productName), [
        path.resolve(__dirname, 'checkMxchatPackage.cjs'), path.join(application, 'Contents', 'Resources'),
        path.resolve(process.env.MXCHAT_RELEASE_FIXTURES)
      ], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    }
    await fs.symlink('/Applications', path.join(installer, 'Applications'))
    run('ditto', [application, path.join(installer, name)])
    await fs.copyFile('MXCHAT.md', path.join(installer, '开始使用.md'))
    const filename = path.resolve('dist/app', 'mxchat-min-' + version + '-mac-' + target + '.dmg')
    run('hdiutil', ['create', '-ov', '-volname', productName, '-srcfolder', installer, '-fs', 'HFS+', '-format', 'UDZO', filename])
    run('hdiutil', ['verify', filename])
    console.log(filename)
  } finally {
    await fs.rm(installer, { recursive: true, force: true })
    await fs.rm(modelBundle, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
