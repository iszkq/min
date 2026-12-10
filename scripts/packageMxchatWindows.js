const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { bundleModels } = require('./bundleMxchatModels.js')
const { ocrBundle } = require('./mxchatOcrBundle.js')
const setWindowsExeResources = require('./windowsExeResources.js')
const { productName } = require('../package.json')
const { appFiles, appDirectories, privateName } = require('./releaseContent.js')
const shareable = source => !privateName.test(path.basename(source))

const root = path.resolve(__dirname, '..')
const executable = require('electron')
const buildRoot = path.join(root, 'dist', 'app')
const includeModels = process.argv.includes('--with-models')
const ocr = ocrBundle('win32', 'x64')
if (process.argv.includes('--with-ocr') && !ocr) throw Error('缺少 PP-OCRv5 运行包，请先构建并设置 MXCHAT_OCR_BUNDLE')
const suffix = includeModels ? ocr ? '-offline-ocr' : '-offline' : ''
const customOutput = process.argv.find(value => value.startsWith('--output='))?.slice('--output='.length)
const output = customOutput ? path.resolve(root, customOutput) : path.join(buildRoot, 'min-win-x64' + suffix)
const resources = path.join(output, 'resources', 'app')
const portableExecutable = path.join(output, productName + '.exe')

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('此命令需要 64 位 Windows')
if (fs.existsSync(output)) throw Error('已存在打包目录，请将上一次的打包目录移开后重试')

const list = spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm.cmd ls --omit=dev --all --parseable'], { cwd: root, encoding: 'utf8' })
if (list.status !== 0) throw Error(list.stderr || '无法枚举生产依赖')

fs.mkdirSync(buildRoot, { recursive: true })
fs.cpSync(path.dirname(executable), output, { recursive: true })
fs.renameSync(path.join(output, path.basename(executable)), portableExecutable)
fs.mkdirSync(resources, { recursive: true })
// The installer stages the same payload without this marker.
fs.writeFileSync(path.join(output, 'resources', 'mxchat-portable'), '')
fs.copyFileSync(path.join(root, 'MXCHAT.md'), path.join(output, '开始使用.md'))

for (const name of [...appFiles, ...appDirectories.filter(name => name !== 'dist')]) {
  fs.cpSync(path.join(root, name), path.join(resources, name), { recursive: true, filter: shareable })
}
const built = path.join(root, 'dist')
fs.mkdirSync(path.join(resources, 'dist'))
for (const name of fs.readdirSync(built).filter(name => name !== 'app')) {
  fs.cpSync(path.join(built, name), path.join(resources, 'dist', name), { recursive: true, filter: shareable })
}

const modules = path.join(root, 'node_modules')
for (const directory of new Set(list.stdout.split(/\r?\n/).filter(Boolean))) {
  const relative = path.relative(modules, directory)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue
  fs.cpSync(directory, path.join(resources, 'node_modules', relative), {
    recursive: true, dereference: true,
    filter: source => source === directory || (path.basename(source) !== 'node_modules' && shareable(source))
  })
}

async function finish () {
  await setWindowsExeResources(portableExecutable)
  if (includeModels) await bundleModels(path.join(output, 'resources', 'mxchat-models'))
  if (ocr) fs.cpSync(ocr, path.join(output, 'resources', 'mxchat-ocr'), { recursive: true, verbatimSymlinks: true })
  console.log(portableExecutable)
}

finish().catch(error => { console.error(error.message); process.exitCode = 1 })
