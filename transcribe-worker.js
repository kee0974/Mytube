// Live captions: runs Whisper on this device with transformers.js.
// The page sends a few seconds of the audio that is playing (16 kHz mono) at a time and
// shows the text it gets back. Nothing is saved; audio never leaves the device. Only the
// model and the library are downloaded once (アプリ情報 can delete them).
import {pipeline,env} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
env.allowLocalModels=false;
// whisper-small crashed the iPad Safari tab (out of memory); base is about 80 MB on the CPU path.
const MODEL='onnx-community/whisper-base';
let asrPromise=null;

async function gpuDtype(){
 // The GPU path is usually several times faster. fp16 needs shader-f16; otherwise fp32.
 try{
  const adapter=await navigator.gpu?.requestAdapter?.();if(!adapter)return null;
  return {encoder_model:adapter.features.has('shader-f16')?'fp16':'fp32',decoder_model_merged:'q4'};
 }catch{return null;}
}
async function load(cpuOnly){
 const files=new Map();
 const progress_callback=p=>{
  if(p.status!=='progress'||!p.file)return;
  files.set(p.file,{loaded:p.loaded||0,total:p.total||0});
  let loaded=0,total=0;for(const f of files.values()){loaded+=f.loaded;total+=f.total;}
  self.postMessage({type:'load',loaded,total});
 };
 // iPad/iPhone: CPU only. WebGPU keeps a second copy of the model and runs out of memory.
 const dtype=cpuOnly?null:await gpuDtype();
 if(dtype){
  try{return {asr:await pipeline('automatic-speech-recognition',MODEL,{device:'webgpu',dtype,progress_callback}),device:'gpu'};}
  catch(e){console.warn('WebGPU unavailable, using CPU',e);files.clear();}
 }
 return {asr:await pipeline('automatic-speech-recognition',MODEL,{device:'wasm',dtype:'q8',progress_callback}),device:'cpu'};
}
// Whisper invents these on near-silence; drop them.
const HALLUCINATIONS=/^(ご視聴ありがとうございました|ご清聴ありがとうございました|チャンネル登録.*|お疲れ様でした)[。！!]*$/;

self.onmessage=async({data})=>{
 try{
  if(data?.type==='init'){
   asrPromise??=load(!!data.cpuOnly);
   const {device}=await asrPromise;self.postMessage({type:'ready',device});
  }else if(data?.type==='chunk'){
   asrPromise??=load(!!data.cpuOnly);
   const {asr}=await asrPromise,started=performance.now();
   const out=await asr(data.audio,{language:'japanese',task:'transcribe'});
   let text=(out.text||'').trim();if(HALLUCINATIONS.test(text))text='';
   self.postMessage({type:'text',id:data.id,text,ms:performance.now()-started});
  }
 }catch(e){asrPromise=null;self.postMessage({type:'error',id:data?.id,message:String(e?.message||e)});}
};
