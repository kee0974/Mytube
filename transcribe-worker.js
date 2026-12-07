// Auto subtitles (prototype): runs Whisper on this device with transformers.js.
// Receives 16 kHz mono samples, returns subtitle cues. Media never leaves the device;
// only the model and the library are downloaded (once, then cached by the browser).
import {pipeline,env} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
env.allowLocalModels=false;
const MODELS={fast:'onnx-community/whisper-base',accurate:'onnx-community/whisper-small'};
const RATE=16000,WINDOW=30*RATE;
let asr=null,loadedModel='';
async function load(mode){
 const model=MODELS[mode]||MODELS.fast;
 if(asr&&loadedModel===model)return asr;
 const files=new Map();
 asr=await pipeline('automatic-speech-recognition',model,{dtype:'q8',device:'wasm',progress_callback:p=>{
  if(p.status!=='progress'||!p.file)return;
  files.set(p.file,{loaded:p.loaded||0,total:p.total||0});
  let loaded=0,total=0;for(const f of files.values()){loaded+=f.loaded;total+=f.total;}
  self.postMessage({type:'load',loaded,total});
 }});
 loadedModel=model;return asr;
}
function quiet(samples){let sum=0;for(let i=0;i<samples.length;i+=4)sum+=samples[i]*samples[i];return Math.sqrt(sum/Math.ceil(samples.length/4))<0.004;}
self.onmessage=async({data})=>{
 if(data?.type!=='run')return;
 try{
  const transcriber=await load(data.mode);
  const audio=data.audio,windows=Math.max(1,Math.ceil(audio.length/WINDOW)),cues=[];
  self.postMessage({type:'progress',done:0,total:windows,cues});
  for(let w=0;w<windows;w++){
   const offset=w*WINDOW,part=audio.subarray(offset,Math.min(audio.length,offset+WINDOW)),length=part.length/RATE,base=offset/RATE;
   // Whisper tends to invent text for silence, so silent windows are skipped.
   if(part.length>=RATE/2&&!quiet(part)){
    const out=await transcriber(part,{language:'japanese',task:'transcribe',return_timestamps:true});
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
   }
   self.postMessage({type:'progress',done:w+1,total:windows,cues});
  }
  self.postMessage({type:'done',cues});
 }catch(e){self.postMessage({type:'error',message:String(e?.message||e)});}
};
