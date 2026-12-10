const {Worker}=require('node:worker_threads');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
function readPcmWav(data){
  if(!(data instanceof Uint8Array)||data.byteLength>20*1024*1024)throw Error('语音格式无效或过大');
  const b=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
  if(b.length<44||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE')throw Error('需要 PCM WAV 音频');
  let rate,channels,bits,pcm;
  for(let p=12;p+8<=b.length;){const size=b.readUInt32LE(p+4),end=p+8+size;if(end>b.length)throw Error('WAV 音频不完整');const id=b.toString('ascii',p,p+4);if(id==='fmt '){if(size<16||b.readUInt16LE(p+8)!==1)throw Error('需要 PCM WAV 音频');channels=b.readUInt16LE(p+10);rate=b.readUInt32LE(p+12);bits=b.readUInt16LE(p+22);}else if(id==='data')pcm=b.subarray(p+8,end);p=end+(size%2);}
  if(rate!==16000||channels!==1||bits!==16||!pcm||pcm.length%2||pcm.length>16000*2*600)throw Error('语音需要 16kHz 单声道 PCM，最长 10 分钟');
  const samples=new Float32Array(pcm.length/2);for(let i=0;i<samples.length;i++)samples[i]=pcm.readInt16LE(i*2)/32768;return samples;
}
function createOfflineSpeech(packs,onPartial){
  let worker,sequence=0,current=null,idle,maintenance=false;const pending=new Map();
  function stop(){clearTimeout(idle);const previous=worker;worker=null;current=null;for(const job of pending.values()){clearTimeout(job.timer);job.reject(Error('离线语音进程已停止'));}pending.clear();return previous?.terminate()||Promise.resolve();}
  function ensure(){
    clearTimeout(idle);if(worker)return worker;
    const instance=new Worker(path.join(__dirname,'speech-worker.cjs'));worker=instance;
    instance.on('message',value=>{if(instance!==worker)return;if(value.type==='partial'){if(current?.id===value.sessionId)onPartial(value.text);return;}const job=pending.get(value.id);if(!job)return;pending.delete(value.id);clearTimeout(job.timer);value.error?job.reject(Error(value.error)):job.resolve(value.result);if(!current&&!pending.size)idle=setTimeout(stop,120000);});
    instance.on('error',()=>{if(worker===instance)stop();});instance.on('exit',()=>{if(worker===instance)stop();});return worker;
  }
  function request(type,payload={},timeout=120000){const target=ensure(),id=++sequence;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('离线语音处理超时，请重试'));stop();},timeout);pending.set(id,{resolve,reject,timer});target.postMessage({id,type,...payload});});}
  async function start(){if(current||pending.size||maintenance)throw Error('语音正在处理或工具正在更新，请稍后重试');const pack=await packs.active('streaming');if(!pack)throw Error('请先安装离线语音输入工具');if(current||pending.size||maintenance)throw Error('语音正在处理或工具正在更新，请稍后重试');const session={id:randomUUID(),waiting:0,started:Date.now(),samples:0};current=session;try{await request('start',{pack,sessionId:session.id});return session.id;}catch(error){current=null;throw error;}}
  function push({sessionId,samples,sampleRate}){
    if(!current||current.finishing||current.id!==sessionId||!(samples instanceof Float32Array)||samples.length>8192||samples.length<1||![16000,22050,24000,32000,44100,48000,96000].includes(sampleRate))return;
    const session=current;session.samples+=samples.length;
    if(session.samples/sampleRate>600||session.waiting>=24){stop();onPartial('');return Promise.reject(Error('语音处理超出限制，请结束后重试'));}
    session.waiting++;const task=request('chunk',{sessionId,samples,sampleRate},15000).finally(()=>session.waiting--);
    task.catch(()=>stop());return task;
  }
  function finish(sessionId){
    const session=current;if(session?.id!==sessionId)return Promise.reject(Error('听写会话已结束'));
    // Pointer release and window blur can arrive together; drain exactly once
    // and ignore microphone callbacks queued after the finalization boundary.
    return session.finishing||=(async()=>{try{return await request('finish',{sessionId});}finally{if(current===session)current=null;clearTimeout(idle);idle=setTimeout(stop,120000);}})();
  }
  async function cancel(sessionId){if(current?.id!==sessionId)return;current=null;await request('cancel').catch(()=>{});clearTimeout(idle);idle=setTimeout(stop,120000);}
  async function prepareChange(pack){
    if(current||pending.size||maintenance)throw Error('离线语音正在使用，请结束听写或转写后再更新、卸载');
    maintenance=true;
    try{await stop();if(pack)await request('warm',{pack});}
    catch(error){await stop();maintenance=false;throw error;}
    return async({committed}={})=>{try{if(!committed)await stop();}finally{maintenance=false;}};
  }
  return {start,push,finish,cancel,close:stop,prepareChange,async status(){return {streaming:Boolean(await packs.active('streaming')),sensevoice:Boolean(await packs.active('sensevoice'))};},async transcribe(data){if(maintenance)throw Error('工具正在更新，请稍后重试');const pack=await packs.active('sensevoice');if(!pack)return null;if(current||pending.size||maintenance)throw Error('离线语音正在处理，请稍后重试');return request('batch',{pack,samples:readPcmWav(data)},300000);}};
}
module.exports={createOfflineSpeech,readPcmWav};
