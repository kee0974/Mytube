// Auto subtitles (prototype): runs Whisper on this device with transformers.js.
// Receives 16 kHz mono samples and transcribes them in 30-second windows, posting each
// window's cues as soon as it is done. The page can move the playback position to the
// front of the queue at any time. Media never leaves the device; only the model and the
// library are downloaded (then kept by the browser until deleted from アプリ情報).
import {pipeline,env} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
env.allowLocalModels=false;
const MODELS={fast:'onnx-community/whisper-base',accurate:'onnx-community/whisper-small'};
const RATE=16000,WINDOW_SECONDS=30,WINDOW=WINDOW_SECONDS*RATE;
let audio=null,queue=[],done=new Set(),running=false;

async function gpuDtype(){
 // The GPU path is usually several times faster. fp16 needs shader-f16; otherwise fp32.
 try{
  const adapter=await navigator.gpu?.requestAdapter?.();if(!adapter)return null;
  return {encoder_model:adapter.features.has('shader-f16')?'fp16':'fp32',decoder_model_merged:'q4'};
 }catch{return null;}
}
async function load(mode){
 const model=MODELS[mode]||MODELS.fast,files=new Map();
 const progress_callback=p=>{
  if(p.status!=='progress'||!p.file)return;
  files.set(p.file,{loaded:p.loaded||0,total:p.total||0});
  let loaded=0,total=0;for(const f of files.values()){loaded+=f.loaded;total+=f.total;}
  self.postMessage({type:'load',loaded,total});
 };
 const dtype=await gpuDtype();
 if(dtype){
  try{return {asr:await pipeline('automatic-speech-recognition',model,{device:'webgpu',dtype,progress_callback}),device:'gpu'};}
  catch(e){console.warn('WebGPU unavailable, using CPU',e);files.clear();}
 }
 return {asr:await pipeline('automatic-speech-recognition',model,{device:'wasm',dtype:'q8',progress_callback}),device:'cpu'};
}
function quiet(samples){let sum=0;for(let i=0;i<samples.length;i+=4)sum+=samples[i]*samples[i];return Math.sqrt(sum/Math.ceil(samples.length/4))<0.004;}
function order(from,total){const list=[];for(let i=from;i<total;i++)list.push(i);for(let i=0;i<from;i++)list.push(i);return list;}
function windowAt(seconds,total){return Math.max(0,Math.min(total-1,Math.floor(Math.max(0,seconds)/WINDOW_SECONDS)));}

async function transcribeWindow(asr,w){
 const offset=w*WINDOW,part=audio.subarray(offset,Math.min(audio.length,offset+WINDOW)),length=part.length/RATE,base=offset/RATE,cues=[];
 // Whisper tends to invent text for silence, so silent windows are skipped.
 if(part.length<RATE/2||quiet(part))return cues;
 const out=await asr(part,{language:'japanese',task:'transcribe',return_timestamps:true});
 const chunks=out.chunks?.length?out.chunks:[{timestamp:[0,length],text:out.text}];
 for(const c of chunks){
  const text=(c.text||'').trim();if(!text)continue;
  const start=base+Math.max(0,Math.min(length,c.timestamp?.[0]??0));
  let end=base+Math.max(0,Math.min(length,c.timestamp?.[1]??length));
  if(end<=start)end=Math.min(base+length,start+2);
  if(end<=start)continue;
  const previous=cues.at(-1);if(previous&&previous.text===text&&start-previous.end<1){previous.end=end;continue;}
  cues.push({start:Math.round(start*100)/100,end:Math.round(end*100)/100,text});
 }
 return cues;
}

self.onmessage=async({data})=>{
 if(data?.type==='prioritize'){
  if(!audio)return;
  const total=Math.ceil(audio.length/WINDOW),first=windowAt(data.time,total);
  queue=order(first,total).filter(w=>!done.has(w));
  return;
 }
 if(data?.type!=='run'||running)return;
 running=true;
 try{
  audio=data.audio;
  const total=Math.max(1,Math.ceil(audio.length/WINDOW));
  queue=order(windowAt(data.from||0,total),total);
  const {asr,device}=await load(data.mode);
  self.postMessage({type:'ready',device,total});
  while(queue.length){
   const w=queue.shift();if(done.has(w))continue;
   const started=performance.now();
   const cues=await transcribeWindow(asr,w);
   done.add(w);
   self.postMessage({type:'window',index:w,cues,done:done.size,total,ms:performance.now()-started});
  }
  self.postMessage({type:'done'});
 }catch(e){self.postMessage({type:'error',message:String(e?.message||e)});}
};
