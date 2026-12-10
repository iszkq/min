/* Local, unprivileged, CPU-bound worker; never captures screens or sends input. */
importScripts('capture-motion-core.js');
const pixelsOnly = new URL(location.href).searchParams.has('pixels');
if (!pixelsOnly) importScripts(location.protocol==='mxchat-capture:'?'/opencv.js':'../../node_modules/@techstark/opencv-js/dist/opencv.js');
const ready = pixelsOnly ? Promise.resolve(null) : Promise.resolve(self.cv);
let estimator;
ready.then(cv=>{
  const core = self.captureMotionCore;
  estimator=cv?core.createEstimator(cv):{cacheHits:0,estimate(a,b,w,h){const edge=core.borders(a,b,w,h);return edge.unchanged?edge:{...edge,...core.pixelFallback(a,b,w,h,edge)};}};
  postMessage({ready:true});
}).catch(error=>postMessage({error:String(error)}));
self.onmessage=async({data})=>{
  try{await ready;const start=performance.now();const result=estimator.estimate(new Uint8Array(data.a),new Uint8Array(data.b),data.width,data.height);postMessage({id:data.id,result:{...result,workerMs:performance.now()-start,cacheHits:estimator.cacheHits}});}
  catch(error){postMessage({id:data.id,error:String(error?.message||error)});}
};
