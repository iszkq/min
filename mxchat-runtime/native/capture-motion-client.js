/* One request in flight; cancelled generations never deliver a stale splice. */
window.captureMotion={
  create(pixelsOnly=false){
    const worker=new Worker(pixelsOnly?'capture-motion-worker.js?pixels':'capture-motion-worker.js');let serial=0,active=null,closed=false,readyResolve,readyReject;
    const ready=new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
    const startup=setTimeout(()=>fail(Error('长截图匹配器启动超时，请重试')),pixelsOnly?5000:4000);
    function fail(error){clearTimeout(startup);readyReject(error);if(active){clearTimeout(active.timer);active.reject(error);active=null;}worker.terminate();closed=true;}
    worker.onerror=e=>fail(Error(e.message||'长截图匹配器不可用'));
    worker.onmessage=({data})=>{
      if(data.ready){clearTimeout(startup);readyResolve();return;}
      if(data.error&&!data.id){fail(Error(data.error));return;}
      if(!active||data.id!==active.id)return;
      clearTimeout(active.timer);const request=active;active=null;
      data.error?request.reject(Error(data.error)):request.resolve(data.result);
    };
    return {
      ready,
      async match(previous,next){
        await ready;if(closed)throw Error('长截图匹配已取消');if(active)throw Error('已有待处理的截图');
        if(previous.width!==next.width||previous.height!==next.height)throw Error('截图尺寸发生变化，请重新选择区域');
        const a=previous.getContext('2d',{willReadFrequently:true}).getImageData(0,0,previous.width,previous.height).data;
        const b=next.getContext('2d',{willReadFrequently:true}).getImageData(0,0,next.width,next.height).data;
        return new Promise((resolve,reject)=>{const id=++serial;active={id,resolve,reject,timer:setTimeout(()=>fail(Error('长截图匹配超时，请重试')),10000)};worker.postMessage({id,a:a.buffer,b:b.buffer,width:previous.width,height:previous.height},[a.buffer,b.buffer]);});
      },
      close(){if(closed)return;fail(Error('长截图匹配已取消'));}
    };
  }
};
