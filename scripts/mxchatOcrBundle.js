const fs = require('node:fs')
const path = require('node:path')

function ocrBundle (platform = process.platform, arch = process.arch, input = process.env.MXCHAT_OCR_BUNDLE) {
  if (!input) return null
  const directory = path.resolve(input)
  const models = path.join(directory, 'models')
  const entry = JSON.parse(fs.readFileSync(path.join(models, 'models.json'), 'utf8'))
  const executable = path.join(directory, platform === 'win32' ? 'mxchat-ocr.exe' : 'mxchat-ocr')
  if (entry.platform !== platform || entry.arch !== arch || !fs.statSync(executable).isFile()) {
    throw Error('OCR 运行包与目标平台不匹配：' + platform + ' ' + arch)
  }
  const names = {
    Det: /^ch_PP-OCRv5_(?:server|mobile)_det\.onnx$/,
    Rec: /^ch_PP-OCRv5_rec_(?:server|mobile)_infer\.onnx$/
  }
  const profiles = [entry]
  const hasHighQuality = platform === 'win32' || (platform === 'darwin' && arch === 'arm64')
  if (hasHighQuality || entry.fast) profiles.push(entry.fast)
  for (const profile of profiles) {
    for (const task of ['Det', 'Rec']) {
      const name = profile?.[task]?.name
      if (!names[task].test(name || '') ||
          (profile !== entry && (profile[task].size !== 'mobile' || !name.includes('_mobile_'))) ||
          !fs.statSync(path.join(models, name), { throwIfNoEntry: false })?.isFile()) {
        throw Error('PP-OCRv5 运行包缺少 ' + (profile === entry ? '' : '轻量 ') + task + ' 模型')
      }
    }
  }
  return directory
}

module.exports = { ocrBundle }
