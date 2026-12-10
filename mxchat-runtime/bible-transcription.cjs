const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {appendSegment}=require('./speech-segments.cjs');

const RATE=16000,WINDOW_SECONDS=30,OVERLAP_SECONDS=2;
const MAX_FILE_BYTES=2*1024*1024*1024,MAX_SECONDS=3*60*60,CHUNK_BYTES=8*1024*1024;
const ENGINE='SenseVoiceSmall（本机）';
const MISSING_MODEL='未安装 SenseVoiceSmall 语音模型。请在小工具商店安装「语音消息转文字」，然后重新打开听写稿。';
const UUID_PATTERN='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const JOB_DIRECTORY=new RegExp('^job-([1-9][0-9]{0,9})-'+UUID_PATTERN+'$');
const LEGACY_DIRECTORY=new RegExp('^'+UUID_PATTERN+'$');
const LEGACY_MAX_AGE=24*60*60*1000;
const AUDIO_FILES=['source.audio','decoded.wav'];
const busyFile=error=>['EACCES','EBUSY','EPERM','ENOTEMPTY'].includes(error.code);

function processRunning(pid){
  try{process.kill(pid,0);return true;}
  catch(error){return error.code!=='ESRCH';}
}

async function removeAudioFile(directory,name){
  const filename=path.join(directory,name);
  for(let attempt=0;attempt<3;attempt++){
    try{await fs.unlink(filename);return true;}
    catch(error){
      if(error.code==='ENOENT')return true;
      if(!busyFile(error)||attempt===2)return false;
      await new Promise(resolve=>setTimeout(resolve,50*(attempt+1)));
    }
  }
}

