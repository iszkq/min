const {spawn}=require('node:child_process');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {nativeScript}=require('./native-path.cjs');

async function recognizeTemporaryImage(png,recognize,files=fs) {
  const directory=await files.mkdtemp(path.join(os.tmpdir(),'mxchat-ocr-'));
  try {
    const filename=path.join(directory,'capture.png');
    await files.writeFile(filename,png);
    return await recognize(filename);
  } finally {
    // A temporary Windows file lock (e.g. antivirus or an exiting worker)
    // must not hide recognized text or replace the actual recognition error.
    void files.rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:150}).catch(()=>{
      if(process.env.MXCHAT_OCR_DIAGNOSTICS==='1')console.warn('OCR temporary image cleanup failed');
    });
  }
}
function runScript(name,args,{signal,timeout=60000}={}) {
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(Error('文字识别已取消'));
    // PowerShell 7 module paths inherited from a terminal break Windows PS 5.1 modules.
    const home=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0');
    const env={...process.env};
    for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
    env.PSModulePath=path.join(home,'Modules');
    const child=spawn(path.join(home,'powershell.exe'),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',nativeScript(name),...args],{windowsHide:true,env});
    let output='',diagnostic='',done=false,stopped;
    const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};
    // Wait for exit before callers remove temporary images or start fallback.
    const stop=error=>{stopped ||= error;child.kill();};
    const abort=()=>stop(Error('文字识别已取消'));
    const timer=setTimeout(()=>stop(Error('文字识别超时')),timeout);
    signal?.addEventListener('abort',abort,{once:true});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{if(stopped)return;output+=chunk;if(output.length>1024*1024)stop(Error('识别结果超过限制'));});
    child.stderr.on('data',chunk=>{if(diagnostic.length<8192)diagnostic+=chunk.toString();});
    child.once('error',()=>finish(Error('无法启动本机识别进程')));
    child.once('close',code=>{
      if(stopped)return finish(stopped);
      if(code!==0){if(process.env.MXCHAT_OCR_DIAGNOSTICS==='1')console.warn('OCR worker',name,code,diagnostic);return finish(Error(diagnostic.includes('NO_OCR_LANGUAGE')?'Windows 未安装 OCR 语言包，请在系统语言设置中安装所需语言。':'本机识别组件不可用'));}
      try{const result=JSON.parse(output.replace(/^\uFEFF/,'').trim());if(typeof result.text!=='string')throw Error();finish(null,result);}
      catch{finish(Error('本机识别返回无效结果'));}
    });
  });
}
async function recognizeFile(filename,{cacheRoot,signal,run=runScript}={}) {
  if(signal?.aborted)throw Error('文字识别已取消');
  let primary;
  try {
    const result=await run('ocr-oneocr.ps1',['-ImagePath',filename,'-CacheRoot',cacheRoot],{signal});
    if(typeof result?.text!=='string')throw Error('无效识别结果');
    primary={text:result.text.trim(),engine:'oneocr',engineLabel:'截图工具 OneOCR · 本机识别',fallback:false};
    if(primary.text)return primary;
  } catch(error) {
    if(signal?.aborted)throw error;
  }
  try {
    const result=await run('ocr.ps1',['-ImagePath',filename],{signal});
    if(typeof result?.text!=='string')throw Error('本机识别返回无效结果');
    const text=result.text.trim();
    return {text,engine:'windows-media-ocr',engineLabel:'Windows 系统 OCR · 兼容模式',fallback:true,notice:primary?'OneOCR 未读到文字，已尝试系统兼容识别。':'截图工具 OneOCR 不可用，已使用系统兼容识别。请确认已安装或更新 Windows 截图工具。'};
  } catch(error){
    if(signal?.aborted||!primary)throw error;
    return {...primary,notice:'系统兼容识别未能完成。'};
  }
}
function createRecognizer(cacheRoot) {
  let child,readyTask,job,idle,failedAt=0;
  function close(error=Error('文字识别已取消')) {
    clearTimeout(idle);const previous=child;child=null;readyTask=null;
    if(job){const pending=job;job=null;pending.reject(error);}
    previous?.kill();
  }
  function warm() {
    clearTimeout(idle);
    if(readyTask)return readyTask;
    if(Date.now()-failedAt<30000)return Promise.reject(Error('本机 OneOCR 暂不可用'));
    readyTask=new Promise((resolve,reject)=>{
      const home=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0'),env={...process.env};
      for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];env.PSModulePath=path.join(home,'Modules');
      const processChild=spawn(path.join(home,'powershell.exe'),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',nativeScript('ocr-oneocr.ps1'),'-CacheRoot',cacheRoot,'-Server'],{windowsHide:true,env});
      child=processChild;let line='',ready=false;
      const timer=setTimeout(()=>{reject(Error('OneOCR 初始化超时'));close();failedAt=Date.now();},60000);
      processChild.stdin.on('error',()=>{});processChild.stdout.setEncoding('utf8');processChild.stderr.resume();
      processChild.stdout.on('data',data=>{
        if(processChild!==child)return;line+=data;
        if(line.length>2*1024*1024){close(Error('识别结果超过限制'));return;}
        let index;while((index=line.indexOf('\n'))>=0){const content=line.slice(0,index).replace(/^\uFEFF/,'').trim();line=line.slice(index+1);if(!content)continue;
          try{const value=JSON.parse(content);
            if(value.ready){ready=true;clearTimeout(timer);resolve();idle=setTimeout(()=>close(),300000);}
            else if(job){const pending=job;job=null;value.error?pending.reject(Error(value.error)):typeof value.text==='string'?pending.resolve(value):pending.reject(Error('OCR 返回无效结果'));}
          }catch{close(Error('本机 OCR 返回无效结果'));}
        }
      });
      const fail=()=>{clearTimeout(timer);if(!ready){failedAt=Date.now();reject(Error('OneOCR 本机组件不可用'));}if(child===processChild)close(Error('本机 OCR 进程已退出'));};
      processChild.once('error',fail);processChild.once('close',fail);
    });
    return readyTask;
  }
  async function run(name,args,options) {
    if(name!=='ocr-oneocr.ps1')return runScript(name,args,options);
    await warm();clearTimeout(idle);
    if(options?.signal?.aborted)throw Error('文字识别已取消');
    if(job)throw Error('文字识别正在进行');
    return new Promise((resolve,reject)=>{
      const finish=(error,value)=>{clearTimeout(timer);options?.signal?.removeEventListener('abort',abort);idle=setTimeout(()=>close(),300000);error?reject(error):resolve(value);};
      const abort=()=>close(Error('文字识别已取消'));
      const timer=setTimeout(()=>close(Error('文字识别超时')),60000);
      job={resolve:value=>finish(null,value),reject:error=>finish(error)};
      options?.signal?.addEventListener('abort',abort,{once:true});
      child.stdin.write(JSON.stringify({imagePath:args[args.indexOf('-ImagePath')+1]})+'\n');
    });
  }
  return {warm,recognize:(filename,options)=>recognizeFile(filename,{...options,cacheRoot,run}),close};
}
module.exports={recognizeFile,recognizeTemporaryImage,runScript,createRecognizer};
