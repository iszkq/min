const { createWindowsOcr } = require('./windows-ocr.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const windowsOcr = createWindowsOcr(path.join(__dirname, 'ocr.ps1'));
const models = {
  streaming: ['offline-dictation', ['encoder', 'decoder', 'joiner', 'tokens']],
  sensevoice: ['offline-transcription', ['model', 'tokens']],
};

async function readJson(file) {
  const stats = await fs.stat(file);
  if (!stats.isFile() || stats.size > 65536) throw Error('无效模型清单');
  return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
}

async function validateModel(directory, kind) {
  const [, keys] = models[kind];
  const manifest = await readJson(path.join(directory, 'mxchat-tool.json'));
  if (manifest.kind !== kind) throw Error('语音模型类型不匹配');
  for (const key of keys) {
    const file = manifest[key];
    if (typeof file !== 'string' || !file.endsWith(key === 'tokens' ? '.txt' : '.onnx') || /[:\\]/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..')) throw Error('无效模型路径');
    const resolved = await fs.realpath(path.join(directory, file));
    const stats = await fs.stat(resolved);
    if (path.relative(directory, resolved) !== file.split('/').join(path.sep) || !stats.isFile() || !stats.size) throw Error('无效模型文件');
  }
  return manifest;
}

function installedModels(root) {
  return { async active(kind) {
    const [id] = models[kind];
    const base = path.join(root, id);
    for (const recordFile of ['active.json', 'active.backup.json']) {
      try {
        const record = await readJson(path.join(base, recordFile));
        if (record.id !== id || record.kind !== kind || !/^[a-f0-9]{64}$/.test(record.checksum)) continue;
        const directory = await fs.realpath(path.join(base, record.checksum));
        if (path.relative(await fs.realpath(root), directory) !== path.join(id, record.checksum)) continue;
        const manifest = await validateModel(directory, kind);
        return { directory, manifest, checksum: record.checksum };
      } catch { /* Try the previous installed version. */ }
    }
    return null;
  } };
}

function validatePng(bytes) {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(png) || bytes.toString('ascii', 12, 16) !== 'IHDR') throw Error('需要 PNG 图片');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width * height > 48 * 1024 * 1024) throw Error('图片超过 4800 万像素');
}

async function recognizeImage(bytes, { directory, signal }) {
  validatePng(bytes);
  const file = path.join(directory, `${randomUUID()}.png`);
  try {
    await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
    const text = await windowsOcr.recognize(file, signal);
    return { text, engineLabel: 'Windows OCR' };
  } finally {
    await fs.rm(file, { force: true }).catch(() => {});
  }
}

function modelLocations() {
  const os = require('node:os');
  if (process.platform === 'darwin') {
    const support = path.join(os.homedir(), 'Library', 'Application Support');
    return { desktop: path.join(support, 'mxchat', 'tool-packs'), helper: path.join(support, 'mxchat-local-helper', 'tool-packs') };
  }
  const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return { desktop: path.join(roaming, 'mxchat', 'tool-packs'), helper: path.join(local, 'mxchat-local-helper', 'tool-packs'), sessions: path.join(local, 'mxchat-local-helper', 'sessions') };
}

function modelStore(bundled) {
  const { desktop, helper } = modelLocations();
  const stores = [desktop, helper, bundled].filter(Boolean).map(installedModels);
  return { async active(kind) {
    for (const store of stores) {
      const pack = await store.active(kind);
      if (pack) return pack;
    }
    return null;
  } };
}

module.exports = { installedModels, recognizeImage, windowsOcr, validatePng, validateModel, modelLocations, modelStore };
