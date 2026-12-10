const { parentPort, workerData } = require('node:worker_threads');
const cfb = require('cfb');
const officeCrypto = require('officecrypto-tool');

async function processDocument() {
  const {bytes,password,encrypt}=workerData;
  const input=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const limit=50*1024*1024;
  if (encrypt) {
    if (input.length<4 || input.length>limit || input.readUInt32LE()!==0x04034b50) throw Error('编辑器没有返回可重新加密的 Office 文档。');
    const encrypted=officeCrypto.encrypt(input,{password});
    if (encrypted.length>limit) throw Error('加密后的文档超过 50 MB。');
    return Uint8Array.from(encrypted);
  }
  const file=cfb.read(input,{type:'buffer'});
  const infoEntry=cfb.find(file,'/EncryptionInfo'), packageEntry=cfb.find(file,'/EncryptedPackage');
  if (password===undefined) return Boolean(infoEntry || packageEntry);
  if (!infoEntry || !packageEntry) throw Error('Invalid package');
  const info=Buffer.from(infoEntry.content), pkg=Buffer.from(packageEntry.content);
  if (info.length<8 || info.length>64*1024 || pkg.length<8) throw Error('Invalid package');
  const length=pkg.readBigUInt64LE(0);
  if (length<4n || length>BigInt(limit) || length>BigInt(pkg.length-8)) throw Error('Invalid package length');
  const version=info.readUInt32LE(0);
  if (version===0x00040004) {
    const spins=[...info.toString('utf8',8).matchAll(/\bspinCount\s*=\s*['"](\d+)['"]/g)];
    if (spins.length!==1 || Number(spins[0][1])>1000000) throw Error('Unsupported iteration count');
  } else if (![0x00020002,0x00020003,0x00020004].includes(version)) throw Error('Unsupported encryption');
  const result=await officeCrypto.decrypt(input,{password});
  if (result.length!==Number(length) || Buffer.from(result.subarray(0,4)).readUInt32LE()!==0x04034b50) throw Error('Invalid document');
  return Uint8Array.from(result);
}
processDocument().then(value=>parentPort.postMessage({value},value instanceof Uint8Array?[value.buffer]:[]),error=>{
  const message=workerData.encrypt ? (['编辑器没有返回可重新加密的 Office 文档。','加密后的文档超过 50 MB。'].includes(error.message) ? error.message : '无法重新加密文档，请重试；没有生成无密码副本。')
    : /password is incorrect/i.test(error.message)?'密码不正确，请重试。':'此文档的加密格式无法打开，请下载后使用本机 Office 打开。';
  parentPort.postMessage({error:message});
});
