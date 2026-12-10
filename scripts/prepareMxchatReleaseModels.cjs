const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

// Build-time only. Never package this downloader with the browser.
async function download(url, target, checksum) {
  const limit = 240 * 1024 * 1024;
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(600000) });
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:' || Number(response.headers.get('Content-Length')) > limit) {
    throw Error('构建模型下载失败或文件过大');
  }
  const hash = createHash('sha256');
  let size = 0;
  const verify = new Transform({ transform(chunk, encoding, done) {
    size += chunk.length;
    if (size > limit) return done(Error('构建模型文件过大'));
    hash.update(chunk); done(null, chunk);
  } });
  await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(target, { flags: 'wx' }));
  if (hash.digest('hex') !== checksum) throw Error('构建模型校验失败：' + target);
}

const zipformer = 'https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20/resolve/98590b7ed6443e77b714204da2757d75e1a642f4/';
const sensevoice = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/';
const license = 'https://raw.githubusercontent.com/modelscope/FunASR/58830eca4012644aac0c3218c3ccc7d98f003fda/MODEL_LICENSE';
const models = [
  {
    id: 'offline-dictation', kind: 'streaming', source: zipformer,
    files: {
      encoder: ['encoder-epoch-99-avg-1.int8.onnx', '8fa764187a261844f859d7143ebaa563af5d10adfece4c18a8f414c88cba2a9b'],
      decoder: ['decoder-epoch-99-avg-1.int8.onnx', '1a70c593d71e53f023f5f55b0b4cfff5055abb786ee3992e5f63dc2e273cc4fa'],
      joiner: ['joiner-epoch-99-avg-1.int8.onnx', '1ed689c5ed19dbaa725d9d191bb4822b5f4855a39e1ffd28cbc1f340d25b2ee0'],
      tokens: ['tokens.txt', 'a8e0e4ec53810e433789b54a5c0134a7eaa2ffca595a6334d54c00da858841d3']
    },
    notices: [['README.md', zipformer + 'README.md', 'b6f9458f4208ae821beaaf11dc983486916a4089a2f3677b40f9ff06ec4e6440']]
  },
  {
    id: 'offline-transcription', kind: 'sensevoice', source: sensevoice,
    files: {
      model: ['model.int8.onnx', 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'],
      tokens: ['tokens.txt', 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc']
    },
    notices: [['LICENSE', license, '7dba975a2069691db4992b0592d70828b330d2f8a30a71450f4e152a554e84f8']]
  }
];

async function fetchFile(url, filename, checksum) {
  const cache = process.env.MXCHAT_RELEASE_DOWNLOADS;
  const cached = cache && path.join(cache, checksum);
  if (cached && await fs.stat(cached).catch(() => null)) {
    const bytes = await fs.readFile(cached);
    if (createHash('sha256').update(bytes).digest('hex') !== checksum) throw Error('模型缓存校验失败：' + filename);
    await fs.writeFile(filename, bytes, { flag: 'wx' });
    return;
  }
  await download(url, filename, checksum);
}

async function prepare(root, fixtures) {
  await fs.mkdir(root, { recursive: true });
  for (const { id, kind, source, files, notices } of models) {
    const checksum = createHash('sha256').update(Object.values(files).map(file => file[1]).join('')).digest('hex');
    const directory = path.join(root, id, checksum);
    console.log(`准备 ${id}`);
    const manifest = { id, kind };
    await fs.mkdir(directory, { recursive: true });
    for (const [key, [name, hash]] of Object.entries(files)) {
      await fetchFile(source + name, path.join(directory, name), hash);
      manifest[key] = name;
    }
    for (const [name, url, hash] of notices) await fetchFile(url, path.join(directory, name), hash);
    if (kind === 'streaming') await fs.copyFile(path.resolve(__dirname, '../LICENSE.txt'), path.join(directory, 'LICENSE'));
    await fs.writeFile(path.join(directory, 'NOTICE.txt'), kind === 'streaming'
      ? `Zipformer (k2-fsa, pfluo, csukuangfj), Apache-2.0. Source: ${source}\n`
      : `SenseVoiceSmall (FunAudioLLM / Alibaba Group), ONNX conversion by k2-fsa and csukuangfj. Source: ${sensevoice}\n`);
    await fs.writeFile(path.join(directory, 'mxchat-tool.json'), JSON.stringify(manifest));
    await fs.writeFile(path.join(root, id, 'active.json'), JSON.stringify({ id, kind, checksum }));
  }
  if (fixtures) {
    await fs.mkdir(fixtures, { recursive: true });
    await fetchFile(zipformer + 'test_wavs/0.wav', path.join(fixtures, 'speech.wav'), '7d93384ca14702cc584a7a33fe2fed92e89e708549161cb12ea38c916882103b');
  }
}

if (!process.argv[2]) throw Error('请指定构建所用的模型输出目录');
prepare(path.resolve(process.argv[2]), process.argv[3]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
