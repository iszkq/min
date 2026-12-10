const {parentPort}=require('node:worker_threads');
const path=require('node:path');
const {speechSegments,paddedSegment,segmentResult,appendSegment}=require('./speech-segments.cjs');
let online,offline,onlineKey,offlineKey,stream,completed='',streamId,streamSampleRate;
const clean=text=>String(text||'').replace(/<\|[^>]*\|>/g,'').trim();
function load(pack){
  const sherpa=require('sherpa-onnx-node'),m=pack.manifest,file=key=>path.join(pack.directory,m[key]);
  if(m.kind==='streaming'&&onlineKey!==pack.checksum){
    online=new sherpa.OnlineRecognizer({featConfig:{sampleRate:16000,featureDim:80},modelConfig:{transducer:{encoder:file('encoder'),decoder:file('decoder'),joiner:file('joiner')},tokens:file('tokens'),numThreads:2,provider:'cpu',debug:0},decodingMethod:'greedy_search',enableEndpoint:1,rule1MinTrailingSilence:2.4,rule2MinTrailingSilence:1.2,rule3MinUtteranceLength:30});onlineKey=pack.checksum;
  }else if(m.kind==='sensevoice'&&offlineKey!==pack.checksum){
    offline=new sherpa.OfflineRecognizer({featConfig:{sampleRate:16000,featureDim:80},modelConfig:{senseVoice:{model:file('model'),language:'auto',useInverseTextNormalization:1},tokens:file('tokens'),numThreads:2,provider:'cpu',debug:0}});offlineKey=pack.checksum;
  }
}
function decode(){while(online.isReady(stream))online.decode(stream);return clean(online.getResult(stream).text);}
parentPort.on('message',message=>{
  const {id,type}=message;
  try{
    let result;
    if(type==='warm'){load(message.pack);result=true;}
    else if(type==='start'){load(message.pack);stream=online.createStream();streamId=message.sessionId;streamSampleRate=null;completed='';result=true;}
    else if(type==='chunk'){
      if(!stream||message.sessionId!==streamId)throw Error('听写会话已结束');
      // sherpa's resampler fixes its input rate on the first waveform. A later
      // rate change calls exit() in native code, killing the entire desktop app.
      if(![16000,22050,24000,32000,44100,48000,96000].includes(message.sampleRate))throw Error('不支持的麦克风采样率');
      if(streamSampleRate!==null&&streamSampleRate!==message.sampleRate)throw Error('麦克风采样率发生变化，请重新开始听写');
      streamSampleRate=message.sampleRate;
      stream.acceptWaveform({samples:message.samples,sampleRate:streamSampleRate});
      let current=decode();
      if(online.isEndpoint(stream)){completed+=current;online.reset(stream);current='';}
      parentPort.postMessage({type:'partial',sessionId:streamId,text:completed+current});result=true;
    }else if(type==='finish'){
      if(!stream||message.sessionId!==streamId)throw Error('听写会话已结束');
      // Pad half a second at the microphone rate, not the model's 16 kHz rate.
      const sampleRate=streamSampleRate??16000;
      stream.acceptWaveform({samples:new Float32Array(Math.round(sampleRate/2)),sampleRate});stream.inputFinished();result=completed+decode();stream=null;streamId=null;streamSampleRate=null;
    }else if(type==='cancel'){stream=null;streamId=null;streamSampleRate=null;result=true;}
    else if(type==='batch'){
      load(message.pack);const samples=message.samples;let text='';
      for(const segment of speechSegments(samples)){
        const current=offline.createStream();current.acceptWaveform({samples:paddedSegment(samples,segment),sampleRate:16000});offline.decode(current);
        text=appendSegment(text,segmentResult(offline.getResult(current),segment));
      }
      result=text.trim();
    }else throw Error('无效语音操作');
    parentPort.postMessage({id,result});
  }catch(error){parentPort.postMessage({id,error:error.message||'离线语音识别失败'});}
});
