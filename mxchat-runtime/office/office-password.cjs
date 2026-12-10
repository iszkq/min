const path = require('node:path');
const { Worker } = require('node:worker_threads');

const compoundHeader = Buffer.from('d0cf11e0a1b11ae1','hex');
function checkOfficePassword(name, bytes, signal) {
  return /\.(?:docx|xlsx|pptx)$/i.test(name) && bytes.subarray(0,8).equals(compoundHeader)
    ? runWorker(bytes, undefined, signal)
    : Promise.resolve(false);
}
function runWorker(bytes, password, signal, encrypt = false) {
  return new Promise((resolve,reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(path.join(__dirname,'office-password-worker.cjs'), {
      workerData:{bytes,password,encrypt}, resourceLimits:{maxOldGenerationSizeMb:128},
    });
    function finish(error, result) {
      clearTimeout(timer); signal?.removeEventListener('abort',abort); worker.removeAllListeners();
      void worker.terminate();
      if (error) reject(error); else resolve(result);
    }
    const abort=()=>finish(Error('文档窗口已关闭'));
    const timer=setTimeout(()=>finish(Error(encrypt?'文档重新加密超时，请重试。':'文档解密超时，请下载后使用本机 Office 打开。')),15000);
    signal?.addEventListener('abort',abort,{once:true});
    worker.once('message',result=>result.error ? finish(Error(result.error)) : finish(null,result.value));
    worker.once('error',()=>finish(Error('无法处理此文档的加密格式，请下载后使用本机 Office 打开。')));
    worker.once('exit',()=>finish(Error(encrypt?'文档重新加密未完成，请重试。':'文档解密未完成，请下载后使用本机 Office 打开。')));
  });
}
module.exports={checkOfficePassword,unlockOfficePassword:runWorker,
  encryptOfficeDocument:(bytes,password,signal)=>runWorker(bytes,password,signal,true)};
