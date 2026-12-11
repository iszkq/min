const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function main(resources, fixtures) {
  const runtime = path.join(resources, 'app', 'mxchat-runtime');
  const { installedModels } = require(path.join(runtime, 'windows.cjs'));
  const { createOfflineSpeech, readPcmWav } = require(path.join(runtime, 'offline-speech.cjs'));
  const { bundledOcr } = require(path.join(runtime, 'paddle-ocr.cjs'));
  const ffmpeg = require(path.join(resources, 'app', 'node_modules', 'ffmpeg-static'));
  const speech = createOfflineSpeech(installedModels(path.join(resources, 'mxchat-models')), () => {});
  const prepared = path.join(fixtures, 'speech-16k.wav');
  execFileSync(ffmpeg, ['-y', '-v', 'error', '-i', path.join(fixtures, 'speech.wav'), '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', prepared]);
  const wav = await fs.readFile(prepared);
  try {
    const samples = readPcmWav(wav);
    const id = await speech.start();
    for (let offset = 0; offset < samples.length; offset += 4096) {
      await speech.push({ sessionId: id, samples: samples.slice(offset, offset + 4096), sampleRate: 16000 });
    }
    assert.ok((await speech.finish(id)).trim(), 'Zipformer produced empty text');
    assert.ok((await speech.transcribe(wav)).trim(), 'SenseVoice produced empty text');
  } finally {
    await speech.close();
  }
  const engine = bundledOcr(resources);
  assert.ok(engine, 'The OCR runtime is missing');
  try {
    await engine.warm();
    const image = path.join(fixtures, 'ocr.png');
    const hasHighQuality = process.platform==='win32' || (process.platform==='darwin' && process.arch==='arm64');
    for (let i=0; i<2; i++) {
      const result = await engine.recognizeFile(image);
      assert.match(result.text, /MXCHAT\s+2026/i);
      assert.equal(result.engine,'pp-ocrv5');
      assert.equal(result.profile,hasHighQuality?'fast':'standard');
    }
    if(hasHighQuality) {
      const highQuality=await engine.recognizeFile(image,{highQuality:true});
      assert.match(highQuality.text,/MXCHAT\s+2026/i);
      assert.equal(highQuality.profile,'standard');
    }
  } finally { engine.close(); }
  console.log(`Bundled dictation, transcription and OCR passed on ${process.platform}/${process.arch}`);
}

main(...process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