async function cleanAudioDirectory(directory){
  let entry;
  try{entry=await fs.lstat(directory);}
  catch(error){return error.code==='ENOENT';}
  if(!entry?.isDirectory()||entry.isSymbolicLink())return false;
  const removed=await Promise.all(AUDIO_FILES.map(name=>removeAudioFile(directory,name)));
  if(removed.some(value=>!value))return false;
  try{await fs.rmdir(directory);}
  catch(error){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(error.code))return false;}
  return true;
}
const pcmWav=pcm=>{
  const h=Buffer.alloc(44);h.write('RIFF',0);h.writeUInt32LE(36+pcm.length,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(RATE,24);h.writeUInt32LE(RATE*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(pcm.length,40);return Buffer.concat([h,pcm]);
};
async function inspectWav(filename){
  const file=await fs.open(filename,'r');
  try{
    const stats=await file.stat();if(stats.size<44)throw Error('音频解码未得到有效 WAV');
    const h=Buffer.alloc(4096);const {bytesRead}=await file.read(h,0,h.length,0);
    if(h.toString('ascii',0,4)!=='RIFF'||h.toString('ascii',8,12)!=='WAVE')throw Error('音频解码未得到有效 WAV');
    let pos=12,fmt=null,dataOffset=0,dataSize=0;
    while(pos+8<=bytesRead){const id=h.toString('ascii',pos,pos+4),size=h.readUInt32LE(pos+4),start=pos+8;if(size>stats.size-start)throw Error('WAV 音频结构不完整');if(id==='fmt '){if(size<16)throw Error('WAV 格式无效');fmt={format:h.readUInt16LE(start),channels:h.readUInt16LE(start+2),rate:h.readUInt32LE(start+4),bits:h.readUInt16LE(start+14)};}else if(id==='data'){dataOffset=start;dataSize=size;break;}pos=start+size+(size&1);}
    if(!fmt||fmt.format!==1||fmt.channels!==1||fmt.rate!==RATE||fmt.bits!==16||!dataSize||dataSize%2)throw Error('音频未能转换为 16 kHz 单声道 PCM');
    const seconds=dataSize/(RATE*2);if(seconds>MAX_SECONDS)throw Error('单个音频最长支持 3 小时');return {dataOffset,dataSize,samples:dataSize/2,seconds};
  }finally{await file.close();}
}
function createBibleTranscription({root,ffmpeg,offlineSpeech,saveText}){
  root=path.resolve(root);
  const pendingCleanup=new Set();
  let job=null,starting=null,changingModel=false,closed=false,closing=null,sweeping=null;
  const owned=(owner,id)=>job&&job.id===id&&job.toolId===owner?.toolId&&job.checksum===owner?.checksum?job:null;
  const snapshot=()=>job?{id:job.id,phase:job.phase,received:job.received,totalBytes:job.totalBytes,completed:job.completed,total:job.total,seconds:job.seconds||0,text:job.text,error:job.error||''}:null;
  async function status(){
    const sensevoice=(await offlineSpeech.status()).sensevoice===true;
    return sensevoice?{sensevoice,engine:ENGINE}:{sensevoice,message:MISSING_MODEL};
  }
  async function requireModel(){
    if(changingModel)throw Error('语音模型正在更新，请稍后重试。');
    if(!(await status()).sensevoice)throw Error(MISSING_MODEL);
  }
  async function assertWorkRoot(){
    const entry=await fs.lstat(root);
    if(!entry.isDirectory()||entry.isSymbolicLink())throw Error('临时音频目录不可用');
  }
  async function cleanup(directory){
    if(await cleanAudioDirectory(directory))pendingCleanup.delete(directory);
    else pendingCleanup.add(directory);
  }
  function cleanupAbandoned(){
    if(sweeping)return sweeping;
    sweeping=(async()=>{
      try{await assertWorkRoot();}
      catch(error){if(error.code==='ENOENT')return;throw error;}
      const entries=await fs.readdir(root,{withFileTypes:true});
      const cutoff=Date.now()-LEGACY_MAX_AGE;
      for(const entry of entries){
        if(!entry.isDirectory()||entry.isSymbolicLink())continue;
        const directory=path.join(root,entry.name);
        if(directory===job?.directory)continue;
        const match=JOB_DIRECTORY.exec(entry.name);
        if(pendingCleanup.has(directory)||(match&&!processRunning(Number(match[1])))){
          await cleanup(directory);
        }else if(LEGACY_DIRECTORY.test(entry.name)){
          // Earlier releases did not record an owner. Leave recent folders
          // alone in case another version is still processing audio there.
          const stat=await fs.lstat(directory).catch(()=>null);
          if(stat?.isDirectory()&&stat.mtimeMs<cutoff)await cleanup(directory);
        }
      }
    })().finally(()=>{sweeping=null;});
    return sweeping;
  }
  async function start(owner,{name='',size}={}){
    if(closed)throw Error('本机音频服务已关闭');
    if(job||starting)throw Error('已有音频正在处理，请先完成或取消');
    if(!Number.isSafeInteger(size)||size<1||size>MAX_FILE_BYTES)throw Error('每个音频文件需小于 2 GB');
    if(typeof name!=='string'||name.length>256)throw Error('音频文件名无效');
    starting=(async()=>{
      await cleanupAbandoned();
      await requireModel();
      if(closed)throw Error('本机音频服务已关闭');
      await fs.mkdir(root,{recursive:true});
      await assertWorkRoot();
      const id=randomUUID(),directory=path.join(root,'job-'+process.pid+'-'+id);
      const next={id,toolId:owner.toolId,checksum:owner.checksum,totalBytes:size,received:0,phase:'uploading',completed:0,total:0,seconds:0,text:'',directory,inputPath:path.join(directory,'source.audio'),wavPath:path.join(directory,'decoded.wav'),child:null,cancelled:false,processing:null};
      await fs.mkdir(directory);
      try{
        await fs.writeFile(next.inputPath,Buffer.alloc(0),{flag:'wx'});
        if(closed)throw Error('本机音频服务已关闭');
        job=next;
        return {id};
      }catch(error){
        await cleanup(directory);
        throw error;
      }
    })().finally(()=>{starting=null;});
    return starting;
  }
  async function append(owner,id,bytes){
    const current=owned(owner,id);
    if(!current||current.cancelled)throw Error('音频任务已结束');
    if(current.phase!=='uploading'||current.writing)throw Error('音频正在接收或已完成上传');
    if(!(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>CHUNK_BYTES||current.received+bytes.byteLength>current.totalBytes)throw Error('音频分块大小无效');
    current.writing=fs.appendFile(current.inputPath,Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength));
    try{
      await current.writing;
      if(current.cancelled)throw Error('转写已取消');
      current.received+=bytes.byteLength;
      return {received:current.received,totalBytes:current.totalBytes};
    }finally{current.writing=null;}
  }
  function decode(current){
    return new Promise((resolve,reject)=>{
      const child=spawn(ffmpeg,['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','file','-i',current.inputPath,'-map','0:a:0','-t',String(MAX_SECONDS+1),'-vn','-ac','1','-ar',String(RATE),'-acodec','pcm_s16le','-f','wav',current.wavPath],{windowsHide:true});current.child=child;
      const timer=setTimeout(()=>child.kill(),60*60*1000);child.stderr.resume();child.once('error',()=>{clearTimeout(timer);current.child=null;reject(Error('本地音频解码器不可用'));});child.once('close',code=>{clearTimeout(timer);current.child=null;if(current.cancelled)return reject(Error('转写已取消'));if(code!==0)return reject(Error('这个音频格式无法解码，或音频中没有可识别的声音'));resolve();});
    });
  }
  async function readPcm(current,range,startSample,count){
    const bytes=Buffer.alloc(count*2),file=await fs.open(current.wavPath,'r');try{let read=0;while(read<bytes.length){const result=await file.read(bytes,read,bytes.length-read,range.dataOffset+(startSample*2)+read);if(!result.bytesRead)break;read+=result.bytesRead;}if(read!==bytes.length)throw Error('长音频分段读取不完整');return bytes;}finally{await file.close();}
  }
  async function recognizeChunks(current,range){
    const window=WINDOW_SECONDS*RATE,step=(WINDOW_SECONDS-OVERLAP_SECONDS)*RATE;
    current.total=1+Math.ceil(Math.max(0,range.samples-window)/step);
    current.completed=0;
    current.phase='transcribing-sensevoice';
    let text='';
    for(let start=0;start<range.samples;start+=step){
      if(current.cancelled)throw Error('转写已取消');
      const count=Math.min(window,range.samples-start);
      const pcm=await readPcm(current,range,start,count);
      if(current.cancelled)throw Error('转写已取消');
      const piece=await offlineSpeech.transcribe(pcmWav(pcm));
      if(current.cancelled)throw Error('转写已取消');
      if(piece===null)throw Error(MISSING_MODEL);
      text=appendSegment(text,{text:piece,timed:false});
      current.completed++;
      current.text=text;
      if(start+count===range.samples)break;
    }
    return text.trim();
  }
  async function finish(owner,id){
    const current=owned(owner,id);if(!current||current.cancelled)throw Error('音频任务已结束');if(current.processing)return current.processing;
    if(current.writing||current.received!==current.totalBytes)throw Error('音频文件尚未完整上传');
    current.phase='decoding';
    current.processing=(async()=>{
      try{
        await requireModel();
        if(current.cancelled)throw Error('转写已取消');
        await decode(current);if(current.cancelled)throw Error('转写已取消');
        await removeAudioFile(current.directory,'source.audio');
        if(current.cancelled)throw Error('转写已取消');
        const range=await inspectWav(current.wavPath);current.seconds=range.seconds;
        const result=await recognizeChunks(current,range);
        current.phase='complete';current.text=result;return {text:result,engine:ENGINE,seconds:range.seconds};
      }catch(error){
        current.phase=current.cancelled?'cancelled':'error';
        if(current.cancelled)throw Error('转写已取消');
        current.error=error.message;
        throw error;
      }
      finally{current.child=null;await cleanup(current.directory);if(job===current)job=null;}
    })();return current.processing;
  }
  async function progress(owner,id){const current=owned(owner,id);if(!current)throw Error('音频任务已结束');return snapshot();}
  async function exportText(owner,{name,text}){
    if(typeof owner?.toolId!=='string'||typeof owner?.checksum!=='string')throw Error('工具身份无效');
    if(typeof text!=='string'||!text.trim()||text.length>200000)throw Error('转写文本为空或超过 20 万字符');
    const safe=String(name||'听写稿.txt').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').replace(/[. ]+$/,'').slice(-100)||'听写稿';
    if(!saveText)throw Error('当前客户端不支持保存文本');return saveText(safe.endsWith('.txt')?safe:`${safe}.txt`,text);
  }
  async function cancel(owner,id){
    const current=owned(owner,id);
    if(!current)return false;
    if(current.cancelling)return current.cancelling;
    current.cancelled=true;
    const result={ok:true,text:current.text,completed:current.completed,total:current.total};
    current.cancelling=(async()=>{
      current.child?.kill();
      await Promise.resolve().then(()=>offlineSpeech.close()).catch(()=>{});
      if(current.processing)await current.processing.catch(()=>{});
      else{
        await current.writing?.catch(()=>{});
        await cleanup(current.directory);
        if(job===current)job=null;
      }
      return result;
    })();
    return current.cancelling;
  }
  async function prepareChange(){
    if(job||starting)throw Error('听写稿正在使用语音模型，请先完成或取消转写。');
    if(changingModel)throw Error('语音模型正在更新，请稍后重试。');
    changingModel=true;
    let release;
    try{release=await offlineSpeech.prepareChange();}
    catch(error){changingModel=false;throw error;}
    return async options=>{try{await release(options);}finally{changingModel=false;}};
  }
  async function cancelForTool(toolId,checksum){const current=job;if(current?.toolId===toolId&&current?.checksum===checksum)return cancel({toolId,checksum},current.id);return false;}
  function close(){
    if(closing)return closing;
    closed=true;
    closing=(async()=>{
      await starting?.catch(()=>{});
      if(job)await cancel({toolId:job.toolId,checksum:job.checksum},job.id);
      await cleanupAbandoned();
    })();
    return closing;
  }
  return {start,append,finish,progress,cancel,cancelForTool,exportText,status,prepareChange,cleanupAbandoned,close,limits:{fileBytes:MAX_FILE_BYTES,seconds:MAX_SECONDS,chunkBytes:CHUNK_BYTES}};
}
module.exports={createBibleTranscription,inspectWav,pcmWav};
