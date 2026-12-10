const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const yauzl = require('yauzl');
const { modelLocations, modelStore, validateModel } = require('./windows.cjs');

const MiB = 1024 * 1024;
const official = [
  { id: 'offline-dictation', kind: 'streaming', name: 'Zipformer', checksum: '59eb56a4df4cf7a2d26faf2b166d2b8721f448e728006e8a1988393b5e84b8c2' },
  { id: 'offline-transcription', kind: 'sensevoice', name: 'SenseVoice', checksum: '72010b90a25c3343c1d8793d159467933ba4017a0cc08b8453a185392e876ae4' },
];

async function download(source, target, checksum) {
  const url = new URL(source);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('无效的模型下载地址');
  const response = await fetch(url, { signal: AbortSignal.timeout(600000) });
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:' || Number(response.headers.get('Content-Length')) > 240 * MiB) throw Error('模型下载失败或文件过大');
  const hash = createHash('sha256');
  let size = 0;
  const verify = new Transform({ transform(chunk, encoding, done) {
    size += chunk.length;
    if (size > 240 * MiB) return done(Error('模型压缩包超过大小限制'));
    hash.update(chunk); done(null, chunk);
  } });
  await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(target, { flags: 'wx' }));
  if (hash.digest('hex') !== checksum) throw Error('模型校验失败');
}

function extract(archive, directory) {
  return new Promise((resolve, reject) => yauzl.open(archive, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error);
    const seen = new Set();
    let size = 0;
    function fail(error) { zip.close(); reject(error); }
    zip.on('error', fail);
    zip.on('end', resolve);
    zip.on('entry', entry => {
      const name = entry.fileName.replace(/\/$/, ''), parts = name.split('/');
      size += entry.uncompressedSize;
      if (size > 512 * MiB || seen.size >= 128 || parts.some(part => !part || part === '.' || part === '..' || /[:\\?*"<>|]/.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) || seen.has(name.toLowerCase())) return fail(Error('模型压缩包结构无效'));
      seen.add(name.toLowerCase());
      const target = path.join(directory, ...parts);
      (async () => {
        if (entry.fileName.endsWith('/')) { await fs.mkdir(target, { recursive: true }); return; }
        if (!/\.(?:onnx|txt|json|md)$/i.test(name) && !/(?:^|\/)(?:LICENSE|README)$/i.test(name)) return;
        await fs.mkdir(path.dirname(target), { recursive: true });
        const stream = await new Promise((ok, bad) => zip.openReadStream(entry, (cause, value) => cause ? bad(cause) : ok(value)));
        await pipeline(stream, createWriteStream(target, { flags: 'wx' }));
      })().then(() => zip.readEntry()).catch(fail);
    });
    zip.readEntry();
  }));
}

async function installModels(store = modelStore()) {
  if (!['win32', 'darwin'].includes(process.platform)) throw Error('当前系统未接入离线语音');
  const { helper } = modelLocations();
  const missing = [];
  for (const model of official) {
    if (await store.active(model.kind)) console.log(`${model.name} 已就绪`);
    else missing.push(model);
  }
  if (!missing.length) return;
  const response = await fetch('https://tool.221819.best/api/catalog', { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error('无法读取 mxchat 官方模型目录');
  const catalog = (await response.json()).tools;
  for (const model of missing) {
    const entry = catalog?.find(item => item.id === model.id && item.kind === model.kind && item.checksum === model.checksum);
    if (!entry) throw Error(`官方目录没有匹配的 ${model.name} 版本`);
    const base = path.join(helper, model.id);
    await fs.mkdir(base, { recursive: true });
    const stage = await fs.mkdtemp(path.join(base, 'download-'));
    const archive = path.join(stage, 'model.zip'), unpacked = path.join(stage, 'unpacked');
    const final = path.join(base, model.checksum), record = path.join(stage, `${randomUUID()}.json`);
    try {
      console.log(`正在下载并校验 ${model.name}…`);
      let failure;
      for (const source of new Set([entry.downloadUrl, entry.mirrorUrl].filter(Boolean))) {
        try { await download(source, archive, model.checksum); failure = null; break; }
        catch (error) { failure = error; await fs.rm(archive, { force: true }); }
      }
      if (failure) throw failure;
      await fs.mkdir(unpacked);
      await extract(archive, unpacked);
      await validateModel(await fs.realpath(unpacked), model.kind);
      try { await fs.rename(unpacked, final); }
      catch (error) { if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error; await validateModel(await fs.realpath(final), model.kind); }
      await fs.writeFile(record, JSON.stringify({ id: model.id, kind: model.kind, checksum: model.checksum }));
      await fs.rename(record, path.join(base, 'active.json'));
      console.log(`${model.name} 安装完成`);
    } finally { await fs.rm(stage, { recursive: true, force: true }); }
  }
}

if (require.main === module) installModels().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { installModels, download };
