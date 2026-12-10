const {clipboard,ClipboardItem}=require('electron');

// Electron 45 replaced writeImage with the asynchronous ClipboardItem API.
async function writeClipboardImage(image){
  if(!image||image.isEmpty())throw Error('无法复制空图片');
  await clipboard.write([new ClipboardItem({'image/png':new Blob([image.toPNG()],{type:'image/png'})})]);
}
function imagePngBytes(value) {
  if (!(value instanceof Uint8Array) || value.byteLength < 33 || value.byteLength > 100*1024*1024) throw Error('图片数据无效或过大');
  const bytes=Buffer.from(value.buffer,value.byteOffset,value.byteLength);
  if(bytes.readUInt32BE(0)!==0x89504e47||bytes.readUInt32BE(4)!==0x0d0a1a0a||bytes.readUInt32BE(8)!==13||bytes.readUInt32BE(12)!==0x49484452)throw Error('图片格式无效');
  const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20);
  if(!w||!h||w>30000||h>30000||w*h>48*1024*1024)throw Error('图片尺寸超过限制');
  return bytes;
}
async function writeClipboardPng(value){
  const png=imagePngBytes(value);
  await clipboard.write([new ClipboardItem({'image/png':new Blob([png],{type:'image/png'})})]);
}
module.exports={writeClipboardImage,writeClipboardPng,imagePngBytes};
