const {spawn}=require('node:child_process');
const path=require('node:path');
const HEADER=Buffer.from('MXDPAPI1\0');

function windowsProtect(operation,bytes){
  return new Promise((resolve,reject)=>{
    const executable=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
    const script=path.join(__dirname.replace('app.asar','app.asar.unpacked'),'protected-data.ps1');
    const child=spawn(executable,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,operation],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    const chunks=[];let length=0,done=false;
    function finish(error,result){if(done)return;done=true;clearTimeout(timer);if(error)reject(error);else resolve(result);}
    const timer=setTimeout(()=>{child.kill();finish(Error('Windows 安全存储操作超时，原文件已保留'));},15000);
    child.stdout.on('data',chunk=>{length+=chunk.length;if(length>2*1024*1024){child.kill();finish(Error('Windows 安全存储返回内容过大'));}else chunks.push(chunk);});
    child.stderr.on('data',()=>{});
    child.on('error',()=>finish(Error('无法启动 Windows 安全存储')));
    child.stdin.on('error',()=>{});
    child.on('close',code=>{
      if(code!==0)return finish(Error('Windows 无法解密或保护此数据，原文件已保留'));
      const encoded=Buffer.concat(chunks).toString('utf8').trim();
      if(!encoded||!/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded))return finish(Error('Windows 安全存储响应无效'));
      finish(null,Buffer.from(encoded,'base64'));
    });
    child.stdin.end(Buffer.from(bytes).toString('base64'));
  });
}

// Windows DPAPI records are bound directly to the OS user, independently of
// Chromium Local State and its delayed first-run key persistence.
function createProtectedStorage(safeStorage){
  return {
    isAsyncEncryptionAvailable:()=>process.platform==='win32'?Promise.resolve(true):safeStorage.isAsyncEncryptionAvailable(),
    async encryptStringAsync(plain){
      if(process.platform!=='win32')return safeStorage.encryptStringAsync(plain);
      const bytes=Buffer.from(plain,'utf8');
      try{return Buffer.concat([HEADER,await windowsProtect('protect',bytes)]);}finally{bytes.fill(0);}
    },
    async decryptStringAsync(encrypted){
      if(Buffer.from(encrypted).subarray(0,HEADER.length).equals(HEADER)){
        if(process.platform!=='win32')throw Error('此 Windows 凭据只能由原 Windows 用户恢复');
        const bytes=await windowsProtect('unprotect',encrypted.subarray(HEADER.length));
        try{return {result:bytes.toString('utf8'),shouldReEncrypt:false};}finally{bytes.fill(0);}
      }
      const value=await safeStorage.decryptStringAsync(encrypted);
      return {...value,shouldReEncrypt:process.platform==='win32'||value.shouldReEncrypt};
    },
  };
}
module.exports={createProtectedStorage,HEADER};
